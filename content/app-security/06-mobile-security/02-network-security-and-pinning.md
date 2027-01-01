---
title: Network Security and Pinning
summary: "What TLS really promises a mobile app, whose certificates iOS and Android trust, when pinning is worth its risk in 2026, and how to change keys without cutting off every installed app."
level: senior
tags: [mobile-security, tls, certificate-pinning, ats, network-security-config, certificate-transparency]
checked: 2026-12-27
---

## Overview

One line in a Flutter app was added for a staging server without a proper certificate:

```dart
client.badCertificateCallback = (cert, host, port) => true;
```

It went to production. The app works, every address starts with `https`, and no test fails. Now put a server with a home-made certificate in front of the same code. The first line is what that server logs, the second is what the app prints on Android without the callback:

```text
/login {"email":"ana@example.com","password":"blue-kettle-42"}
HandshakeException: ... CERTIFICATE_VERIFY_FAILED: self signed certificate
```

With the callback, the password went to a stranger, encrypted. Encryption without a check of the other side only means that nobody **else** can read what you tell the wrong server.

When everything is fine, a safe app and an unsafe app behave the same. You see the difference only when you give the app a server it should refuse.

**TLS** is the protocol under `https`. The app checks a **certificate**: a signed statement that a public key belongs to a name. **Pinning** adds a rule on top: for my API, accept only these keys.

Interviewers ask what TLS doesn't protect, why iOS and Android treat a user's own certificate differently, and whether you would pin. The expected answer to the last one has changed, and many candidates still give the old one.

## How it works under the hood

### Two checks, and what stays visible

When the app connects to `api.example.com`, two questions must both be answered with yes:

1. **Chain:** was this certificate signed, step by step, by a root certificate that the phone trusts?
2. **Name and time:** is it for exactly this host, and is it valid today?

After that, nobody between the phone and the server can read or change the traffic. Some things stay visible to the network: the server's IP address, usually its host name, and how much you send and when. Encrypted Client Hello hides the host name when both sides support it, and Android turns it on for apps that target Android 17, if their network library supports it.

TLS also ends somewhere. Behind a load balancer or a content delivery network, that company sees the plain request. And the owner of the phone can always read their own app's traffic with enough effort. TLS protects your user **from others**, not your API from your user.

### Whose certificates does the phone trust?

This is where the two platforms really differ, and a good interview question hides here.

| A root certificate that... | iOS | Android default (target 24+) |
| --- | --- | --- |
| ships with the system | Trusted | Trusted |
| the user installs | Trusted by apps after the user switches on "full trust" in Settings | Not trusted by apps |
| a company installs on managed phones | Trusted at once | Not trusted by apps |

So on a managed iPhone, the employer's inspection proxy can read an ordinary app's traffic without any warning. On Android the same app refuses to connect, and the user calls it "no internet at work".

An Android app can change this with the anchor `user`. That's right in debug builds and wrong in release builds.

**Certificate Transparency** closes another gap. Public certificate authorities write their certificates into public logs, and the phone wants proof of it. A certificate that somebody obtained secretly for your domain is then refused or at least visible. iOS enforces it for public authorities. On Android it's on by default for apps that target Android 17, and optional on 16.

### The rules files

Both systems have a safe default. Your job is mostly not to weaken it, and to notice when an SDK's guide asks for it.

| Rule | iOS: App Transport Security | Android: network security config |
| --- | --- | --- |
| Where | `Info.plist` | XML file named in the manifest |
| Plain HTTP | Refused | Refused from target 28 |
| Weak TLS | Below 1.2 refused | The system's defaults apply |
| Exception | Per domain | Per domain |
| Pins | `NSPinnedDomains` | `pin-set` with an expiry date |
| Debug only | Build a separate plist | `debug-overrides` |

The rules bind only the system's own network code. Everything else brings its own behaviour:

| Your code uses | Follows the rules file? |
| --- | --- |
| `URLSession`, `WKWebView` | Yes. Test pins in a web view separately |
| Apple's Network framework, sockets | No. You set TLS yourself |
| OkHttp, `HttpURLConnection`, Android WebView | Yes |
| Dart `HttpClient`, so most Flutter packages | No, unless you route it through `cupertino_http` or `cronet_http` |
| React Native `fetch` | Yes, it runs on the platform's stack |
| An SDK with its own TLS library | No. Ask the vendor |

A Flutter team can have a perfect XML file with pins, and none of it touches the Dart traffic. Dart also ignores the proxy settings of the phone, so a tester with a proxy sees nothing and writes "no findings".

> [!NOTE]
> **Coming from mobile or backend:** iOS 26 and later offer a key exchange that also resists future quantum computers. The app needs no change. Your server or CDN must support it, and a few old servers fail because the first message is bigger. If only new iPhones can't connect, look there.

### What pinning adds, and against whom

Normal validation accepts a certificate from **any** trusted authority. A pin says: the chain must contain one of these public keys. You store the SHA-256 hash of the key in the app.

| Attacker | Does a pin help? |
| --- | --- |
| Someone on the same Wi-Fi | Not needed. Normal TLS stops them |
| A company proxy or a root the user was talked into | Yes |
| An authority that issued a wrong certificate | Yes, and Certificate Transparency helps too |
| The owner of the phone, studying your API | No. They remove the pin with a tool |
| A script that calls your API without the app | No. It never sees your pin |

Now the cost. If the server's key changes and no pin matches, every installed app stops, at the same second, and you can't fix it from the server. Users see "no connection". An update helps only those who install it.

That risk is growing, because certificates move faster every year. A public certificate could live 398 days until March 2026. Today the limit is 200 days, and from March 2029 it's 47. Let's Encrypt goes to 64 days in February 2027 and 45 a year later. Authorities are replacing their own keys too: Chrome stops trusting authority keys of the P-256 type in public chains on 15 March 2027.

### So should you pin in 2026?

The default answer is **no**. In December 2026 Google advised developers to stop pinning, and above all not to pin root or intermediate certificates. Android's documentation says "not recommended", and Apple says to avoid it in most cases.

The old advice was "pin the intermediate, because it lives longer than your own certificate". It had one weak point: the intermediate isn't yours. The authority can replace it when it wants, and with the move to new key types it will.

Pin only when a rule or a serious threat demands it, for example a regulator, a bank's security policy, or users who are personally targeted. Then follow four rules:

1. **Pin keys you control:** the public key of your own server, not one of the authority.
2. **Ship backups:** at least one more key that you've already created and keep offline.
3. **Set an expiry:** after the date, the app falls back to normal TLS and doesn't stop working.
4. **Prove it before each change:** compare the pins of every supported app version with what the server really sends.

> [!SENIOR]
> Bring the operations side into the answer. "Keys you control" means someone must turn off automatic new keys: certbot creates a new key at each renewal unless you use `--reuse-key`, and cert-manager does so by default since version 1.18. If a CDN creates the certificate for you, you don't control the key at all, and pinning needs a different setup before the app team writes a line.

### How a key changes without an outage

The rule fits in one sentence: the server may only move to a key that all supported app versions already know.

```mermaid
flowchart TD
  A["App pins key A in use and key B offline"] --> B["Server moves from A to B"]
  B --> C["New app version pins B and new key C"]
  C --> D{"Old versions gone or expired?"}
  D -->|no| C
  D -->|yes| E["Server may move to C"]
```

Because B was in the app from the first day, a stolen key A can be replaced within minutes. If you add the backup only when you need it, you wait for users to update, and that takes months.

An **expiry** belongs to the life of an app version. If you support a version for a year, its pins should end after about a year. Android has it built in. `NSPinnedDomains` on iOS has no date, so there you need your own check in the session delegate, or you accept the risk knowingly.

A remote switch that turns pinning off also works, if it's signed and comes from a host that isn't pinned. Otherwise the app can't download the message that would save it.

## Code examples

### A staging server without "accept everything"

The best fix is a real certificate for staging. It's free, and with DNS validation the server doesn't have to be public. If you need a company root, trust that one root, in one build flavour:

```dart
HttpClient apiClient({List<int>? stagingCa}) {
  final trust = SecurityContext(withTrustedRoots: true);
  if (stagingCa != null) trust.setTrustedCertificatesBytes(stagingCa);
  return HttpClient(context: trust);   // no badCertificateCallback at all
}
```

Against a server signed by that root, the plain client failed with `unable to get local issuer certificate` (on iOS always `application verification failure`) and the staging client got `200`. On Android the same idea is a few lines of XML, together with a pin set for a team that must pin:

```xml
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config>
        <domain includeSubdomains="false">api.example.com</domain>
        <pin-set expiration="2027-12-31">
            <pin digest="SHA-256">Z8kRYcPziFOsXygfDSqCfTlddmw53fGAhx8GagYp/iM=</pin>
            <pin digest="SHA-256">WuKgQleCq99o3+40EcQgcUpFKZu5fksvRrKI6GVk5RM=</pin>
        </pin-set>
    </domain-config>
    <debug-overrides>
        <trust-anchors>
            <certificates src="user" />
            <certificates src="@raw/staging_ca" />
        </trust-anchors>
    </debug-overrides>
</network-security-config>
```

The system ignores `debug-overrides` in a build that isn't debuggable, and it doesn't check pins for chains that end at those debug roots. So you can use a proxy in debug without touching the pins. In the iOS file, use `NSPinnedLeafIdentities` for your own key. The well-known example with `NSPinnedCAIdentities` pins the authority.

### Make the backup pin before you need it

A pin depends only on the key, so you can compute it for a key that has no certificate yet:

```bash
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out backup.key

pin() {
  openssl pkey -in "$1" -pubout -outform der |
    openssl dgst -sha256 -binary | openssl base64
}
pin live.key      # Z8kRYcPziFOsXygfDSqCfTlddmw53fGAhx8GagYp/iM=
pin backup.key    # WuKgQleCq99o3+40EcQgcUpFKZu5fksvRrKI6GVk5RM=
```

Keep the backup key away from the servers, but where the server team can reach it at night.

### Ask the server what the apps will see

`curl` can check pins, so a scheduled job can do what each installed app does. `PINS` holds the pins of one supported version:

```bash
PINS="sha256//Z8kRYcPz...;sha256//WuKgQleC..."
curl -sS -o /dev/null -w '%{http_code}\n' \
  --pinnedpubkey "$PINS" https://api.example.com/health
```

This is the result against a local server with four certificates, all valid and all signed by the same root:

```text
same certificate            200
renewed, same key           200
renewed, new key            curl: (90) SSL: public key does not match pinned public key
backup key                  200
```

The third line is the outage, and a browser shows nothing unusual. Run the check before a certificate goes live, for each region and each host. One forgotten load balancer is enough.

### Name the error correctly

"No internet connection" for a certificate failure hides both attacks and your own mistakes. Separate them:

```swift
enum NetworkProblem { case offline, wrongClock, notOurServer, other }

func explain(_ error: URLError) -> NetworkProblem {
    switch error.code {
    case .notConnectedToInternet, .timedOut, .networkConnectionLost:
        return .offline
    case .serverCertificateHasBadDate, .serverCertificateNotYetValid:
        return .wrongClock      // -1201, -1204: expired, or a wrong date on the phone
    case .serverCertificateUntrusted, .serverCertificateHasUnknownRoot,
         .secureConnectionFailed:
        return .notOurServer    // -1202, -1203, -1200 (any failed handshake)
    default:
        return .other
    }
}
```

One detail to know: if your own delegate rejects a pin by cancelling the challenge, the request ends with `-999`, "cancelled". Many apps ignore that code, because it also appears when a user leaves a screen. Count pin failures in the delegate itself. On Android it depends on where the pin is. OkHttp's `CertificatePinner` throws `SSLPeerUnverifiedException`. A pin from the XML file ends in an `SSLHandshakeException` with "Pin verification failed" as its cause.

Report the failure through a host that isn't pinned. The report must contain the host, the app version and the hash that you saw.

### Four servers that a release build must refuse

```text
home-made certificate   self-signed certificate
right root, wrong name  no alternative certificate subject name matches ...
right root, expired     certificate has expired
your proxy's root       refused on Android, on iOS only until it gets full trust
```

Run the first three in CI against small local servers, with the network client that the app really uses. The last one is a manual check on the store build, once per release. If a release build on Android talks to your proxy, something in the app trusts too much.

## Pitfalls and interview traps

> [!TRAP]
> "All our traffic is HTTPS, so it's safe." The app may accept any certificate, through a trust manager that does nothing or a callback that returns `true`. Search the code and the SDKs for it, and test with a certificate that must be refused.

> [!TRAP]
> "Pin the intermediate certificate, it's the stable part." This was common advice. The intermediate belongs to the authority, and authorities are replacing theirs now. Today's default is no pin. If you must pin, use keys you control, with a backup and an expiry.

> [!TRAP]
> "Pinning protects our API from bots and from people who study the app." A script doesn't run your app, and the owner of a phone can remove the pin. Pinning protects honest users from someone between them and you.

> [!TRAP]
> "A user's certificate is never trusted by apps." True on Android from target 24. On iOS, ordinary apps trust it after the user gives it full trust, and at once when device management installs it.

> [!TRAP]
> "The XML file and the plist cover the whole app." They cover the system's network code. Dart's own client and SDKs with their own TLS library don't read them.

## Interview questions

### Q1. What does TLS protect in a mobile app, and what doesn't it protect?

It gives three things between the app and the server that ends the connection: nobody can read the data, nobody can change it unseen, and the app knows that the server owns the name it asked for.

It doesn't hide which server the user talks to, or how much and when. It doesn't protect data after the connection ends, for example inside a CDN or in our logs. And it doesn't protect the API from the owner of the phone, who can read their own traffic.

The third promise is the one apps break. If someone turned off certificate checks for a test server, the traffic is still encrypted, but possibly to the wrong party. So I test that the release build refuses a wrong certificate.

### Q2. A user installs a root certificate on their phone. What happens to your app on iOS and on Android?

On Android, an app that targets API 24 or later ignores it. Only system roots count, unless the app's network security config adds `user`. That's why a proxy doesn't work with a release build by default.

On iOS, the certificate isn't trusted at first. After the user switches on full trust for it in Settings, ordinary apps that use the system's network code accept it. If a company installs it through device management, it's trusted at once.

So an inspecting proxy at work can read an ordinary iOS app, while the Android app fails to connect. If reading by such a proxy is unacceptable for my data, that's one of the few good reasons to pin. I'd also expect support tickets from those users.

### Q3. What is certificate pinning, and which attack does it stop?

Normally the app accepts a certificate from any authority that the phone trusts. With pinning, the chain must also contain a public key that I listed in the app, usually as a SHA-256 hash.

It stops someone between user and server who has a certificate that the phone would accept: a proxy whose root the user installed, or a certificate that an authority issued by mistake or under pressure.

It doesn't stop the owner of the phone, who can remove the check with common tools, and it doesn't stop bots. The price is that the server's keys are now tied to installed app versions. If the key changes and no pin matches, all of those versions stop working until users update. So the question is always whether the first group of attackers matters enough.

### Q4. Would you use pinning in a banking app today?

I'd start from no and look for a reason to say yes. Google, Android's documentation and Apple all advise against it for most apps. Certificate Transparency already covers much of the wrong-certificate risk, and certificates now change so often that a mistake is more likely than the attack.

For a bank there may be a real reason: a regulator, or customers who are tricked into installing certificates. Then I pin the public key of our own servers, not the authority's, with at least one backup key created in advance and an expiry date.

And I'd agree with the platform team on who approves a key change, how we test it against the pins of all supported versions, and what we do at night if it goes wrong. If nobody can own that, we're not ready to pin.

### Q5. Why is pinning an intermediate certificate no longer good advice?

The idea was that our own certificate changes every few months, while the intermediate stays for years, so the pin breaks less often. But the authority owns the intermediate. It may move us to another one at any renewal, without asking.

In 2026 this became more than a theory. Authorities are replacing keys to prepare for post-quantum signatures, Chrome stops accepting P-256 authority keys in public chains in March 2027, and Google explicitly advises against pinning roots and intermediates.

A pin on our own key has the opposite property: only we can break it. We have to reuse that key when we renew, which many tools don't do by default. If our setup can't guarantee that, for example because a CDN makes the keys, I don't pin.

### Q6. What is wrong with this code, and what would you check next?

```kotlin
val client = OkHttpClient.Builder()
    .hostnameVerifier { _, _ -> true }
    .build()
```

It switches off the name check. The chain is still validated, so a home-made certificate fails and a quick test looks fine. But any valid public certificate now works for my host. An attacker gets one for their own domain in minutes, answers in place of my API, and the app accepts it.

I'd remove the line and give the test server that caused it a correct certificate.

Next I'd search for related code: empty `checkServerTrusted` methods, `onReceivedSslError` with `proceed()`, Dart's `badCertificateCallback`. I'd look into SDKs too. Then I'd add a test with three servers that must be refused: home-made, wrong name, expired. Finally I'd ask how long it was live, because that decides whether sessions must be ended.

### Q7. It's 00:10. All requests from your apps fail, the website works, and the servers show no errors. What do you do?

A healthy website and failing apps point to something only apps check, so I think of pins. The timing suggests an automatic certificate renewal at midnight.

I compare the public key that the server sends now with the pins in the live app versions. One `curl --pinnedpubkey` answers that. If they don't match, I don't touch the app. I ask the server team to put back the previous certificate, which is normally still valid, or one made with the backup key. That fixes everyone at once.

Then I look at all regions, not just one. Tomorrow we turn off the creation of new keys at renewal, add the pin check in front of each deployment, and set an expiry in the next version. I'd also open the question whether we need pins at all, since they've now caused more damage than the attack.

### Q8. A tester reports "traffic can be intercepted" and shows your requests in a proxy. Is that a finding?

I ask how they did it. If it was a debug build, or an iPhone where they gave their own root full trust, then the app did what the platform intends. I'd note it as accepted, unless our data justifies pinning.

If it was the store build on a normal Android phone, it's a real finding, because apps ignore user roots there. Something in the app trusts too much.

If they needed root and a hooking tool, it isn't a hole in the network code. The owner of the phone can always look at the app's traffic.

In each case I read the requests they captured. That's the useful part: ids that can be changed, secrets in URLs, more fields than the screen needs. The server must be safe when somebody reads and edits these requests.

### Q9. A partner wants us to encrypt the request body on top of TLS. What do you answer?

I ask who should not be able to read it. If the answer is "someone on the network", TLS already does that. A key in the app adds nothing against the phone's owner, because they can take it out.

There are good reasons. If a CDN, a gateway or our own logs shouldn't see a card number or a health record, then encrypting that one field for the final service makes sense. The app uses the public key of that service, and only the service holds the private key.

If the goal is that a request can't be changed or repeated, encryption is the wrong tool. A signature from a device key with a one-time value is the right one.

The costs are real: key rotation, harder debugging, and no filtering at the gateway. So I'd do it for a few fields and a named reader.

### Q10. How would you use client certificates (mTLS) in a consumer app?

With mTLS the server also asks the client for a certificate. The common mistake is one certificate for all users, packed into the app. Everyone can extract it, so it proves nothing.

It makes sense when each device has its own key. The app creates the key in the Secure Enclave or Keystore, sends the public part after a strong sign-in, and gets a certificate for that device. A stolen session token is then useless elsewhere, because the thief lacks the key.

For consumers I'd normally choose signed requests or DPoP, which bind a token to a device key in a similar way. They pass through CDNs and company proxies more easily, and there are no certificates to renew on millions of phones. mTLS fits managed devices, such as tablets in a warehouse, where someone runs the certificates anyway.

### Q11. You own the mobile platform for six app teams. How do you keep network security from getting worse?

I give all teams one network client, so there's one place for timeouts, error names and trust settings. Creating another client needs a reason in the review.

CI checks the finished app and not only the source, because SDKs add things during the build: the merged manifest, the network config inside the APK, the final `Info.plist`. A new exception for plain HTTP or a `user` anchor fails the build, unless it's on a short list with an owner and an end date.

Then there's the refusal test with bad servers, for each stack we ship, Dart included. In production I chart certificate errors by app version and region, with an alert. That finds in minutes what a yearly pentest finds too late.

## Problem solving

### Problem 1: Leave an old pin behind

Your iOS and Android apps pin an intermediate certificate of your authority. There's one pin and no expiry. The authority announces that in ten weeks it will issue only from a new intermediate. 22% of your active users run versions older than three months. Write the plan.

#### Solution

**First, buy time.** Ask when your next renewal is due. If the certificate can be renewed from the old intermediate just before the change, the installed apps keep working until that certificate expires. Find out its latest possible date. This number drives everything else.

**Second, stop adding to the problem.** This week, ship a version for both platforms without that pin. If a rule demands pinning, use two of your own keys and an expiry. From now on, new installs are safe.

**Third, move users.** Chart active users by version. Start with a message in the app, and later show a screen that requires the update. Do it while old versions can still reach you: after the change they can't even download the message.

**Fourth, decide about the rest.** Some phones can't update because their system is too old. Count them, and agree with the product owner on the day when they're cut off.

**Last, change the certificate in steps:** one region first, watch the error rate by app version, keep the old certificate ready.

### Problem 2: Android users at one customer have "no internet"

Your work-order app runs well everywhere except at one large customer. There, all Android phones show "No internet connection" in the office and work on mobile data. iPhones have no problem. The customer says that nothing changed. What do you think, how do you prove it, and what do you offer?

#### Solution

**Hypothesis.** The office network inspects TLS traffic. The proxy answers with its own certificates, signed by the company's root. That root was installed through device management. iPhones trust it at once, while Android apps ignore such a root, so the handshake fails. "No internet" is your own app naming the error badly.

**Proof.** Ask the customer's IT to run `openssl s_client -connect api.example.com:443` in the office network. If the issuer is the company and not your public authority, it's confirmed.

**What it also means.** The iPhones work because the customer's proxy reads their traffic. Tell your security contact, since the data may include information about other people.

**Options, best first:**

1. The customer adds your host to the list that isn't inspected. This is normal for business apps, and it solves both platforms.
2. If the customer insists on inspection, build a managed version for them that trusts their root for your host only. It needs a contract, an owner and an end date.
3. Don't add `user` to the trust anchors of the public app. That would weaken every other user to fix one office.

**Afterwards,** give certificate errors their own message and code, so that the next case takes five minutes.

## Recap

- A safe and an unsafe app look the same until you show them a server they must refuse.
- TLS proves the server's name and hides content. It doesn't hide the destination, and it doesn't stop the phone's owner.
- Android apps ignore roots that users or companies install. iOS apps accept them once they're trusted.
- App Transport Security and the network security config don't reach Dart's own client or SDKs with their own TLS.
- Default in 2026: don't pin. Never pin a key that belongs to a public certificate authority.
- If a rule demands pins: keys you control, a backup from day one, an expiry, and a check before each change.
- The server may only move to a key that every supported app version already knows.
- Give certificate errors their own name and metric, reported through a host without pins.
- Watch Certificate Transparency logs for your domains. It costs nothing.
