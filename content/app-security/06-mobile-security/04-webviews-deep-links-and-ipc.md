---
title: WebViews, Deep Links and IPC
summary: "The doors into your app that other people can push: web pages inside it, links from anywhere, and other apps on the same phone. Which caller you can identify on iOS and Android, and what to do when you can't."
level: senior
tags: [mobile-security, webview, deep-links, intents, app-extensions, ios, android]
checked: 2026-12-27
---

## Overview

A pull request adds a help page inside a clinic app. The page talks to the app through a small JavaScript bridge, so the author checks the address first:

```kotlin
fun isOurPage(url: String) =
    URI(url).host.endsWith("clinic.example")
```

Four unit tests are green, and the reviewer approves. One more line for the test shows the problem:

```text
true   https://clinic.example/help
true   https://help.clinic.example/
true   https://my-clinic.example/
```

`my-clinic.example` is a different domain. Anyone can register it, put a page there and send a link that opens inside the app, next to the bridge.

A phone app has three kinds of doors that the user's own taps don't control: **web pages** shown inside it, **links** that open it, and **other apps** on the same phone. The last group is called IPC, inter-process communication: one app asking another app to do something.

One question runs through all three. **Who is calling, how do I know, and what may this caller ask for?** Often the honest answer to the middle part is "I can't know". Then the door must be safe for everybody.

Interviewers start with "how do you secure deep links?" and "what can go wrong in a WebView?". Senior candidates are pushed further: iframes, intents inside intents, links that log you in as someone else, and what an app extension can read.

## How it works under the hood

### Three doors, and who can knock

```mermaid
flowchart TD
  P["Web page"] --> C{"Who? What? Allowed?"}
  L["Link"] --> C
  O["Other app"] --> C
  C -->|yes| A["Action in your app"]
  C -->|no| H["Ignore, or home screen"]
```

| Door | Can you identify the caller? |
| --- | --- |
| JavaScript bridge | Yes, by origin, if you use the right API |
| Universal Link or App Link | No. You only know that the address is yours |
| Custom scheme (`clinic://`) | No. iOS names only apps of your own team |
| Android provider, bound service | Yes, the system tells you the calling app |
| Android exported activity | Only with a permission or a result, as a rule |
| iOS app group | Yes: only apps and extensions of your team |

A verified link proves where the link leads. It doesn't prove who wrote it. `https://clinic.example/book?doctor=12` may come from your newsletter, or from a stranger's message.

This is the **confused deputy** problem, a term worth knowing for the interview. Your app has rights that the caller doesn't have: the user's session, private files, permissions. The caller can't use them directly, so it asks your app to do it. Every bug on this page has that form.

### WebViews: the bridge is an API

A **WebView** is a browser engine inside your app. A **bridge** lets the page call native code. As soon as you add one, any script in that page can use it. So treat a bridge like a public API: few methods, checked input, no method that returns a secret.

The platforms differ in what they tell you about the caller.

| Bridge | Reachable from | Origin of the caller |
| --- | --- | --- |
| Android `addJavascriptInterface` | Every frame, also an advert's iframe | Not given |
| Android `addWebMessageListener` | Only origins on your list | Given, with `isMainFrame` |
| iOS `WKScriptMessageHandler` | Every frame | Given in `frameInfo` |
| Flutter `JavaScriptChannel` | Every frame | Not given |
| React Native `onMessage` | Every frame | Given as `url` |

An **origin** is scheme, host and port together, for example `https://clinic.example`. A **frame** is a page inside a page.

The first row surprises people. If your own page shows a third-party video or an advert in an iframe, that iframe can call your `addJavascriptInterface` object too. Checking the WebView's current address doesn't help, because the address on top is still yours.

In Flutter, the message object has one field, `message`, and the Android side of `webview_flutter` uses `addJavascriptInterface` (version 4.14 in December 2026). So in Flutter you can't check the sender. Load only pages that you fully own, without foreign frames, or write a small platform view with the better API.

React Native's WebView (17.2) registers its bridge for all origins and passes the origin or frame address in `event.nativeEvent.url`. On old Android WebViews it falls back to the address of the page on top. Compare it yourself in each handler.

### A bridge can't tell your script from an injected one

Origin checks stop foreign pages. They don't stop **XSS** (cross-site scripting: someone else's script running inside your page). A script injected into `clinic.example` has the origin `clinic.example`.

So the second defence is what the bridge can do at all:

- **Say what, never how.** `openAppointment(id)` is fine. `request(url, headers)` or `readFile(path)` hands over the whole app.
- **No tokens to JavaScript.** If the page needs a session, let native code get a single-use code from your server. The page swaps it for an `HttpOnly` cookie, which scripts can't read.
- **Confirm in native UI** for anything that costs money or changes the account. A page can't tap a native button.

iOS adds two tools. `WKContentWorld` keeps your injected scripts apart from the page's own variables. The page and your script still share the DOM, so data you write into the page is visible to it.

**App-bound domains** go further. You list up to ten domains under `WKAppBoundDomains` in `Info.plist`. From then on, only web views that set `limitsNavigationsToAppBoundDomains` may use message handlers and script injection, and they can navigate only to your listed domains. The check looks at the top page, so foreign iframes can still be there.

### Where a page may go

Checking the first address isn't enough. A page can redirect, and a user can follow a link. Check each navigation, and send everything that isn't yours to the real browser: a Custom Tab on Android, `SFSafariViewController` on iOS.

Two gaps to know on Android: `shouldOverrideUrlLoading` isn't called for POST requests, and not for an address that you pass to `loadUrl` yourself. So check before `loadUrl`, and never rely on navigation checks alone. The origin check inside the bridge is the one that must hold.

Compare hosts with **exact match against a short list**. Here is what each popular shortcut accepts, run on ten addresses (cut to six):

```text
contains starts  ends    exact
true    true    true    true    https://clinic.example/help
true    false   true    false   https://my-clinic.example/
true    false   true    false   http://clinic.example/help
true    true    false   false   https://clinic.example@other.example/
true    true    false   false   https://clinic.example.other.example/
true    false   false   false   https://other.example/?x=clinic.example
```

In the fourth address, everything before `@` is a user name and the real host is `other.example`. Refuse any address with user information in it. Parsers also disagree about odd addresses: with a backslash before the `@`, Swift's `URLComponents` reads one host and the web's own parsing rules give another. When your check and the WebView read an address differently, the check is worth nothing.

### Links: hijacking and forged requests

Two different things go wrong with links.

**Hijacking: your link reaches another app.** Any app can register `clinic://`. On iOS, Apple calls the result undefined when two apps claim the same scheme. On Android, the user may see a list of apps. If a login code or a reset token travels in such a link, the other app has it.

Universal Links (iOS) and verified App Links (Android) solve this. Your website publishes a file that names your app, so nobody else can claim the address. The Login on Mobile topic covers the sign-in part.

**Forged requests: a stranger's link reaches your app.** Verification doesn't help here at all. The handler must assume the worst about the sender:

- Parse into a **closed list of actions** with typed values. Unknown means "open the home screen".
- A link **opens a screen**. It never pays, deletes, accepts or changes a setting. The user presses a button for that.
- Don't take an address from a link and load it: `clinic://web?url=...` turns every link into a visit to someone's page inside your app.
- The server still checks that this user may see appointment 12.

One case is often missed. A link such as `/login?token=...` can log the user in **as the attacker**. The victim then adds a health record or a card, and it lands in the attacker's account. Accept a login link only if this app asked for it a moment ago, and show the account name before going on.

### Android: components are doors

An **exported** component (activity, service, receiver or content provider) can be started by any app. The guide's Android Security and Intents topics show the basic rules. Four details separate a senior answer:

| Problem | Why it works | Fix |
| --- | --- | --- |
| Nested intent | You start an `Intent` found in extras, with your identity | Take a `PendingIntent`, or `IntentSanitizer` |
| Mutable `PendingIntent` | The receiver fills in empty fields, your app acts | Explicit intent and `FLAG_IMMUTABLE` |
| File address from outside | `file:///data/user/0/your.app/...` is readable for **you** | Accept `content://` only, refuse your own authorities |
| File name from outside | The name contains `../` | Make your own name |

A **`PendingIntent`** is a token that lets another app run your intent later, as you. Give it away with nothing in it that the holder can change.

On the last row: `File(inbox, "../settings.xml")` really points one folder up. Show the foreign name on the screen, and store the file under a name you made, with a size limit while you read it.

Android 16 blocks some launches of nested intents for every app. Android 15 added a manifest option for activities, `android:requireContentUriPermissionFromCaller`. Set to `read`, the start fails when the caller sends a `content://` address that it can't read itself (in the data, `EXTRA_STREAM` or clip data, not in your own extras). Both are a second net. Your own check comes first, because many phones run older versions.

If a component must be open to your other apps, protect it with a permission of `protectionLevel="signature"`. Then only apps signed with your key get in. Apps of partners need a different design: usually a server call with their own login.

### iOS: fewer doors, but not zero

iOS apps can't start each other's screens. What they have instead:

- **App extensions** (share sheet, widgets, keyboards) run in their own process. A share extension receives files from any app, so it needs the same care with names, sizes and types.
- **App groups** are a folder and a `UserDefaults` suite shared by your apps and extensions. Everything in it is readable for every target of the group, including an SDK inside a small widget. Share the minimum: a widget needs the next appointment, not the refresh token.
- **Custom keyboards** see what the user types. Password fields use the system keyboard automatically. For other sensitive fields, an app can refuse third-party keyboards as a whole.
- **App Intents** are your functions offered to Siri, Shortcuts and widgets. By default your own intents run **without authentication, also on a locked phone**. (Intents built on one of Apple's schemas can start stricter.) Set `authenticationPolicy` on each intent that reads or changes private data, or a shortcut becomes a way around your login screen.

> [!SENIOR]
> Give each door an owner and keep the list in the repository: bridge methods, link patterns, exported components, app groups, app intents. A new line in that list is a security review.

## Code examples

### One address check for all WebViews

```kotlin
private val ourHosts = setOf("clinic.example", "help.clinic.example")

fun isOurPage(url: String): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    return uri.scheme == "https" &&
        uri.rawUserInfo == null &&
        uri.port in setOf(-1, 443) &&
        uri.host?.lowercase() in ourHosts
}
```

It says no when it doesn't understand. A forgotten subdomain is a bug report. A forgotten check is an incident. Note that `old-promo.clinic.example` is refused too: a "wildcard" for all subdomains trusts every forgotten server you ever had.

### Android: a bridge with an address list

```kotlin
val origins = setOf("https://clinic.example", "https://help.clinic.example")

fun attachBridge(webView: WebView, run: (HelpCommand) -> Unit) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    WebViewCompat.addWebMessageListener(
        webView, "clinicApp", origins
    ) { _, message, _, isMainFrame, _ ->
        if (!isMainFrame || message.type != WebMessageCompat.TYPE_STRING)
            return@addWebMessageListener
        val command = HelpCommand.parse(message.data) ?: return@addWebMessageListener
        run(command)
    }
}
```

There is no fallback to `addJavascriptInterface`. An old WebView shows the help page without the extra buttons. The type check matters: `message.data` throws an exception when the page sends an `ArrayBuffer`. The listener runs on the main thread, so hand slow work to a coroutine.

### iOS: the same rules

```swift
final class HelpBridge: NSObject, WKScriptMessageHandler {
    let onCommand: (BridgeCommand) -> Void
    init(onCommand: @escaping (BridgeCommand) -> Void) { self.onCommand = onCommand }

    func userContentController(_ controller: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame,
              origin.protocol == "https",
              origin.host == "clinic.example",
              origin.port == 0,       // 0 means the default port
              let command = BridgeCommand(message.body)
        else { return }      // count it, without the content
        onCommand(command)
    }
}
```

`BridgeCommand` is an enum with two cases, `close` and `openAppointment(id: Int)`. Its initialiser takes the message body and returns `nil` for an unknown name, a missing id or an id below 1. A page can't ask for something that has no case.

## Pitfalls and interview traps

> [!TRAP]
> "We use Universal Links, so our deep links are secure." They stop another app from receiving your links. They say nothing about who created the link. A stranger's link to your domain opens your app in the same way, so parameters are still untrusted input.

> [!TRAP]
> "We check `webView.url` before we answer the bridge." That's the page on top. The call may come from an iframe inside it, or the page may have changed since the message was sent. Use the origin that arrives with the message.

> [!TRAP]
> "The activity isn't exported, so nobody can reach it." Another component of your own app can be asked to open it: a nested intent, or a mutable `PendingIntent`. Not exported means "not directly".

> [!TRAP]
> "The certificate error only happens in staging, so we call `proceed()`." The line ships in the release and accepts every server for every user. Google Play also warns about it. Install a real certificate on staging.

> [!TRAP]
> "It's our own page, so the bridge can give it the access token." One injected script, or one compromised analytics tag on that page, can then read the token too. Give the page a cookie that scripts can't read, and give the bridge commands only.

## Interview questions

### Q1. How do you secure deep links in a mobile app?

I separate two problems. The first is hijacking: another app receives my link. I solve it with Universal Links on iOS and verified App Links on Android, because custom schemes can be registered by anyone. Nothing secret goes into a custom scheme.

The second is forged links: a stranger sends the user a link to my own domain. Verification doesn't help there. So I parse links into a closed list of actions with typed parameters, and anything unknown opens the home screen. A link only opens a screen. It never pays, deletes or changes a setting without a button press.

The server checks permissions again, since an id in a link can be any id. I also test the handler with broken and hostile links, not just with the ones from marketing.

### Q2. What can go wrong with a WebView that has a JavaScript bridge?

Any script that runs in the WebView can call the bridge. That may be a foreign page after a redirect, an iframe with an advert, or an injected script in my own page.

I load only addresses from an exact list, open everything else in the system browser, and check the origin on each message. On Android I use `addWebMessageListener` with allowed origins instead of `addJavascriptInterface`. On iOS I check `frameInfo`: main frame, https, my host.

Then I keep the bridge small: named commands with checked values, no "call this address" and no method that returns a token. If my own page has an XSS bug, the attacker can only do what those few commands allow.

### Q3. What is wrong with this check: `url.startsWith("https://shop.example")`?

It compares text, not the host. `https://shop.example.other.example/` begins with the same characters, and so does `https://shop.example@other.example/`, where `shop.example` is only a user name. Both lead to `other.example`.

`endsWith` on the host has the opposite hole: `my-shop.example` ends with `shop.example`. And `contains` accepts the name in a query parameter.

I parse the address, require https, refuse user information and unusual ports, and compare the host with a short list of exact names. If parsing fails, the answer is no. I'd put this into one function with a table of good and bad addresses as its test, because the same check is usually written three times in an app with three different holes.

### Q4. Why is `addJavascriptInterface` considered weak, and what replaces it?

It puts a Java or Kotlin object into every frame of the page, including iframes from other companies, and it doesn't tell you who called. You can't write an origin check because the information isn't there.

`WebViewCompat.addWebMessageListener` takes a set of allowed origins. The object exists only in frames that match, and each message brings the origin and whether it came from the main frame. It's also asynchronous, while the old API blocks JavaScript until the method returns.

It doesn't protect against XSS on my own site, because an injected script has my origin. So I still check the message and avoid powerful commands. For very old WebViews I'd switch the feature off rather than fall back to the weak bridge.

### Q5. How do Universal Links and App Links prove ownership, and what don't they prove?

The website and the app name each other. The site serves a JSON file at a fixed address, `apple-app-site-association` or `assetlinks.json`, which names the app. The app declares the domain in its entitlement or manifest. The system compares both, so another app can't claim the address.

On Android the file holds the fingerprint of the certificate that signs the app on the user's phone. With Play App Signing that's Google's key, and with the newer post-quantum signing there can be several fingerprints. A missing one sends links to the browser.

They don't prove who made the link or that the user wanted it. That's why the handler still treats parameters as hostile.

### Q6. What is an exported component on Android, and how do you decide whether one should exist?

It's an activity, service, receiver or provider that other apps can start. The launcher screen must be exported. Link handlers must be. Most others shouldn't.

For each one I ask who the caller is. Only my own app: not exported. Another app from my company: exported with a permission of level `signature`. Anybody: then it's a public endpoint, and I check every extra and show the login screen if the content needs it.

I look at the merged manifest of the release build, because libraries add components that nobody on the team wrote. I keep the agreed list in the repository and let the build fail when a new one appears.

### Q7. Explain intent redirection and why it's dangerous.

My exported activity receives an intent, and one of its extras is another intent, for example "where to go after login". If I pass it to `startActivity`, the system sees my app as the caller. So a foreign app can reach my private activities, or get access to my content provider through grant flags.

My app is a confused deputy: it lends its rights to someone who has none.

The best fix is not to accept intents at all. I take a simple value, such as a screen name from a closed list. If another app really needs a callback, it gives me a `PendingIntent`, which runs with its own identity. Android 16 blocks many of these launches by default, but that covers only new phones.

### Q8. A partner wants to open your app with a link that logs the user in automatically. What do you say?

I'd want to know what problem they have, because the simple version is risky. A link with a session token can be forwarded, logged or previewed by a mail scanner. There's also a quieter problem: an attacker sends a link that logs the victim into the **attacker's** account. The victim then adds a card or a document there.

I'd propose a single-use code with a life of about a minute, on a verified link, exchanged by the app at our server. The app shows which account it is and asks before it switches.

If a session already exists for another user, the link never replaces it silently. And for sensitive actions the user still signs in normally, whatever the partner says.

### Q9. How do you share a login between your app and its share extension on iOS?

With a keychain access group for the secret, and an app group for harmless data. Both are limited to apps and extensions of the same developer team.

I ask first whether the extension needs the full session. Often a separate token with one right, "upload a document", is enough. If the extension or an SDK inside it leaks, the damage stays small.

The extension treats its input as untrusted: it limits the size, checks the type by content and stores the file under its own name.

### Q10. You take over an app with 40 bridge methods used by 12 web teams. What do you do in the first month?

I start with facts: which methods exist, which pages call them, from which origins. I add a counter per method and origin, without message content. In two weeks that shows what is unused.

At the same time I close the worst holes, in this order: methods that return tokens or make free network calls, foreign origins, then foreign frames. I can block by a remote switch per method, so a mistake doesn't need a store release.

Then I change the contract. The remaining methods become versioned commands with a schema, an owner and a list of origins. New ones need a review.

I'd tell the teams the dates early, because a broken checkout page would cost the project its support.

### Q11. A researcher reports that a link opens any website inside your app. How bad is it, and what do you do tonight?

I check three things. Does that WebView have a bridge, and with which methods? Do we add headers or cookies with a session to its requests? What does the user see: is there an address bar, or does a foreign login form look like ours?

Without bridge and session it's mostly a phishing problem. With a token-returning bridge it's an account takeover, and I treat it as an incident.

Tonight I'd close it on the server if possible: a remote switch that opens external addresses in the browser. If links pass through our domain, we can also stop redirecting them. Then I look in the logs for past use, prepare a release with an exact host list, and answer the researcher with a date.

### Q12. Which mistakes do you see in Flutter and React Native that native teams make less often?

Both hide the platform's API, so people don't notice what is missing. In Flutter, a message from a JavaScript channel carries only text, no origin, so you can't check the sender. In React Native the address is there in `event.nativeEvent.url`, but the examples people copy ignore it. And `originWhitelist` is a prefix match, so it isn't a check for one exact host.

For links, routing libraries turn an address directly into a screen with parameters. So each screen is reachable from outside with any values. I put one function between the link and the router that allows only listed routes.

And in both, plugins add activities, receivers and permissions to the Android manifest that nobody on the Dart or JavaScript side ever sees.

## Problem solving

### Problem 1: Review a notification tap

A school app sends push messages. The payload contains a `link`, and tapping the notification runs this code:

```kotlin
class PushActivity : AppCompatActivity() {      // exported = true
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val link = intent.getStringExtra("link") ?: return finish()
        webView.settings.javaScriptEnabled = true
        webView.addJavascriptInterface(SchoolBridge(session), "school")
        webView.loadUrl(link, mapOf("Authorization" to "Bearer ${session.token}"))
    }
}
```

"Only our server sends pushes," the author says. Name the problems, and give a better design.

#### Solution

1. **The activity is exported.** Any app on the phone can start it with its own `link` extra. The push server isn't involved. A notification uses a `PendingIntent`, which can open a private activity, so set `exported="false"`.
2. **The link is loaded without a check**, and the access token goes along as a header. The first foreign address receives the session.
3. **The bridge gets the session object**, and every frame of whatever page is loaded can call it.
4. **The whole design is wider than the need.** The push only has to open a message, a timetable or a report.

A better version sends `{"screen": "report", "id": 512}`. The app maps it to a closed list of native screens, checks that a user is logged in, and loads the report from the API. If a report must stay a web page, build the address in the app from the id, open it on a fixed host, and give it a session by a single-use code.

Also ask who can send pushes. If a marketing tool can, it can now only open screens, not addresses.

### Problem 2: Write the test for a link handler

A delivery app handles `https://parcel.example/track/{number}` and `https://parcel.example/pickup/{shop}?slot={1..8}`. Which cases belong in the test, beyond the two that work?

#### Solution

Write a table with the address and the expected result. Each group is one kind of mistake.

| Group | Example | Expected |
| --- | --- | --- |
| Wrong host | `https://my-parcel.example/track/1` | Home |
| Wrong scheme | `http://parcel.example/track/1` | Home |
| Unknown path | `/admin`, `/track` with no number | Home |
| Bad value | number with 5,000 characters, slot `0`, `9`, `two` | Home or an error text |
| Encoding | `%2e%2e%2f` in the number, a line break | Refused |
| Repeated parameter | `?slot=2&slot=7` | One defined answer |
| State | logged out, other user, app just started | Login, then the same screen |

Then one test for the behaviour: opening the pick-up link shows the slot, and **no request that changes data** leaves the app before the user presses the button. You can check that with a fake server that records calls.

## Recap

- Ask at each door: who calls, how do I know, what may they ask for.
- A bridge is an API for every script in the page. Few commands, checked values, no secrets.
- Check the origin that comes with the message, not the address of the WebView. Frames count.
- Compare hosts exactly, after parsing. `contains`, `startsWith` and `endsWith` all have holes.
- Verified links stop hijacking. They don't make the parameters trustworthy.
- A link opens a screen. Actions need a button, and the server checks permission.
- Your app can be a confused deputy: nested intents, mutable `PendingIntent`s, `file://` addresses.
- On iOS, look at app groups, share extensions and App Intents, which run without login by default.
- Flutter's JavaScript channel gives no origin. React Native gives one, and you must compare it.
- Keep a list of all doors in the repository, and review each new line.
