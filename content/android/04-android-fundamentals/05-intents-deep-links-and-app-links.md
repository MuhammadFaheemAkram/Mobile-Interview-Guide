---
title: Intents, Deep Links & App Links
summary: How intents are resolved, PendingIntent identity and mutability, deep links versus verified Android App Links, routing links into Compose navigation, intent redirection and other intent attacks, package visibility and the Activity Result APIs.
level: advanced
tags: [android, kotlin, intents, pendingintent, deep-links, app-links, navigation, security, activity-result]
checked: 2026-12-23
---

## Overview

An `Intent` is a message object that asks the system to do something on your behalf: start an activity, start or bind a service, or deliver a broadcast. Every cross-component call in Android goes through one, and every link that opens your app arrives as one. A `PendingIntent` is a token that lets another app (the notification shade, the alarm manager, a widget host) fire an intent later **with your app's identity and permissions**.

Interviewers use this topic for three reasons. It tests whether you understand that the system, not your app, resolves and delivers intents (through `ActivityTaskManagerService` and `PackageManagerService` over Binder). It is a security topic: intent redirection, mutable `PendingIntent` hijacking and unprotected exported components are among the most common Android vulnerabilities found in real apps. And it is a product topic: links from marketing emails, password reset flows, QR codes and push notifications all land on a deep link handler, and a senior engineer is expected to design one that verifies the domain, validates parameters, builds a sensible back stack and survives process death.

This page covers explicit and implicit intents and how resolution works, package visibility, `PendingIntent`, deep links versus Android App Links, routing links into Navigation Compose and Navigation 3, intent security, and the Activity Result APIs. Launch modes and task flags are owned by Activity Lifecycle, Tasks & Back Stack; notification `PendingIntent`s and trampolines by Notifications & Push Messaging; exported receivers and providers by Broadcast Receivers & Content Providers.

## How it works under the hood

### What an Intent carries

An `Intent` is a `Parcelable` bag of fields. Some fields take part in resolution, some only carry data.

| Field | Used for resolution | Notes |
| --- | --- | --- |
| `component` (`ComponentName`) | Yes, and it short-circuits everything | Set means **explicit**: the system skips filter matching |
| `package` | Yes | Limits implicit resolution to one package. Makes an implicit intent "explicit enough" for Android 14 rules |
| `action` | Yes | A string such as `Intent.ACTION_VIEW` or `"com.example.action.SYNC"` |
| `categories` | Yes | Every category in the intent must appear in the filter |
| `data` (URI) and `type` (MIME) | Yes | Matched against `<data>` elements. Setting `data` clears `type` and vice versa, use `setDataAndType` |
| `extras` (`Bundle`) | No | Arbitrary payload. Not part of identity, which matters for `PendingIntent` |
| `flags` | No | Launch flags (`FLAG_ACTIVITY_NEW_TASK`), URI grant flags (`FLAG_GRANT_READ_URI_PERMISSION`) |
| `clipData` | No | Carries URIs for grants on share intents |

Two consequences come straight from this table. First, extras never decide where an intent goes, so you cannot "route" with extras. Second, `Intent.filterEquals()` compares action, data, type, identifier, package, component and categories but **not** extras, and that comparison is what makes two `PendingIntent`s "the same".

### The journey of `startActivity`

```mermaid
sequenceDiagram
  participant App as CallerApp
  participant ATMS as ActivityTaskManager
  participant PMS as PackageManager
  participant Target as TargetProcess
  App->>ATMS: startActivity over Binder with Intent
  ATMS->>PMS: resolveIntent for caller uid
  PMS-->>ATMS: matching activities, package visibility not applied to launches
  ATMS->>ATMS: permission, exported and background launch checks
  ATMS->>ATMS: pick task using flags, launchMode and affinity
  ATMS->>Target: start process via Zygote if needed
  ATMS->>Target: schedule launch transaction
  Target->>Target: Activity onCreate with getIntent
```

Your process never talks to the target directly. It parcels the intent and sends it over Binder to `system_server`. There, the activity manager asks the package manager to resolve it (package visibility filters `PackageManager` queries, not activity launches), checks that the target is exported or belongs to the same uid, checks permissions declared on the component, applies background activity launch (BAL) rules, chooses or creates a task, and finally tells the target process to create the activity. If the target process is not running, it is forked from Zygote first.

This is why intents are the security boundary of Android apps. Anything an exported component receives may come from any app on the device, with any fields filled in.

### Explicit versus implicit intents

- **Explicit**: the component is named (`Intent(context, DetailActivity::class.java)` or `setComponent`/`setClassName`). No filter matching happens. Used for everything inside your own app and for services.
- **Implicit**: you describe the action and data, and the system finds components whose `<intent-filter>` matches. Used to ask other apps to do things: share, view a URL, dial, pick a contact.

Rules that changed over time and are asked in interviews:

| Version | Rule |
| --- | --- |
| Android 5.0 (API 21) | `bindService()` with an implicit intent throws. Always use explicit intents for services |
| Android 8.0 (API 26) | Manifest receivers no longer get most implicit broadcasts (see Broadcast Receivers & Content Providers) |
| Android 11 (API 30) | Package visibility: you only see packages you declare in `<queries>` or that are visible by default |
| Android 12 (API 31) | For apps targeting 31: any component with an intent filter must declare `android:exported`, or the app cannot be installed; `PendingIntent` must state mutability |
| Android 13 (API 33) | When the **target** app targets 33+, an external intent is delivered to an exported component that declares filters only if it matches one of them, even when the intent is explicit |
| Android 14 (API 34) | For apps targeting 34: implicit intents are delivered only to **exported** components (use an explicit intent or `setPackage` for your own unexported ones); creating a **mutable** `PendingIntent` around an implicit intent throws |
| Android 16 (API 36) | Opt-in "safer intents" via `android:intentMatchingFlags="enforceIntentFilter"`: explicit cross-app intents must match the filter, and intents without an action match nothing. Default intent redirection hardening for all apps |

### Intent filter matching

For implicit intents, the package manager runs three tests against each `<intent-filter>`. The intent must pass all three.

1. **Action test**: the intent's action must be listed in the filter. A filter with no `<action>` matches nothing.
2. **Category test**: **every** category in the intent must be in the filter. Extra categories in the filter are fine. `startActivity()` adds `CATEGORY_DEFAULT` implicitly, so an activity filter without `android.intent.category.DEFAULT` never receives implicit `startActivity` calls. That is the most common "why does my filter not work" bug.
3. **Data test**: scheme, host, port, path and MIME type are compared against the `<data>` elements. All `<data>` elements in one filter are merged into a combination, which surprises people: `scheme="https" host="a.com"` and `scheme="myapp" host="b.com"` in the same filter also match `myapp://a.com` and `https://b.com`. Use separate filters for unrelated URI shapes.

If several activities match, the user sees the resolver ("Open with") and may set a default. `Intent.createChooser()` always shows the chooser and never lets the user set a default, which is right for `ACTION_SEND`.

```mermaid
flowchart TD
  I["Implicit Intent"] --> V["Collect activities, visibility does not limit launches"]
  V --> A["Action test"]
  A --> C["Category test, DEFAULT added by startActivity"]
  C --> D["Data test: scheme, host, path, MIME"]
  D --> N{"How many matches"}
  N -->|"zero"| E["ActivityNotFoundException"]
  N -->|"one or a default is set"| S["Start that component"]
  N -->|"several"| R["Resolver dialog or chooser"]
```

### Package visibility

Since Android 11, an app targeting API 30+ sees a **filtered** view of installed packages. For apps you cannot see, `PackageManager.queryIntentActivities` and `resolveActivity` return nothing and `getPackageInfo` throws `NameNotFoundException`. Some packages are always visible (the system, apps that started or bound you, the app that installed you, apps providing content you were granted). For the rest you declare intent in `<queries>`:

```xml
<queries>
    <!-- A specific package you integrate with -->
    <package android:name="com.example.partnerwallet" />
    <!-- Any app that can handle this intent -->
    <intent>
        <action android:name="android.intent.action.VIEW" />
        <data android:scheme="geo" />
    </intent>
    <!-- A content provider authority -->
    <provider android:authorities="com.example.partner.provider" />
</queries>
```

Visibility affects **queries**, not activity launches (starting or binding another app's *service* does need it). `startActivity` with an implicit intent still works when the handler is not visible to you, because the visibility filter is skipped when resolving for a launch. That is why the recommended pattern is to call `startActivity` and catch `ActivityNotFoundException`, rather than calling `resolveActivity()` first, which returns `null` for invisible handlers and makes you wrongly hide a feature.

`QUERY_ALL_PACKAGES` exists but Google Play only permits it for specific use cases (launchers, antivirus, device management and similar) with a declaration. A normal app that requests it will be rejected.

### PendingIntent: a capability held by the system

A `PendingIntent` is a reference to a token that lives in `system_server`. It records the intent, the operation (activity, activities, service, foreground service or broadcast), the creator's uid and the flags. Whoever holds the token can call `send()`, and the system performs the operation **as the creator**. That is how a notification opens your unexported activity, and why handing out a sloppy `PendingIntent` is dangerous.

```mermaid
flowchart LR
  A["Your app creates PendingIntent"] --> T["Token in system_server: intent, op, uid, flags"]
  T --> H1["NotificationManager"]
  T --> H2["AlarmManager"]
  T --> H3["Widget host or other app"]
  H1 -->|"send"| T
  T -->|"runs as your uid"| C["Your component"]
```

**Identity.** Two requests for a `PendingIntent` return the same token if the operation, the request code and `Intent.filterEquals()` all match. Extras are not part of that check. So `getActivity(ctx, 0, Intent(ctx, Detail::class.java).putExtra("id", 1), flags)` and the same call with `"id", 2` refer to **the same token**. What happens to the extras depends on the flags:

| Flag | Effect when a matching token exists |
| --- | --- |
| none | Return the existing token, keep its old extras |
| `FLAG_UPDATE_CURRENT` | Keep the token, replace its extras with the new ones (every holder now sends the new extras) |
| `FLAG_CANCEL_CURRENT` | Cancel the old token (holders' `send()` now fails) and create a new one |
| `FLAG_NO_CREATE` | Return the existing token or `null`. Used to check whether an alarm is set |
| `FLAG_ONE_SHOT` | The token can be sent once |
| `FLAG_IMMUTABLE` | The sender cannot change any field with `fillIn` |
| `FLAG_MUTABLE` | The sender may fill in unset fields (required for inline reply, bubbles, some location and alarm APIs) |

Classic production bug: a chat app builds a notification per conversation with request code `0` and `FLAG_UPDATE_CURRENT`. Tapping the first conversation's notification opens the second conversation, because both notifications share one token whose extras were overwritten. Fix: make the intents differ in identity (a unique `data` URI such as `app://chat/42`) or use a unique request code per conversation.

**Mutability.** Apps targeting Android 12+ must pass `FLAG_IMMUTABLE` or `FLAG_MUTABLE`, or creation throws `IllegalArgumentException`. Default to immutable. A mutable `PendingIntent` lets the holder fill in any field you left empty: if you left the component empty, a malicious holder can point your identity at your own unexported components or attach URI grant flags to your content provider. Android 14 made creating a mutable `PendingIntent` around an implicit intent throw for apps targeting 34 (opt out with `FLAG_ALLOW_UNSAFE_IMPLICIT_INTENT`, which you should not need).

**Background activity launches.** Starting an activity from the background has been restricted since Android 10. The rules around `PendingIntent` have tightened every year:

- Android 14 (targeting 34): a **sender** of a `PendingIntent` must opt in to lending its BAL privilege with `ActivityOptions.setPendingIntentBackgroundActivityStartMode(MODE_BACKGROUND_ACTIVITY_START_ALLOWED)`; a visible app binding a background app's service must pass `BIND_ALLOW_ACTIVITY_STARTS`.
- Android 15 (targeting 35): `PendingIntent` **creators** block BAL by default, and invisible windows no longer count as "visible". Stopping other apps from launching activities on top of yours in your task is a separate opt-in (`android:allowCrossUidActivitySwitchFromBelow="false"`).
- Android 16 added `MODE_BACKGROUND_ACTIVITY_START_ALLOW_IF_VISIBLE`, and Android 17 asks apps to migrate off `MODE_BACKGROUND_ACTIVITY_START_ALLOWED` to it and requires the same sender opt-in for `IntentSender.sendIntent()` (targeting 37).

The practical rule: an activity start must come from something the user is looking at or just tapped. If your design needs to pop an activity from the background, it needs a notification (full-screen intent only for calls and alarms) instead.

### Deep links, web links and Android App Links

Three things are often called "deep links". They differ in who can claim them and whether the user sees a disambiguation dialog.

| Kind | Example | Who can claim it | User experience |
| --- | --- | --- | --- |
| Custom scheme deep link | `myshop://product/42` | Any app can declare the same scheme | Resolver dialog if several apps claim it. Does nothing in a browser if no app is installed |
| Web link (unverified) | `https://shop.example.com/product/42` in a filter without verification | Any app | On Android 12+, opens in the **browser** by default unless the user enables the link for your app in settings |
| Android App Link (verified) | same URL, filter with `android:autoVerify="true"` and a matching `assetlinks.json` | Only the app whose signing certificate the domain lists | Opens straight in your app, no dialog. Falls back to the website when not installed |

**Verification.** For each filter with `autoVerify="true"`, `ACTION_VIEW`, categories `DEFAULT` and `BROWSABLE`, and `http`/`https` schemes, the system's domain verification agent fetches `https://<host>/.well-known/assetlinks.json` (after install and periodically). The file must be served over HTTPS with `application/json`, with **no redirects**, and must list your package name and the SHA-256 fingerprint of the certificate that signs the APK **on users' devices**. With Play App Signing that is Google's app signing key, not your upload key: copy the snippet from Play Console, App signing. With hybrid signing, the default for new apps, list every fingerprint shown there. Since Android 12, each host is verified independently (before 12, one failing host made the whole app unverified), and unverified web links go to the browser instead of showing a chooser.

```mermaid
sequenceDiagram
  participant Store as PlayStore
  participant Dev as Device
  participant Agent as VerifierAgent
  participant Web as ShopWebsite
  Store->>Dev: install app with autoVerify filters
  Dev->>Agent: request verification of each host
  Agent->>Web: GET well-known assetlinks.json over HTTPS
  Web-->>Agent: JSON with package and cert fingerprint
  Agent->>Dev: mark host verified or not
  Note over Dev: later, a tap on a shop URL opens the app directly
```

**Dynamic App Links.** On Android 15+ with Google services, `assetlinks.json` can carry `relation_extensions` with `dynamic_app_link_components`: ordered rules on path (`"/"`), query parameters (`"?"`) and fragment (`"#"`), with `"exclude": true` to send some URLs to the web. Devices refresh the file periodically, so the server can narrow which URLs open the app without an app release. Dynamic rules can only narrow the manifest's scope, never widen it, so keep the manifest broad (scheme and host) and refine on the server. Older devices ignore the extension. Android 15 also added `<uri-relative-filter-group>` inside the manifest filter for matching on query and fragment.

**Why App Links matter for security.** A custom scheme can be hijacked: any app can declare `myshop://` and receive your OAuth redirect or password reset token. Verified `https` App Links cannot be claimed by another app. Never put secrets in custom scheme links, and for OAuth on Android use App Links or the AppAuth pattern with PKCE so that an intercepted code is useless.

### Getting the link into the UI

A link arrives as `ACTION_VIEW` with `intent.data` set, either in `onCreate` (new activity instance) or in `onNewIntent` (an existing instance with `singleTop`/`singleTask`, or `FLAG_ACTIVITY_SINGLE_TOP`). In a single-activity Compose app the job is:

1. Read `intent.data` in `onCreate` **only if `savedInstanceState == null`**, otherwise you re-handle the link after every configuration change or process death restore.
2. Listen for `onNewIntent` (in `ComponentActivity`, `addOnNewIntentListener`) and call `setIntent()` if other code reads `getIntent()` later.
3. Parse the URI into a typed destination, **validate** every parameter, and decide the back stack (synthetic parent screens so Back goes somewhere sensible).
4. Gate on auth: if the destination needs a session, store the pending destination, show login, then navigate.

Navigation Compose (Nav2) does most of this for you: destinations declare `deepLinks`, and `NavController.handleDeepLink(intent)` is called automatically for the activity's intent when the graph is set. If the link arrived with `FLAG_ACTIVITY_NEW_TASK` (browsers normally set it), it builds the start destination plus the target; without the flag only the target is shown and Back returns to the calling app. Navigation 3 leaves the back stack to you, and since 1.2.0 (stable, September 2026) ships `DeepLinkRequest` and matchers (`UriDeepLinkMatcher`, `StaticKeyDeepLinkMatcher`, `withBackStack`) that turn an intent into a list of keys.

### Intent attacks a senior engineer should name

| Attack | How it works | Defence |
| --- | --- | --- |
| Intent redirection | An exported activity reads an `Intent` from extras and calls `startActivity` with it. The attacker uses your uid to reach your unexported components or grant themselves access to your provider | Do not forward nested intents. If you must, validate the target with `resolveActivity` and strip grant flags, or use `IntentSanitizer`. Better: accept a `PendingIntent`, which carries its creator's identity |
| Mutable `PendingIntent` hijack | You hand out a mutable token with an empty component. The holder fills in the component and grant flags | `FLAG_IMMUTABLE`, explicit intents |
| Unprotected exported component | An exported activity or service performs a privileged action (reset password, export data) on any caller's request | `exported="false"` unless it must be public, signature permissions for partner apps, validate the caller |
| Deep link parameter injection | `myapp://web?url=...` loads an attacker URL into an in-app WebView with JavaScript bridges, or a link triggers an action without confirmation | Allow-list hosts, never auto-perform state-changing actions from a link, require user confirmation |
| Custom scheme hijack | Another app claims your scheme and receives tokens | Verified App Links, PKCE, no secrets in links |
| Implicit intent leakage | You send sensitive data in an implicit intent or broadcast that any app can receive | Explicit intents or `setPackage`, receiver permissions |

Android 16 added default intent redirection hardening for all apps: the system refuses some launches of intents that were unparcelled from another intent's extras. `Intent.removeLaunchSecurityProtection()` opts a single nested intent out, which you should treat as a security review item. `StrictMode.VmPolicy.Builder().detectUnsafeIntentLaunch()` (API 31+) flags the pattern in debug builds.

### The Activity Result APIs

`startActivityForResult` and `onActivityResult` are deprecated in `ComponentActivity` and `Fragment`. The replacement separates the **contract** (how to build the intent and parse the result) from the **registration** (where the callback lives):

- `ActivityResultContract<I, O>` has `createIntent(context, input)` and `parseResult(resultCode, intent)`, plus an optional `getSynchronousResult` (permissions use it to skip the dialog when already granted).
- `registerForActivityResult(contract) { result -> }` returns an `ActivityResultLauncher<I>`. In Compose, `rememberLauncherForActivityResult`.
- The `ActivityResultRegistry` stores the pending request keys in saved state. If your process dies while the camera app is open, the registry restores, and the result is delivered to the callback registered again in the new `onCreate`. This is why you must register unconditionally **before the lifecycle reaches STARTED** (as a property initialiser or in `onCreate`), never inside a click handler.
- Built-in contracts include `StartActivityForResult`, `RequestPermission`, `RequestMultiplePermissions`, `PickVisualMedia` (the photo picker), `TakePicture`, `CreateDocument`, `OpenDocument`, `OpenDocumentTree` and `GetContent`.

### Size limits

Intents travel over Binder, whose per-process transaction buffer is 1 MB shared by all in-flight transactions. Large extras (a `Bitmap`, a long list) cause `TransactionTooLargeException`, sometimes only on the return path when the activity is saved. Pass IDs, not objects, and load data in the target.

## Code examples

### Implicit intents that cannot crash

```kotlin
// Launching an implicit intent safely. Package visibility means resolveActivity()
// may return null even when a handler exists, so try to launch and handle failure.
fun Context.launchSafely(intent: Intent, onMissing: () -> Unit = {}) {
    try {
        startActivity(intent)
    } catch (e: ActivityNotFoundException) {
        onMissing()
    }
}

fun Context.shareText(text: String, title: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, text)
    }
    // A chooser never lets the user pick a permanent default, which suits sharing.
    launchSafely(Intent.createChooser(send, title))
}

fun Context.openMap(lat: Double, lng: Double, label: String) {
    val uri = Uri.parse("geo:$lat,$lng?q=${Uri.encode("$lat,$lng($label)")}")
    launchSafely(Intent(Intent.ACTION_VIEW, uri)) {
        // Fallback: open the web map in a browser (or a Custom Tab).
        launchSafely(Intent(Intent.ACTION_VIEW, Uri.parse("https://maps.google.com/?q=$lat,$lng")))
    }
}

fun Context.dial(number: String) {
    // ACTION_DIAL needs no permission; ACTION_CALL needs CALL_PHONE and places the call.
    launchSafely(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)))
}
```

### Manifest for deep links and verified App Links

```xml
<activity
    android:name=".MainActivity"
    android:exported="true"
    android:launchMode="singleTop">

    <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent-filter>

    <!-- Verified App Links: one filter per URL family, autoVerify on. -->
    <intent-filter android:autoVerify="true">
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />
        <data android:scheme="https" />
        <data android:host="shop.example.com" />
        <data android:pathPrefix="/product/" />
        <data android:pathPrefix="/orders/" />
    </intent-filter>

    <!-- Custom scheme kept separate so its host is not combined with https. -->
    <intent-filter>
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />
        <data android:scheme="myshop" android:host="open" />
    </intent-filter>
</activity>
```

`singleTop` means a link that arrives while `MainActivity` is on top is delivered to `onNewIntent` instead of stacking a second copy. The custom scheme exists for legacy campaigns only; nothing sensitive goes through it.

### `assetlinks.json` with dynamic rules

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.example.shop",
      "sha256_cert_fingerprints": [
        "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5"
      ]
    },
    "relation_extensions": {
      "delegate_permission/common.handle_all_urls": {
        "dynamic_app_link_components": [
          { "/": "/product/*/reviews", "exclude": true },
          { "/": "/product/*" },
          { "/": "/orders/*" },
          { "/": "*", "exclude": true }
        ]
      }
    }
  }
]
```

Rules are evaluated in order and the first match wins, so the specific exclusion comes before the broad allow. The final catch-all exclusion makes the intent explicit: anything not listed stays on the web.

### A typed link router

Parse once, at the edge, into a sealed type. Everything downstream works with validated values, not raw strings.

```kotlin
sealed interface AppLink {
    data class Product(val id: Long) : AppLink
    data class Order(val id: String) : AppLink
    data object Cart : AppLink
    data class Unknown(val uri: Uri) : AppLink
}

object AppLinkParser {
    private val trustedHosts = setOf("shop.example.com")
    private val orderId = Regex("^[A-Z0-9]{8,20}$")

    fun parse(uri: Uri?): AppLink? {
        uri ?: return null
        val fromWeb = uri.scheme == "https" && uri.host in trustedHosts
        val fromScheme = uri.scheme == "myshop" && uri.host == "open"
        if (!fromWeb && !fromScheme) return AppLink.Unknown(uri)

        val segments = uri.pathSegments
        return when {
            segments.size == 2 && segments[0] == "product" ->
                segments[1].toLongOrNull()?.takeIf { it > 0 }?.let(AppLink::Product)
                    ?: AppLink.Unknown(uri)
            segments.size == 2 && segments[0] == "orders" && orderId.matches(segments[1]) ->
                AppLink.Order(segments[1])
            segments == listOf("cart") -> AppLink.Cart
            else -> AppLink.Unknown(uri)
        }
    }
}
```

`Unknown` is deliberate: the UI can open an `https` URL of our own host in a Custom Tab so a link from a newer website version never dead-ends in the app. Set the browser's package on that intent (`CustomTabsClient.getPackageName`), otherwise a verified link to your own domain comes straight back to your app in a loop.

### Navigation Compose (Nav2) with type-safe deep links

```kotlin
@Serializable data object Home
@Serializable data class ProductRoute(val id: Long)

@Composable
fun ShopNavHost(navController: NavHostController = rememberNavController()) {
    NavHost(navController, startDestination = Home) {
        composable<Home> { HomeScreen(onOpen = { navController.navigate(ProductRoute(it)) }) }
        composable<ProductRoute>(
            deepLinks = listOf(
                // Matches https://shop.example.com/product/{id}; the route's
                // fields become path or query parameters.
                navDeepLink<ProductRoute>(basePath = "https://shop.example.com/product")
            )
        ) { entry ->
            val route = entry.toRoute<ProductRoute>()
            ProductScreen(route.id)
        }
    }
}
```

When the activity's intent matches, `NavHost` calls `handleDeepLink` for you. For a link opened in its own task (`FLAG_ACTIVITY_NEW_TASK`) it builds the start destination plus the target, so Back from the product goes to Home. For links delivered later through `onNewIntent`, call `navController.handleDeepLink(intent)` yourself.

### Navigation 3 deep links

```kotlin
@Serializable data object HomeKey : NavKey
@Serializable data class ProductKey(val id: Long) : NavKey

private val matchers: List<DeepLinkMatcher<*, *>> = listOf(
    UriDeepLinkMatcher(
        DeepLinkUri("shop.example.com/product/{id}"),
        serializer<ProductKey>()
    ).withBackStack { match -> listOf(HomeKey, match.key) }   // synthetic parent
)

fun backStackFor(intent: Intent): List<NavKey> {
    val request = DeepLinkRequest(intent = intent)
    val best = matchers.mapNotNull { it.match(request) }.maxOrNull()
    @Suppress("UNCHECKED_CAST")
    return when (best) {
        null -> listOf(HomeKey)
        is BackStackMatchResult<*, *> -> best.backStack as List<NavKey>
        else -> listOf(best.key as NavKey)
    }
}
```

With Navigation 3 you own the back stack (`rememberNavBackStack` or your own `SnapshotStateList`), so a deep link is just "replace or extend the list". That makes auth gating explicit: if the user is signed out, put the computed stack aside and show the login key first.

### One activity, links in `onCreate` and `onNewIntent`

```kotlin
class MainActivity : ComponentActivity() {

    private val linkViewModel: LinkViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Handle the launch link once. After rotation or process death restore,
        // savedInstanceState is non-null and navigation state is already restored.
        if (savedInstanceState == null) {
            linkViewModel.onLink(AppLinkParser.parse(intent?.data))
        }
        addOnNewIntentListener { newIntent ->
            setIntent(newIntent)   // so later getIntent() callers see the latest
            linkViewModel.onLink(AppLinkParser.parse(newIntent.data))
        }
        setContent { ShopApp(linkViewModel) }
    }
}

// Constructor injection needs a factory or @HiltViewModel (omitted here).
class LinkViewModel(private val session: SessionRepository) : ViewModel() {
    private val _pending = MutableStateFlow<AppLink?>(null)
    val pending: StateFlow<AppLink?> = _pending.asStateFlow()

    fun onLink(link: AppLink?) { if (link != null) _pending.value = link }

    /** Called by the UI after it navigated, so the link is not replayed. */
    fun consumed() { _pending.value = null }

    fun requiresLogin(link: AppLink): Boolean =
        link is AppLink.Order && !session.isSignedIn()
}
```

The pending link is state, not a one-shot event: if the user must sign in first, the link waits in the `ViewModel` and is consumed after login. Keep its URI in `SavedStateHandle` as well if it must survive process death while the user is signing in.

### `PendingIntent` done right

```kotlin
fun conversationPendingIntent(context: Context, conversationId: Long): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).apply {
        // A unique data URI makes each conversation a distinct PendingIntent identity.
        data = Uri.parse("myshop://open/chat/$conversationId")
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    return PendingIntent.getActivity(
        context,
        /* requestCode = */ 0,
        intent,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
}

// Opening a detail screen with a proper parent stack from a notification.
fun orderPendingIntent(context: Context, orderId: String): PendingIntent? =
    TaskStackBuilder.create(context)
        .addNextIntentWithParentStack(
            Intent(context, OrderDetailActivity::class.java).putExtra("order_id", orderId)
        )
        .getPendingIntent(
            orderId.hashCode(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
```

The second version is for apps that still have several activities. `addNextIntentWithParentStack` reads `android:parentActivityName` so Back goes to the parent, not to the launcher.

### Forwarding an intent without creating a redirection bug

```kotlin
// BAD: exported activity that forwards whatever it is given.
class ForwardingActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val next = IntentCompat.getParcelableExtra(intent, "next", Intent::class.java)
        if (next != null) startActivity(next)   // runs with OUR uid: reaches unexported components
        finish()
    }
}

// BETTER: only allow a known destination, reject everything else.
class SafeForwardingActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val next = IntentCompat.getParcelableExtra(intent, "next", Intent::class.java)
        val safe = next?.let {
            runCatching {
                IntentSanitizer.Builder()
                    .allowComponent(ComponentName(this, CheckoutActivity::class.java))
                    .allowExtra("cart_id", String::class.java)
                    .build()
                    .sanitizeByThrowing(it)   // throws on grant flags, unknown extras, other targets
            }.getOrNull()
        }
        if (safe != null) startActivity(safe)
        finish()
    }
}
```

The best fix is architectural: if a partner app needs to hand you "what to do next", it should give you a `PendingIntent` it created, which runs with **its** identity, not yours.

### Activity Result API: photo picker and a custom contract

```kotlin
class ProfileActivity : ComponentActivity() {

    // Registered as a property: before STARTED, and again after process death.
    private val pickPhoto = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri: Uri? ->
        if (uri != null) viewModel.onAvatarPicked(uri)
    }

    private val viewModel: ProfileViewModel by viewModels()

    fun onChangeAvatarClicked() {
        // The photo picker needs no storage permission.
        pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }
}

// A custom contract for an in-app screen that returns an address.
class PickAddressContract : ActivityResultContract<String?, Address?>() {
    override fun createIntent(context: Context, input: String?): Intent =
        Intent(context, AddressPickerActivity::class.java).putExtra("preselected_id", input)

    override fun parseResult(resultCode: Int, intent: Intent?): Address? =
        if (resultCode == Activity.RESULT_OK) {
            intent?.let { IntentCompat.getParcelableExtra(it, "address", Address::class.java) }
        } else null
}

@Composable
fun CheckoutAddressRow(onAddress: (Address) -> Unit) {
    val launcher = rememberLauncherForActivityResult(PickAddressContract()) { address ->
        address?.let(onAddress)
    }
    TextButton(onClick = { launcher.launch(null) }) { Text("Choose address") }
}
```

### Testing App Links from the command line

```bash
# Ask the device to verify again, then read the per-host state.
adb shell pm verify-app-links --re-verify com.example.shop
adb shell pm get-app-links com.example.shop
# Expected: shop.example.com: verified. "legacy_failure" or "1024" means the file was not accepted.

# Fire the link as the browser would.
adb shell am start -W -a android.intent.action.VIEW \
  -c android.intent.category.BROWSABLE \
  -d "https://shop.example.com/product/42"

# Reset verification state while iterating.
adb shell pm set-app-links --package com.example.shop 0 all
```

## Pitfalls and interview traps

> [!TRAP]
> **"`PendingIntent` extras distinguish notifications."** They do not. Identity is the operation, the request code and `Intent.filterEquals()`, which ignores extras. Two notifications with request code 0 and `FLAG_UPDATE_CURRENT` share one token, so both open the latest extras. Make the identity unique with a data URI or a request code per item.

> [!TRAP]
> **"`resolveActivity()` returning null means no app can handle it."** On Android 11+ it may only mean the handler is not visible to you. Launch and catch `ActivityNotFoundException`, or declare the intent in `<queries>` if you truly need to query (for example to show or hide a button).

> [!TRAP]
> **"`autoVerify` plus the manifest is enough for App Links."** Verification also needs `assetlinks.json` on every host, served over HTTPS without redirects, listing the fingerprint of every key that signs the APK on devices. With Play App Signing those are the keys that Play Console shows, not your upload key, which is the most common reason links work in debug and fail in production.

> [!TRAP]
> **"Intent filters protect my activity."** Filters only decide implicit resolution. An exported activity can be started by any app with an explicit intent naming it. Protection is `exported="false"`, a permission on the component, or validation of the caller and input.

> [!TRAP]
> **"Handle the deep link in `onCreate`."** Only when `savedInstanceState == null`. Otherwise rotation or a process death restore re-runs the link and pushes the same screen again. Links that arrive later come through `onNewIntent`, which a `singleTop` activity receives instead of `onCreate`.

> [!WARNING]
> A mutable `PendingIntent` with an empty component handed to another app lets that app retarget your identity at your private components and attach URI grant flags. Default to `FLAG_IMMUTABLE`; use `FLAG_MUTABLE` only for inline reply, bubbles and APIs that document it, and always with an explicit component.

> [!WARNING]
> Putting a `Bitmap` or a large list in extras works in testing and crashes in production with `TransactionTooLargeException` once the Binder buffer is busy or the saved state is large. Pass identifiers.

> [!TRAP]
> **"A custom scheme is fine for OAuth redirects."** Any app can declare the same scheme and receive the authorisation code. Use verified App Links or PKCE (which makes an intercepted code useless), and never pass tokens in a link.

> [!TRAP]
> **"Register the result launcher when the button is clicked."** `registerForActivityResult` must be called before the lifecycle reaches STARTED and on every creation, so the registry can deliver a result after process death. Registering in a click listener throws `IllegalStateException` after STARTED.

## Interview questions

### Q1. What is the difference between an explicit and an implicit intent?

An explicit intent names the target component, so the system skips filter matching and delivers it to that class. An implicit intent describes what should happen (an action, data, categories) and the package manager finds components whose intent filters match.

Use explicit intents for everything inside your own app and always for services: since Android 5.0 binding a service with an implicit intent throws, because the user cannot see which service would answer. Use implicit intents to ask other apps to act: view a URL, share, dial, pick a document.

The security side is what makes it a senior answer. An implicit intent can be answered by any app that declares a matching filter, so sensitive data must never travel in one. On Android 14+, implicit intents only reach exported components, so code that relied on an implicit intent to reach its own unexported activity breaks: fix it with `setPackage(packageName)` or an explicit component.

### Q2. Walk me through how the system resolves an implicit intent.

Your process parcels the intent and sends it over Binder to `system_server`. The package manager collects all components of the right kind (activities for `startActivity`; package visibility does not limit a launch, only your own queries), then runs three tests on each filter: action (the intent's action must be listed), category (every category in the intent must be in the filter, and `startActivity` adds `CATEGORY_DEFAULT`), and data (scheme, host, port, path and MIME against the `<data>` elements).

With no match you get `ActivityNotFoundException`. With one match, or a default the user chose, that component starts. With several, the user sees the resolver; `createChooser` forces a chooser without a "remember" option.

Two details catch people. All `<data>` elements in one filter are combined, so unrelated schemes and hosts should live in separate filters. And if the target app targets Android 13+, an intent from another app reaches an exported component that has filters only if it matches one of them, so an explicit intent carrying an action the activity never declared is blocked.

### Q3. Why must an activity filter include `CATEGORY_DEFAULT`?

Because `startActivity()` and `startActivityForResult()` treat every implicit intent as if it carried `CATEGORY_DEFAULT`, and the category test requires every category in the intent to be present in the filter. A filter without `DEFAULT` therefore never matches an implicit `startActivity` call. The launcher filter (`MAIN` plus `LAUNCHER`) is the exception because the launcher starts it explicitly. Deep link filters need both `DEFAULT` and `BROWSABLE`: `BROWSABLE` is what allows a browser to open the link.

### Q4. What is package visibility and how does it affect your code?

Since Android 11, an app targeting API 30+ gets a filtered list of installed packages. Query APIs (`queryIntentActivities`, `resolveActivity`, `getInstalledPackages`) silently omit packages you cannot see, and `getPackageInfo` throws `NameNotFoundException` as if they were not installed. You declare what you need in `<queries>`: by `<package>` name, by `<intent>` shape, or by `<provider>` authority.

Launching an activity is not affected: `startActivity` with an implicit intent still reaches an invisible handler. So the bug pattern is "check `resolveActivity()` before showing the Share or Navigate button", which hides features on Android 11+. Either declare the intent in `<queries>` or launch and catch `ActivityNotFoundException`.

`QUERY_ALL_PACKAGES` is a restricted permission on Google Play, allowed only for categories such as launchers, device management or security apps, with a declaration. A banking app that wants to detect "risky apps" cannot just request it.

### Q5. What is a PendingIntent and why is it dangerous to get wrong?

A `PendingIntent` is a token stored in `system_server` that describes an operation (start an activity, start a service, send a broadcast) plus the intent and the creator's uid. You give the token to another party, typically the notification manager, alarm manager or a widget host, and when they call `send()` the system performs the operation **as you**, with your permissions, including on your unexported components.

That delegation is the danger. If the token is mutable and the inner intent leaves fields empty, the holder can fill them in: retarget it at your private activity or provider, or add `FLAG_GRANT_READ_URI_PERMISSION` to read your files. So the rules are: immutable by default, explicit components always, mutable only for APIs that need to fill in data (inline reply, bubbles, some location and alarm callbacks).

On Android 12+ you must pass `FLAG_IMMUTABLE` or `FLAG_MUTABLE`, and on Android 14+ a mutable `PendingIntent` wrapping an implicit intent throws.

### Q6. Two notifications open the wrong conversation. What is going on?

Almost certainly `PendingIntent` identity. The system returns an existing token when the operation, the request code and `Intent.filterEquals()` match, and `filterEquals` ignores extras. If both notifications use request code 0 with intents that differ only by an `"id"` extra, they share one token. With `FLAG_UPDATE_CURRENT` the extras are replaced, so both notifications open the latest conversation; without it, both open the first.

```kotlin
// Distinct identity per conversation: a data URI is part of filterEquals.
val intent = Intent(context, MainActivity::class.java)
    .setData(Uri.parse("myshop://open/chat/$conversationId"))
PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
```

A unique request code per conversation also works, but a data URI doubles as the deep link, so the notification and a web link go through the same router.

> [!SENIOR]
> Mention the related alarm bug: to cancel an alarm you must rebuild an equal `PendingIntent` (same request code and `filterEquals`) and call `alarmManager.cancel(pi)`. Teams that put the alarm ID only in extras cannot cancel individual alarms.

### Q7. Explain the difference between a deep link, a web link and an Android App Link.

A **deep link** is any URI that takes the user to a specific screen. With a custom scheme (`myshop://product/42`) any app can declare the same scheme, the user may get a chooser, and if your app is not installed nothing happens.

A **web link** is an `http`/`https` URI handled by an intent filter. Without verification, Android 12+ opens it in the default browser unless the user enabled your app for that domain in "Open by default" settings.

An **Android App Link** is a web link whose filter has `android:autoVerify="true"` and whose domain hosts `/.well-known/assetlinks.json` listing your package and signing certificate. After verification, taps open your app directly with no dialog, and when the app is not installed the same URL simply opens the website. Only the app whose certificate the domain lists can claim the link, so App Links are also the secure choice for password reset and OAuth redirects.

| | Custom scheme | Web link | App Link |
| --- | --- | --- | --- |
| Claimable by other apps | Yes | Yes | No |
| Dialog | Possible | Browser by default (12+) | None |
| Works without the app | No | Yes, website | Yes, website |

### Q8. App Links work in debug but not in the production build. How do you debug it?

First check what the device thinks: `adb shell pm get-app-links <package>` shows each host and its state. Then check the usual causes in order:

1. **Fingerprint**: with Play App Signing, the APK on devices is signed by Google's app signing key. The `assetlinks.json` must contain every app signing SHA-256 that Play Console lists (hybrid signing has more than one), not the upload key's fingerprint. Debug builds use the debug key, which is why they may work against a staging file.
2. **Hosting**: HTTPS only, `Content-Type: application/json`, status 200 with **no redirects** (a `www` redirect or a CDN rule that redirects to a login page breaks it), and the file must exist on every host listed in `autoVerify` filters, including subdomains.
3. **Manifest**: filter has `VIEW`, `DEFAULT`, `BROWSABLE`, `http` or `https` scheme and `autoVerify="true"`; unrelated schemes in the same filter can make verification ambiguous.
4. **Re-verify**: `adb shell pm verify-app-links --re-verify <package>` after fixing the server.

Google's Digital Asset Links API and the App Links Assistant in Android Studio validate the file. In Play Console, the Deep links page reports verification problems per domain.

> [!SENIOR]
> In a team, put the `assetlinks.json` under the same change control as the app signing configuration and add a release checklist item or a CI check that fetches the file from production and compares fingerprints. A CDN change by another team is a common cause of a silent drop in deep-link attribution.

### Q9. What are Dynamic App Links?

An extension of `assetlinks.json`, supported on Android 15+ devices with Google services, that lets the server decide which URLs of a verified domain open the app. The statement gains `relation_extensions` with `dynamic_app_link_components`, an ordered list of rules on path, query parameters and fragment, each optionally `"exclude": true`. The first matching rule wins and no match means the URL is not handled.

The value is release independence: marketing can exclude `/help/*` from opening the app, or open only URLs with `?in_app=true`, without shipping a new APK. The constraint is that dynamic rules can only **narrow** what the manifest declares, so the manifest should claim the scheme and host broadly. Older devices ignore the extension and use the manifest filters only, so the app must still handle every URL its manifest claims (typically by opening unknown paths in a Custom Tab).

### Q10. How do you handle deep links in a single-activity Compose app?

I treat the link as input at the edge and navigation as state:

1. The activity has `launchMode="singleTop"` (or equivalent) so a link that arrives while it is running goes to `onNewIntent` instead of creating a second instance.
2. In `onCreate`, I read `intent.data` only when `savedInstanceState == null`. After a configuration change or process death restore the back stack is restored already, and re-handling the link would push a duplicate.
3. `addOnNewIntentListener` handles later links and calls `setIntent`.
4. A parser turns the `Uri` into a sealed `AppLink` after validating host, path shape and parameter formats. Unknown links go to a Custom Tab instead of a dead end.
5. A `ViewModel` holds the pending link as state; if the destination needs a signed-in user, it waits until login completes.
6. Navigation builds a synthetic back stack (Home, then the product) so Back stays in the app.

With Navigation Compose, `navDeepLink<Route>(basePath = ...)` on the destination plus `handleDeepLink` does steps 4 and 6 for matched URLs. With Navigation 3, the 1.2 deep link API (`DeepLinkRequest`, `UriDeepLinkMatcher`, `withBackStack`) produces a list of keys that I put in the back stack I own.

### Q11. What is intent redirection, and how do you prevent it?

Intent redirection is when an exported component takes an `Intent` from its input (usually a `Parcelable` extra) and launches it. The launch runs with **your** uid, so the attacker can reach your unexported activities and providers, or add `FLAG_GRANT_READ_URI_PERMISSION` with a `content://` URI of your private provider and read your files. It has been one of the most frequently reported Android vulnerability classes, and Google Play has sent remediation notices about it.

Prevention, from best to worst:

- Do not design APIs that forward nested intents. If another app needs to tell you what to do next, accept a `PendingIntent` it created, which runs with its identity.
- If you must forward, make the forwarding component unexported, or validate: resolve the nested intent's target and compare the package and class to an allow-list, and strip grant flags. `IntentSanitizer` (androidx.core) does this declaratively.
- Debug with `StrictMode.VmPolicy.Builder().detectUnsafeIntentLaunch()`, which flags launching an intent that was just unparcelled from another intent's extras.

Android 16 adds platform hardening against these launches for all apps; `removeLaunchSecurityProtection()` opts out one nested intent and should be a security review red flag.

### Q12. What changed for intents in Android 12, 13 and 14?

| Version | Change | What breaks |
| --- | --- | --- |
| 12 (API 31) | Components with intent filters must declare `android:exported` | Install fails without it |
| 12 | `PendingIntent` must specify `FLAG_IMMUTABLE` or `FLAG_MUTABLE` | `IllegalArgumentException` at creation |
| 12 | Unverified web links open in the browser, per-host verification | Users stop landing in the app |
| 13 (API 33) | External intents reach a target 33+ app's exported component only if they match one of its filters | Partner integrations that sent explicit intents with odd actions |
| 14 (API 34) | Implicit intents only reach exported components; mutable `PendingIntent` with an implicit intent throws | Internal implicit intents to your own unexported components |
| 14 | `PendingIntent` senders must opt in to lend background activity launch privilege | Partner flows that relied on the sender being in the foreground |

Then Android 15 tightened background activity launches from `PendingIntent` creators, and Android 16 added opt-in stricter matching (`android:intentMatchingFlags="enforceIntentFilter"`) and default intent redirection hardening.

### Q13. What does `android:exported` mean and what is the default?

It says whether components of other apps can start or bind this component. Since Android 12, any activity, service or receiver with an intent filter must declare it explicitly. Before that, the default was `true` when a filter was present, which is why many old apps exposed components by accident. Providers default to `exported="false"` when targeting API 17+.

Only the launcher activity, link handlers and components meant for other apps should be exported. For components shared with your own other apps, use a custom permission with `android:protectionLevel="signature"` so only apps signed with your key can call them.

### Q14. How do the Activity Result APIs work and why did they replace `onActivityResult`?

`registerForActivityResult(contract, callback)` registers a callback with the activity's `ActivityResultRegistry` and returns a launcher. The contract encapsulates building the intent and parsing the result, so the permission request, the photo picker and "take picture" are reusable typed objects instead of request-code switch statements.

The registry saves the keys of in-flight requests in saved state. If the system kills your process while the user is in the camera app, the activity is recreated, the registration in `onCreate` reconnects to the same key, and the result is delivered to the new callback. That only works if registration happens unconditionally before STARTED, which is why registering inside a click handler throws.

It replaced `onActivityResult` because request codes were untyped, results were delivered to whichever fragment or activity overrode the method (fragments had a hacky request code encoding), and logic was scattered. In Compose, `rememberLauncherForActivityResult` does the same and survives recomposition and configuration changes.

### Q15. A partner app needs to open a screen in your app and get a result. How do you design it securely?

I expose one exported activity with an intent filter on a custom action (`com.example.wallet.action.PAY`), protected by a signature-level permission if the partner is ours, or by explicit validation if it is third party. The activity:

- Validates every input (amount format, currency allow-list, merchant ID) and never trusts extras for identity.
- Identifies the caller with `getCallingPackage()` (non-null only when started for a result) and checks it against an allow-list including the signing certificate via `PackageManager.hasSigningCertificate` (API 28+). On Android 15+ `Activity.getInitialCaller()` returns a `ComponentCaller` with the caller's uid and package, but certificate checks remain the core.
- Requires user confirmation in the UI for any action with consequences. Nothing happens automatically on launch.
- Returns the result with `setResult(RESULT_OK, data)` containing only what the partner needs, never tokens.

The partner launches with `registerForActivityResult(StartActivityForResult())` or a contract we publish in an SDK. I would also tell the partner to add our package to `<queries>`: launching works without it, but checking that our app is installed and verifying its signing certificate on Android 11+ does not.

> [!SENIOR]
> For anything payment-like, the result must not be the source of truth. The partner's backend confirms the transaction server to server. An intent result can be forged by another app that answers the same action, or by a tampered build on a rooted device.

### Q16. How large can an Intent be?

There is no fixed per-intent number, but intents travel through Binder, and the transaction buffer is 1 MB per process, shared by all transactions in flight. Exceeding it throws `TransactionTooLargeException`. The same limit hits saved instance state when an activity stops, so a large extra can crash on the way back. Keep extras to identifiers and small values, and load data in the target from a repository or a content URI. For sharing files, pass a `content://` URI from a `FileProvider` with a read grant rather than bytes.

### Q17. How would you design deep linking for a large app with many feature modules?

The goals are a single entry point, feature ownership of routes, and testability.

- **Single entry**: one exported activity with the App Link filters. Everything goes through one `DeepLinkDispatcher`.
- **Feature-owned parsing**: each feature module contributes a `DeepLinkHandler` (`fun match(uri: Uri): NavTarget?`) through DI multibinding (`@IntoSet` in Hilt). The app module asks handlers in priority order. Features stay decoupled, and a new feature adds links without touching a central `when`.
- **Typed targets**: handlers return typed navigation keys, never raw strings. Back stack construction (synthetic parents) is part of the result.
- **Cross-cutting policy** in the dispatcher: auth gating with a pending link, feature flags (a disabled feature falls back to web), analytics attribution (campaign parameters stripped from the URI and logged), and a kill switch.
- **Server control**: `assetlinks.json` with dynamic rules to exclude paths per release.
- **Testing**: a table-driven unit test of URIs to expected targets for every handler, an instrumented test firing `am start -d` style intents, and a CI check of `assetlinks.json`.

```kotlin
interface DeepLinkHandler {
    val priority: Int get() = 0
    fun match(uri: Uri): List<NavKey>?   // the full back stack, or null
}

class DeepLinkDispatcher @Inject constructor(
    private val handlers: Set<@JvmSuppressWildcards DeepLinkHandler>
) {
    fun resolve(uri: Uri): List<NavKey>? =
        handlers.sortedByDescending { it.priority }.firstNotNullOfOrNull { it.match(uri) }
}
```

> [!SENIOR]
> Treat links as a public API with versioning. Old emails and QR codes live for years, so a route rename needs a redirect rule in the dispatcher, and removing a route should fall back to the website rather than to an error.

### Q18. What changed about launching activities from the background, and how does it affect PendingIntents?

Since Android 10, an app in the background cannot start activities except in listed cases: it has a visible window, it was just interacted with via a notification or widget, it holds certain privileges, or a visible app lends its privilege. The rules around `PendingIntent` have narrowed each year. Android 14 requires the **sender** to opt in with `ActivityOptions.setPendingIntentBackgroundActivityStartMode(...)` to lend its privilege. Android 15 makes `PendingIntent` **creators** block background launches by default and stops counting invisible windows (both when targeting 35). Android 16 introduced `MODE_BACKGROUND_ACTIVITY_START_ALLOW_IF_VISIBLE`, and Android 17 asks apps to move to it from the broad `MODE_BACKGROUND_ACTIVITY_START_ALLOWED` and requires the same sender opt-in for `IntentSender.sendIntent()`.

Design consequence: user-facing interruptions from the background go through notifications (full-screen intents only for calls and alarms). An SDK that "pops up" its own activity after a background event is a design that the platform keeps removing.

## Problem solving

### Problem 1: Parse and route marketing links

Marketing sends links like `https://shop.example.com/product/42?utm_source=mail&ref=abc` and `https://shop.example.com/c/shoes?sort=price`. Write a parser that returns a typed target with a back stack, rejects untrusted hosts, keeps attribution parameters separate from navigation, and falls back to the web for unknown paths.

#### Solution

```kotlin
data class LinkResult(
    val backStack: List<NavKey>,
    val attribution: Map<String, String>,
)

@Serializable data object HomeKey : NavKey
@Serializable data class ProductKey(val id: Long) : NavKey
@Serializable data class CategoryKey(val slug: String, val sort: String?) : NavKey
@Serializable data class WebKey(val url: String) : NavKey

class MarketingLinkParser(private val trustedHosts: Set<String> = setOf("shop.example.com")) {

    private val slugPattern = Regex("^[a-z0-9-]{1,40}$")
    private val allowedSorts = setOf("price", "new", "rating")

    fun parse(uri: Uri): LinkResult? {
        if (uri.scheme != "https" || uri.host !in trustedHosts) return null

        // Attribution is analytics, not navigation: split it off first.
        val attribution = uri.queryParameterNames
            .filter { it.startsWith("utm_") || it == "ref" }
            .associateWith { uri.getQueryParameter(it).orEmpty().take(100) }

        val segments = uri.pathSegments
        val target: List<NavKey> = when {
            segments.size == 2 && segments[0] == "product" -> {
                val id = segments[1].toLongOrNull()?.takeIf { it > 0 } ?: return web(uri, attribution)
                listOf(HomeKey, ProductKey(id))
            }
            segments.size == 2 && segments[0] == "c" && slugPattern.matches(segments[1]) -> {
                val sort = uri.getQueryParameter("sort")?.takeIf { it in allowedSorts }
                listOf(HomeKey, CategoryKey(segments[1], sort))
            }
            segments.isEmpty() -> listOf(HomeKey)
            else -> return web(uri, attribution)
        }
        return LinkResult(target, attribution)
    }

    private fun web(uri: Uri, attribution: Map<String, String>) =
        LinkResult(listOf(HomeKey, WebKey(uri.toString())), attribution)
}
```

Untrusted hosts return `null` so the caller ignores the link (it cannot come through a verified filter anyway, but the custom-scheme path or a forwarded intent could carry it). Every parameter is validated against a pattern or allow-list, so a crafted `sort` value never reaches a query. Unknown paths degrade to a `WebKey` shown in a Custom Tab. Parsing is O(path segments plus query parameters). The parser is pure and unit tested with a table of URIs; `Uri` needs Robolectric or an abstraction in JVM tests.

### Problem 2: Find the bugs

```kotlin
class InviteActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val token = intent.data?.getQueryParameter("token")
        api.acceptInvite(token!!)                       // 1
        val next = intent.getParcelableExtra<Intent>("next")
        if (next != null) startActivity(next)           // 2
        val pi = PendingIntent.getActivity(
            this, 0, Intent("com.example.OPEN_TEAM"), PendingIntent.FLAG_MUTABLE) // 3
        notifyTeamJoined(pi)
    }
}
```

The manifest declares the activity with `exported="true"` and a `myshop://invite` filter.

#### Solution

1. **State change on link open, no confirmation, and a crash.** Any app or web page can fire `myshop://invite?token=...` and make the user join a team silently (a CSRF-style attack). The `!!` crashes on a link without a token. The action also re-runs on every recreation because there is no `savedInstanceState` check. Fix: parse and validate, show a confirmation screen, and perform the action only on user input, through a `ViewModel` so it survives rotation.
2. **Intent redirection.** The exported activity launches an arbitrary `Intent` from extras with the app's identity. Remove it, or allow-list the target with `IntentSanitizer`.
3. **Mutable `PendingIntent` around an implicit intent.** Throws on Android 14+ for apps targeting 34, and on older versions lets the holder fill in the component. Use an explicit component and `FLAG_IMMUTABLE`.

Bonus points: the invite token travels in a custom scheme link that any app can intercept. Invites should use a verified App Link, and the token should be single-use and bound to the signed-in account on the server.

```kotlin
class InviteActivity : AppCompatActivity() {
    private val viewModel: InviteViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val token = intent.data?.getQueryParameter("token")
            ?.takeIf { it.matches(Regex("^[A-Za-z0-9_-]{16,64}$")) }
        // Only a read, and the ViewModel ignores a token it already loaded: safe on
        // rotation, and still runs after process death. Shows "Join team X?" or an error.
        viewModel.load(token)
        // UI calls viewModel.accept() only when the user taps Join.
    }
}
```

### Problem 3: Notification actions per message

A messaging app shows one notification per conversation with two actions: "Mark read" (a broadcast to your receiver) and "Reply" (inline reply). Write the `PendingIntent` factory so actions never cross conversations and the reply action works.

#### Solution

```kotlin
object ChatPendingIntents {

    private fun requestCode(conversationId: Long, action: Int): Int =
        // Stable and distinct per conversation and action; the data URI also keeps identities apart.
        (conversationId * 31 + action).toInt()

    fun open(context: Context, conversationId: Long): PendingIntent =
        PendingIntent.getActivity(
            context, requestCode(conversationId, 0),
            Intent(context, MainActivity::class.java)
                .setData(Uri.parse("myshop://open/chat/$conversationId")),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

    fun markRead(context: Context, conversationId: Long): PendingIntent =
        PendingIntent.getBroadcast(
            context, requestCode(conversationId, 1),
            Intent(context, ChatActionReceiver::class.java)      // explicit component
                .setAction(ChatActionReceiver.ACTION_MARK_READ)
                .setData(Uri.parse("myshop://open/chat/$conversationId")),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

    fun reply(context: Context, conversationId: Long): PendingIntent =
        PendingIntent.getBroadcast(
            context, requestCode(conversationId, 2),
            Intent(context, ChatActionReceiver::class.java)
                .setAction(ChatActionReceiver.ACTION_REPLY)
                .setData(Uri.parse("myshop://open/chat/$conversationId")),
            // MUTABLE is required: the system fills in RemoteInput results.
            // Safe because the component is explicit.
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
}
```

Each `PendingIntent` differs by data URI and request code, so tokens never merge across conversations. The receiver is unexported and addressed explicitly, so no other app can receive the action. Only the reply action is mutable, because `RemoteInput` writes the typed text into the intent, and the explicit component keeps that mutability harmless. In the receiver, read the reply with `RemoteInput.getResultsFromIntent(intent)` and hand the send to WorkManager, since `onReceive` must return quickly.

## Recap

- An intent is resolved by `system_server`, not your app: explicit intents name a component, implicit intents go through action, category and data tests, with `CATEGORY_DEFAULT` added by `startActivity`.
- Package visibility (Android 11+) filters queries, not launches: launch and catch `ActivityNotFoundException`, declare `<queries>` only when you must query.
- `PendingIntent` is a token that runs as your uid. Identity is operation, request code and `filterEquals` (not extras). Default to `FLAG_IMMUTABLE` with explicit components.
- Custom schemes can be claimed by any app; verified App Links need `autoVerify`, an `assetlinks.json` with every Play app signing fingerprint, HTTPS and no redirects. Unverified web links open in the browser on Android 12+.
- Dynamic App Links (Android 15+) let the server narrow which paths open the app; the manifest must stay broad.
- Handle links in `onCreate` only when `savedInstanceState == null`, and in `onNewIntent` for `singleTop`; parse into typed targets, validate, build a synthetic back stack, and gate on auth.
- Intent redirection is the top intent vulnerability: do not forward nested intents, use `PendingIntent` or `IntentSanitizer`, and keep components unexported.
- Activity Result APIs replace request codes with typed contracts and survive process death when registered before STARTED.
- Keep extras small: Binder's 1 MB buffer turns large intents into `TransactionTooLargeException`.
