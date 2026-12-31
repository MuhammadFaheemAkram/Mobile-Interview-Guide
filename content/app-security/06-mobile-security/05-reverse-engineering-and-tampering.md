---
title: Reverse Engineering and Tampering
summary: "What a stranger can read in your app file, what obfuscation and root checks really buy, how App Attest and Play Integrity work, and the decisions that only your server can make."
level: senior
tags: [mobile-security, reverse-engineering, obfuscation, app-attest, play-integrity, root-detection, ios, android]
checked: 2026-12-27
---

## Overview

The delivery app has a paid address-lookup key in its code. A security scan finds it, so somebody opens a pull request called "hide partner key":

```kotlin
private val hidden = intArrayOf(
    62, 63, 55, 53, 5, 49, 63, 35, 5, 111, 60, 104, 57, 99, 59, 109, 107)

private fun partnerKey() = hidden.map { (it xor 90).toChar() }.joinToString("")
```

The scan is green again. Three weeks later, the penetration tester's report quotes the key in full. The tester never looked at these numbers. They used the app on their own phone, looked at its traffic, and read one line:

```http
X-Partner-Key: demo_key_5f2c9a71
```

The app must turn the numbers back into the key, or it can't use it. It does that work on a phone that belongs to somebody else.

**Reverse engineering** means finding out how a program works from the finished file. **Tampering** means changing the file, or changing the program while it runs. You can't prevent either on a device you don't control. You can decide what there is to find, how long it takes, and what happens on your server afterwards.

Interviewers ask "how do you protect an API key in an app?" to see whether you reach for a better hiding place or a better design. Then come the follow-ups: is obfuscation worth it, would you block rooted phones, and what does App Attest prove?

## How it works under the hood

### What is in an app file

An app file is a zip archive. Anyone who has your app on a phone can get at its contents.

| Part | What a reader sees |
| --- | --- |
| Android code (DEX) | Readable Java-like code from free tools |
| iOS code (Mach-O) | Machine code, plus class, method and protocol names |
| Flutter | Machine code, with all text constants |
| React Native | Hermes bytecode, which tools turn back into JavaScript |
| Everything else | Images, JSON, certificates, permissions, SDK names, as they are |

The code of an iOS app is encrypted in the download from the App Store. It must be decrypted in memory to run, so count that as a delay. The other files in the package aren't encrypted at all.

People also find things you didn't mean to ship: a staging address, a feature that hasn't been announced, comments in a JSON file, source maps, an unused admin screen.

### See it on your own build

Take a tiny class with a constant in it, and pack it like an app:

```kotlin
const val PARTNER_KEY = "demo_key_5f2c9a71"

class AddressLookup {
    fun headers() = mapOf("X-Partner-Key" to PARTNER_KEY)
}
```

`strings` prints readable text from any file. On the packed file it finds nothing, and this misleads people who check too quickly. The archive is compressed. After unpacking:

```text
$ strings app.jar | grep demo_key
$ unzip -q app.jar -d open
$ find open -name '*.class' | xargs strings -f | grep demo_key
open/com/example/delivery/AddressLookup.class: demo_key_5f2c9a71
open/com/example/delivery/PlainKt.class: demo_key_5f2c9a71
```

It's there twice, because the compiler copies a `const val` into each place that uses it.

Now the same with Dart, built twice: once normally, once with obfuscation and without debug information. Search both files for the key and for a class name, `LoyaltyDiscountCalculator`:

```text
== normal build
demo_key_5f2c9a71
LoyaltyDiscountCalculator
== obfuscated build
demo_key_5f2c9a71
```

That is obfuscation in one picture. The **name** is gone. The **value** is still there, although it came in through a build flag (`-DPARTNER_KEY=...`, in Flutter `--dart-define`) and was never in the source code.

### What obfuscation is worth

**Obfuscation** renames things and rearranges code so that people understand it more slowly. R8 does it on Android, `--obfuscate` in Flutter. Apple gives you no such tool. Commercial products add more: they encrypt text and twist the control flow.

It's honest to give each protection its real value:

| Protection | What it buys | What it never does |
| --- | --- | --- |
| R8, Flutter `--obfuscate` | Smaller app, slower reading, broken copy-paste scripts | Hide text or a secret |
| Encrypted text | Hides from simple searches | Survive the moment the app uses it |
| Root or debugger check | A hint about risk | Stop somebody who changes the check |
| Pinning | Protects your users' traffic | Hide your API from the phone's owner |
| Attestation | A statement checked off the phone | Say that the person is honest |

Turn R8 on in any case. From 15 February 2027, Google Play requires at least 25% shrinking, optimisation and obfuscation coverage for apps with more than 10 MB of DEX code. Upload the mapping file with each release, or your crash reports become unreadable.

Paid protection has costs beyond the licence: slower start, strange crashes, harder debugging, a vendor inside your release process. It pays for games, banking and apps that are copied a lot. For a library app it doesn't.

### Secrets: hide, or remove

The useful question about each value in the app is: **what happens on the day it's public?**

- **An identifier** names your app to a service, for example a map key or a Firebase configuration. It may be public. Restrict it at the provider: only this package and signing certificate or bundle ID, only these APIs, with a daily limit and an alert.
- **A secret** gives power by itself: it spends money, reads other people's data or signs something. It must not be in the app in any form.

The way out for a secret is a thin endpoint on your server. The app sends its user's token, and the server checks the user, applies a limit and calls the partner with the key.

"Download the key after login" is a small step up at most: it's then in memory and in the traffic of any registered user. If a partner insists on direct calls, ask for **short-lived tokens for one user and one purpose**, made by your server.

> [!NOTE]
> **Coming from mobile or backend:** a phone app is closer to a web page than to a server. Nobody would put a payment secret into JavaScript on a website. A compiled app is the same thing with a longer unpacking step.

### Tampering: what signing does and doesn't stop

Every app is signed. On a normal phone, the signature means that an update must come from the same developer, and that changed code no longer matches its signature.

It doesn't stop someone from changing your app and signing the result with their **own** key. That's a different app for the system, and it can be installed outside the store. For your server it looks the same: same requests, same headers.

The second kind of change needs no new file. On a phone that its owner controls completely, tools can replace a function while the app runs. `isPremium()` returns true, `isRooted()` returns false.

From this follows the rule that carries the page: **a check on the phone protects the user against others. It can't protect you against the user.**

### Root and jailbreak checks

A **rooted** (Android) or **jailbroken** (iOS) phone lets its owner go beyond the limits of the system. Apps look for signs: certain files, writable system folders, hooking tools in the process, an attached debugger.

The check runs in the very place that the attacker controls. So it has two honest uses:

1. **Protect the user.** Malware on a rooted phone can read more. A warning, or a shorter session, is fair.
2. **Send a signal.** The server combines it with the account's age, the amount and the history.

Blocking the whole app is mostly a bad trade. You lose honest users with custom systems, get false alarms on unusual models, and give the skilled attacker a task of minutes. If a regulator or a contract demands the check, build it, keep it simple, make the reaction switchable from the server, and don't claim more for it.

### Attestation: a statement you can check elsewhere

**Attestation** moves the judgement off the phone. Hardware or the vendor signs a statement about the app and the device, and **your server** checks it.

```mermaid
sequenceDiagram
  participant A as App
  participant V as Vendor
  participant S as Server
  A->>S: Ask for a challenge
  S-->>A: Random value, used once
  A->>V: Prove this app and phone
  V-->>A: Signed statement
  A->>S: Request plus statement
  S->>S: Verify, then decide
```

| | App Attest (iOS) | Play Integrity (Android) |
| --- | --- | --- |
| What you get | A key in the Secure Enclave, certified by Apple once | A token with a verdict per request |
| Each request | Signed on the phone with that key | Asked from Google Play |
| Who verifies | Your server, with stored public key | Google's server decodes, yours checks |
| Says about the app | Your App ID; from iOS 27 also its version and source | Same binary as on Play, or not |
| Says about the phone | Genuine Apple hardware | Basic, device or strong integrity |
| Limits | Key dies with reinstall or restore | 10,000 token requests a day by default |

"Strong" on Android 13 and later means hardware-backed checks plus security patches from the last year. Many honest people have older patches. Demanding "strong" for a login locks them out.

What attestation doesn't say: that the user is honest, that the phone isn't one of a hundred on a shelf, or that no real person is being tricked. Apple offers one helpful number for the shelf: with the stored receipt, your server can ask how many keys that device attested in about 30 days. Apple advises not to block on it alone.

### The statement must belong to this request

The common mistake is on the server: it checks that the statement is genuine, and stops there. Then one real phone produces one valid statement, and a script sends it with thousands of requests. Each log line says `integrity: ok`.

A statement is worth something only with three bindings:

1. **To the content:** the signed value includes a hash of this request body.
2. **To the moment:** it includes a challenge that your server gave out, once.
3. **To your app:** the App ID or package name in it is yours.

With App Attest there's a fourth: a counter that must grow with each signature. With Play's standard requests, Google clears the verdict when one token is decoded again and again, but comparing the `requestHash` is still your job. With classic requests, the nonce is your job too.

### What the server decides

Attestation and local checks are inputs. These decisions belong on the server, always:

| The app says | The server does |
| --- | --- |
| Total is 14.90 | Calculates the price itself |
| User is premium | Reads the purchase from the store's server |
| Coupon is valid | Checks and marks it as used in one step |
| I'm at the shop | Treats location as a hint, looks for impossible jumps |
| Level finished in 3 seconds | Compares with what is possible |

If these are right, a changed app can only change its own screen. That's the state you want before you spend a day on root detection.

### Rolling it out without hurting users

Attestation fails for honest reasons: an old phone, no Play services, a vendor outage, a slow network, a fresh restore. So go in steps:

1. **Observe.** Collect results for two weeks, block nobody. Learn your normal failure rate per model and version.
2. **Use it for few, expensive actions:** sign-up, coupons, payouts. Never for reading a menu.
3. **React in degrees:** a second factor, a lower limit, a manual check. Refuse only the action, not the app.
4. **Decide in advance what happens when the vendor is down.** For a coupon, you may wait. For a doctor's appointment, let it through and mark it.

> [!SENIOR]
> Offer the honest sentence before you're asked: "All of this raises the attacker's cost. None of it is a boundary." Then name the boundary: server-side price, ownership and limits.

## Code examples

### Checking an App Attest assertion

After registration, the server has a public key per installation. For each important request the app sends the body and an assertion. This follows the steps in Apple's documentation, without error handling for broken input:

```python
import hashlib, json
import cbor2
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

APP_ID = hashlib.sha256(b"ABCDE12345.com.example.cinema").digest()

class Rejected(Exception): ...

def check_assertion(assertion, body, device, challenges):
    parts = cbor2.loads(assertion)
    auth = parts["authenticatorData"]
    nonce = hashlib.sha256(auth + hashlib.sha256(body).digest()).digest()
    try:                                       # signed by this phone, over this body
        device["public_key"].verify(parts["signature"], nonce, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        raise Rejected("signature")
    if auth[:32] != APP_ID:                    # made by our app
        raise Rejected("app id")
    counter = int.from_bytes(auth[33:37], "big")
    if counter <= device["counter"]:           # newer than the last one
        raise Rejected("counter")
    request = json.loads(body)
    if request["challenge"] not in challenges:   # an answer to our question
        raise Rejected("challenge")
    challenges.remove(request["challenge"])
    device["counter"] = counter
    return request
```

The result, with an ordinary software key in the role of the phone:

```text
first redeem                 accepted
same request again           rejected: counter
same proof, other user       rejected: signature
new proof, old challenge     rejected: challenge
other app, same key          rejected: app id
second redeem                accepted
```

The third line is the one that stops a copied proof: the body changed, so the signature no longer fits. From iOS 27, the data also carries the app version and a number for the source of the build. Check these two as well: an App Store build says 4, TestFlight says 2.

### The same check with two servers

The example keeps the counter in memory. With several servers, reading and then writing it lets two copies of one request pass at the same time. Let the database decide in one step:

```sql
UPDATE device SET counter = :new
WHERE key_id = :id AND counter < :new;
```

One changed row means accepted. Zero means the counter was already used. Delete the challenge in the same way, in the same transaction as the coupon itself.

A side effect to plan for: when the app sends two signed requests in parallel, number 7 may arrive before number 6, and 6 is refused. Send attested requests one after another.

## Pitfalls and interview traps

> [!TRAP]
> "We encrypt the key inside the app." The app holds the encrypted key, the decryption code and whatever it needs to run it. Everything that is needed to open the box is in the box. Move the secret to the server.

> [!TRAP]
> "We ran `strings` on the APK and found nothing." The archive is compressed. Unpack it first, and search the code, the resources and the native libraries one by one.

> [!TRAP]
> "Play Integrity says OK, so the request is safe." It says that a genuine app on a genuine phone asked for a token. If you don't compare the request hash or nonce, the token may have been made for another request.

> [!TRAP]
> "App Attest failed, so it's an attacker." Keys disappear after a reinstall or a restore, and Apple's service can be slow or down. A new key for a known user is normal. Register it again and look at the pattern, not at one failure.

> [!TRAP]
> "Pinning keeps people from studying our API." Pinning protects your users from a stranger in the network. The owner of the phone also controls the app that does the pinning.

## Interview questions

### Q1. How do you protect an API key in a mobile app?

I start with what the key can do. If it only identifies the app, like a map key, it may be public. I restrict it at the provider to our package and certificate or bundle ID, to the APIs we use, and set a daily limit with an alert.

If it gives power, such as spending money or reading data, it doesn't go into the app at all. The app calls our server with the user's token. The server checks the user, limits the calls and uses the key.

Hiding doesn't change this. The app must have the real value in memory to use it, and the owner of the phone can watch both memory and traffic. Build flags and environment files only keep the key out of the repository, not out of the app.

### Q2. What does obfuscation protect, and is it worth turning on?

It renames classes and methods and rearranges code, so a reader needs longer. It breaks simple scripts that look for known names. It doesn't hide text constants, addresses or resources, and it doesn't stop anyone who watches the running app.

I still turn on R8 for each Android release. The app gets smaller and faster, and Google Play makes a minimum of it a requirement for larger apps from February 2027. In Flutter I use `--obfuscate` with split debug info. The cost is that I must keep the mapping or symbol files for crash reports.

What I don't do is count it as a control in a threat model. If a design is only safe while the code is unread, I change the design.

### Q3. Would you block rooted or jailbroken phones?

Usually not. The check runs on a phone its owner fully controls, so the people I'm worried about switch it off, and the people I block are hobbyists and false alarms.

I collect the result as a signal and send it to the server. There it can shorten a session, lower a limit or ask for a second factor on a payout. For the user's own safety, the app can show a warning, since malware has it easier there.

Some banks must have such a check for a regulator. Then I build it with a reaction that the server can change, and I measure how many real customers it hits. In the risk document I write honestly that it slows an attacker and doesn't stop one.

### Q4. Explain App Attest from the first launch to a protected request.

On first use, the app creates a key pair in the Secure Enclave. It gets a random challenge from my server and asks Apple to certify the key. My server checks Apple's certificate chain, my App ID, the challenge, that the counter is zero and that the key is a production key, then stores the public key and the receipt for this user and device.

Later, for an important request, the app signs a hash of the request body with that key. This happens on the phone, without Apple. The server checks the signature, the App ID, the challenge and that the counter is higher than last time.

The key disappears on reinstall or restore, so registering again is a normal path. From iOS 27 the statement also has the app version and whether it came from the App Store or TestFlight.

### Q5. How does Play Integrity differ from App Attest in daily use?

With App Attest, my server keeps a public key per installation and checks signatures itself. After the setup, no vendor is involved in a request.

Play Integrity gives a verdict from Google for each token: is this the binary from Play, is the phone certified, does the user have a licence. The app gets an encrypted token, and my server sends it to Google to decode. So there's a network call and a daily quota, 10,000 by default.

The binding also differs. In App Attest the signature covers the body. In Play Integrity I put a hash of the request in and compare it on the server. Forgetting that comparison is the typical bug.

For both I decide per action and never require the highest level for everyone.

### Q6. What is wrong with this design? "The app checks Play Integrity on the phone and, if it passes, shows the coupon screen."

The decision is made in the wrong place. Someone who changes the app skips the check or the screen, and calls the coupon endpoint directly. The server never learns that a check existed.

The verdict must travel to the server with the coupon request, and it must belong to that request: the hash in the token matches the body. The server asks Google to decode it, checks package name, time and verdict, and decides.

Also, the coupon itself needs server rules that work without any verdict: one per account, one per payment method, marked as used in the same transaction. The verdict then helps against scripts with a thousand fresh accounts. I'd also keep the coupon screen visible in case of failure and ask for a phone number or a human check instead of showing nothing.

### Q7. Your logs show "integrity ok" for 9,000 coupon redemptions from one night. How can that be?

The first suspicion is replay. The server checks that the token is genuine but not that it belongs to the request. I'd group the redemptions by a hash of the token. If a few tokens cover thousands of rows, that's it. With Play, Google clears the verdict of a token that is decoded many times, so I'd look for a server that keeps an old "ok" and reuses it, or decrypts tokens itself. The fix is to compare the request hash and accept each nonce or challenge once.

If the tokens are all different, real phones made them: a device farm, or many modified clients served by one phone. Then I look at the number of accounts per device, at Apple's count of keys per device or Play's recent activity level, and at timing.

In both cases I stop the campaign or lower its limit first, because each hour costs money. And I'd check why no alert fired: redemptions per hour is a business number that somebody should watch.

### Q8. A key with a real cost is in version 4.2, used by 300,000 phones. What do you do?

I assume it's known. First I limit the damage at the provider today: restrict the key to our app if they support it, lower the quota to normal use, and set an alert. Then I look at the usage for strange patterns.

I can't simply revoke it, because 300,000 apps would lose the feature. So I build the server endpoint, ship version 4.3 that uses it, and watch how fast users move. The server can tell old versions to show an update hint for this one feature.

When the rest is small enough, or as soon as I see abuse, I revoke the old key. If abuse starts tomorrow, I revoke at once and accept the broken feature. I write that threshold down now, so nobody has to discuss it at night.

### Q9. A competitor publishes a copy of your app with adverts. What helps?

Three things, in different places. In the stores and with the hosting company, I report it. That removes most copies and needs the legal side: trade mark, screenshots, our signing certificate.

On the server, I make a copy less useful. App Attest or Play Integrity tells me that the binary isn't ours, so the copy can't create accounts or use expensive functions. Reading public data may still work, and limits keep that small.

In the build, Play's installer check is one switch in the console: an app that came from elsewhere asks the user to get it from Play. Google's stronger anti-tamper protection is only for selected, larger apps. Both slow a copier down and guarantee nothing.

I'd also tell users where the real app is. For them the danger is a stolen login, so I watch for logins with an unknown client.

### Q10. Management wants to buy an app protection product for 60,000 a year. How do you decide?

I ask which loss it should reduce, and look for a number: fraud per month, copied versions, support cases. Then I check what the attackers really do. If they call our API with scripts, a product that protects the app file doesn't touch the problem.

I compare it with cheaper steps: server-side limits, attestation, removing secrets, R8. If those aren't done, they come first, because they work even against someone who breaks the product.

If the need is real, such as a game with an economy or a banking rule, I run a trial. I measure start time, crash rate, build time and how debugging feels, and I ask who reacts when an iOS update breaks it. I'd sign for one year and write down the remaining risk.

### Q11. How would you design attestation so that an outage at Apple or Google doesn't stop your business?

I separate "failed" from "not available". A wrong signature is a clear no. A timeout is only missing information.

For each action I decide beforehand. Browsing never needs attestation. A coupon can wait an hour. An order from an old customer goes through with a mark for a later look. A payout to a new account stops, or goes to manual review.

App Attest helps here, because after registration the signatures don't need Apple. Play tokens need Google each time, so I keep a server switch per action that relaxes the rule, and an alert on the failure rate.

I also test it: in staging I make the call time out and see what the app shows. The worst result is a spinner without an end on the payment page.

## Problem solving

### Problem 1: Sort the values in the app

A cinema app contains these values. For each: may it be in the app, and what do you do about it?

`https://api.cinema.example`, a map key, the payment provider's **secret** key, the provider's **publishable** key, an HMAC key that signs requests to our own API, the OAuth client ID, the text `"price_child": 6.50` in a JSON file, a Firebase configuration, and an upload password for crash reports.

#### Solution

| Value | In the app? | Action |
| --- | --- | --- |
| API address | Yes | Assume it's known, protect the API |
| Map key | Yes | Restrict to app and API, set a limit |
| Payment secret key | No | Revoke today, server only |
| Publishable key | Yes | Made for this |
| HMAC key for our API | No | See below |
| OAuth client ID | Yes | An identifier. Use PKCE, no client secret |
| Child price | As display only | Server calculates the total |
| Firebase configuration | Yes | Write strict security rules |
| Upload password | No | Belongs in the build pipeline |

The HMAC key is the interesting one. A shared key in each app proves nothing, since anyone can read it once and sign everything. Teams add it "so that only our app can call the API". The honest replacement is a key **per installation**, created in the Secure Enclave or Keystore and registered at login, or attestation for the few actions that need it.

### Problem 2: Free months for sale

A fitness app gives a free month to each new device. The app creates a random device ID, saves it, and sends `POST /trial {"deviceId": "..."}`. Someone sells accounts with free months for 1 euro. Design a better version, and say what you can't prevent.

#### Solution

The server believes a number that the client made up. A new number costs nothing.

1. **Bind the trial to something that costs effort:** the store's own trial offer, which is tied to the store account, is the simplest answer. Let the server confirm it with the store.
2. **If you must run your own trial,** require attestation for `/trial`, with a challenge and the request hash. Scripts without a phone drop out.
3. **Remember the device over a reinstall.** On iOS, DeviceCheck stores two bits per device at Apple. On Android, Play's device recall does something similar, still in beta in December 2026.
4. **Limit what a trial can do** and watch trials per hour, per network and per payment method.
5. **React softly:** when signals look bad, ask for a payment method first instead of refusing.

What remains: someone with a box of real phones can still get trials. The goal is that one costs them more than the 1 euro they get. Say this number in the interview. Fraud defence is about price, and it ends when attacking no longer pays.

## Recap

- An app file is a public document. Unpack your own release and read it.
- Obfuscation removes names, not values. Turn it on, and don't count on it.
- A secret in the app isn't hidden by encryption, because the app must open it. Move it to the server.
- Identifiers may ship. Restrict them at the provider and set limits.
- Root checks run where the attacker is in charge. Use them as a signal.
- Attestation is checked on the server, and it must be bound to body, moment and app.
- App Attest: one certified key per installation, a counter that grows. Play Integrity: a verdict per token, with a quota.
- Failures have honest reasons. Observe first, react in degrees, plan for a vendor outage.
- Price, ownership, purchases and limits are decided on the server. That's the real boundary.
