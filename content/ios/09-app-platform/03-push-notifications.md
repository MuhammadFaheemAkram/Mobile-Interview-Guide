---
title: Push Notifications
summary: How APNs delivers a push from your server to the device, authentication, device tokens, payloads and headers, UNUserNotificationCenter, service and content extensions, Live Activity pushes, and how to design a reliable notification system.
level: advanced
tags: [apns, push-notifications, usernotifications, notification-service-extension, live-activities, system-design]
checked: 2026-12-23
---

## Overview

Push notifications look like a small feature: call an API, get a token, send a message. In interviews they are a favourite because they touch everything a senior iOS engineer should understand: a long-lived system service, authentication with Apple, token lifecycle, payload limits, background execution, app extensions, privacy, and a backend design question at the end ("How would you build notifications for a chat app with 10 million users?").

The pieces:

- **APNs** (Apple Push Notification service): Apple's servers, which hold a persistent connection to every device.
- **Your provider**: the server that authenticates to APNs and sends HTTP/2 requests addressed to device tokens.
- **The device**: a system daemon keeps the APNs connection, receives notifications, and either shows them, wakes your app, or runs your notification extensions.
- **The app**: asks for permission, registers for a token, handles taps and actions, and optionally modifies content in a Notification Service Extension.

## How it works under the hood

### The delivery path

```mermaid
sequenceDiagram
  participant App as "App"
  participant OS as "iOS apsd daemon"
  participant APNs as "APNs"
  participant Server as "Your provider server"
  App->>OS: "registerForRemoteNotifications"
  OS->>APNs: "request token for this app and device"
  APNs-->>OS: "device token"
  OS-->>App: "didRegisterForRemoteNotificationsWithDeviceToken"
  App->>Server: "upload token with user ID"
  Server->>APNs: "HTTP/2 POST /3/device/token with JWT, headers, JSON"
  APNs-->>Server: "200 with apns-id, or error reason"
  APNs->>OS: "deliver over persistent connection"
  OS->>OS: "service extension if mutable-content"
  OS-->>App: "display, or wake app for background push"
```

The device maintains **one** persistent, encrypted connection to APNs for all apps, managed by a system daemon. That is why push is battery-efficient: apps do not keep their own sockets open. When a notification arrives, the system decides what to do based on the push type, the payload and the user's settings.

### Authenticating to APNs: token versus certificate

| | Token-based (.p8 key) | Certificate-based (.p12) |
| --- | --- | --- |
| Credential | A team signing key that can cover all your apps; since 2025 a key can also be limited to one environment or to specific topics | One TLS client certificate per app (and per environment, unless universal) |
| Expiry | The key does not expire (it can be revoked) | Expires every year, a classic outage |
| How it is used | Provider signs a JWT with ES256: header `alg` and `kid` (key ID), claims `iss` (team ID) and `iat` | Mutual TLS on the connection |
| Refresh | Reuse a JWT for at least 20 minutes and refresh before 60 minutes | Renew the certificate yearly |
| Recommendation | Use this | Legacy |

A common production bug with tokens: generating a new JWT for every request. APNs rejects providers that refresh too often with `429 TooManyProviderTokenUpdates`, and rejects JWTs older than an hour with `403 ExpiredProviderToken`. Cache the JWT and rotate it on a timer.

### Endpoints, headers and responses

Requests go to `api.push.apple.com` (production) or `api.sandbox.push.apple.com` (development) on port 443 over HTTP/2, as `POST /3/device/<hex-token>`. HTTP/2 multiplexing lets one connection carry thousands of concurrent requests; reuse connections rather than opening one per push.

| Header | Meaning |
| --- | --- |
| `authorization: bearer <JWT>` | Token-based authentication |
| `apns-topic` | Usually the bundle ID; suffixed for some types, such as `.voip`, `.push-type.liveactivity`, `.push-type.widgets` |
| `apns-push-type` | `alert`, `background`, `voip`, `liveactivity`, `widgets`, `controls`, `location`, `complication`, `fileprovider`, `mdm`, `pushtotalk`; must match the payload |
| `apns-priority` | `10` send immediately, `5` send considering device power, `1` never wake the device; background pushes must use `5` |
| `apns-expiration` | Unix time until which APNs should keep trying; `0` means try once, do not store |
| `apns-collapse-id` | Notifications with the same ID replace each other on the device (up to 64 bytes) |
| `apns-id` | A UUID you set (or APNs generates) to trace the notification |

The response is `200` with the `apns-id` on success. Errors carry a JSON `reason`:

| Status | Common reasons | What the provider should do |
| --- | --- | --- |
| 400 | `BadDeviceToken`, `DeviceTokenNotForTopic`, `TopicDisallowed`, `PayloadEmpty` | Usually environment or topic mismatch; fix configuration, drop the token if it is truly invalid |
| 403 | `ExpiredProviderToken`, `InvalidProviderToken` | Regenerate the JWT; check key ID and team ID |
| 410 | `Unregistered` (with a timestamp) | The token is no longer valid for the topic; delete it if the timestamp is newer than the token's last update |
| 413 | `PayloadTooLarge` | Shrink the payload |
| 429 | `TooManyRequests`, `TooManyProviderTokenUpdates` | Back off; you are sending too much to one device or rotating JWTs too often |
| 500, 503 | `InternalServerError`, `ServiceUnavailable` | Retry with exponential backoff |

### Device tokens and their lifecycle

- The app calls `registerForRemoteNotifications()` on **every launch**. The system returns a cached token quickly, and returns a new one if it changed.
- A token identifies the combination of app and device for one environment. Development builds get sandbox tokens; TestFlight and App Store builds get production tokens. Sending a sandbox token to the production endpoint gives `BadDeviceToken`.
- Tokens change when the user restores a backup to a new device, reinstalls the OS, and in other cases Apple does not enumerate. They can also change after reinstalling the app. Never cache a token forever on the server without accepting updates, and never assume a fixed length: treat it as opaque bytes and hex-encode it.
- Registration for a token does **not** require notification permission. Permission controls whether alerts, sounds and badges are shown. A user who denied permission still has a token, and background pushes still reach the app.
- On logout, tell the server to detach the token from the user. Otherwise the next user on the device receives the previous user's notifications.

### Payload format and limits

The body is JSON, at most **4 KB** for regular notifications (5 KB for VoIP). Apple-defined keys live in the `aps` dictionary; your own keys sit next to it.

```json
{
  "aps": {
    "alert": {
      "title": "Order shipped",
      "subtitle": "Arrives Thursday",
      "body": "Your order #1042 is on its way."
    },
    "badge": 3,
    "sound": "default",
    "thread-id": "order-1042",
    "category": "ORDER_UPDATE",
    "mutable-content": 1,
    "interruption-level": "time-sensitive",
    "relevance-score": 0.8,
    "target-content-id": "order-1042"
  },
  "route": "app://orders/1042",
  "event_id": "8f0c6a52-6d0e-4bd8-9f6b-1c2b0e0d9a11"
}
```

- `thread-id` groups notifications in Notification Center; `category` attaches actions; `target-content-id` tells the system which window to bring forward on iPad.
- `interruption-level` (iOS 15+): `passive` (no sound or wake), `active` (default), `time-sensitive` (breaks through Focus if the user allows it; needs the Time Sensitive Notifications capability), `critical` (bypasses mute and Focus; needs an entitlement Apple grants on request, for health and safety use cases).
- Localised text can use `title-loc-key`, `loc-key` and `loc-args` so the device formats it in the user's language from your app's strings.

### Alert pushes and background pushes

An **alert push** (`apns-push-type: alert`, priority 10 or 5) shows UI. The app itself is not launched when it arrives; at most its service extension runs, in its own process. A **background push** (`apns-push-type: background`, priority 5, `content-available: 1`, no alert, sound or badge) wakes the app to fetch data. Background pushes are throttled, coalesced and not delivered to apps the user force-quit. You can combine `content-available` with an alert, but then the background part is still subject to the same throttling, so never rely on it.

### UNUserNotificationCenter

- **Authorisation**: `requestAuthorization(options:)` with `.alert`, `.sound`, `.badge`. Adding `.provisional` (iOS 12+) grants quiet delivery to Notification Center **without a prompt**; the user later chooses Keep or Turn Off from the notification itself. This is the best way to earn permission: show value first, ask later.
- **Settings**: `notificationSettings()` returns the current authorisation status and per-feature settings; read it on every foreground, because users change it in Settings.
- **Categories and actions**: `UNNotificationCategory` with `UNNotificationAction` and `UNTextInputNotificationAction`, registered with `setNotificationCategories`. Actions can require authentication, be destructive, or launch the app to the foreground.
- **Delegate**: `willPresent` decides how a notification is shown while the app is in the foreground (by default it is not shown). `didReceive` handles the user's response: a tap (`UNNotificationDefaultActionIdentifier`), a custom action, or a dismissal if the category has the `.customDismissAction` option. Set the delegate before `didFinishLaunching` returns.

### Notification Service Extension

A service extension is a separate process that can **modify an alert notification before it is shown**. The system runs it when the payload has `"mutable-content": 1` and an alert. You get roughly 30 seconds to call the content handler; if you run out, `serviceExtensionTimeWillExpire` gives you a last chance to deliver a best-effort version. Uses:

- **End-to-end encryption**: the server sends ciphertext, the extension decrypts it with a key from the shared Keychain and sets the real title and body. APNs and your push provider never see the content.
- **Rich media**: download an image or video and attach it with `UNNotificationAttachment`.
- **Communication notifications** (iOS 15+): donate an `INSendMessageIntent` and update the content from it to show the sender's avatar and bypass Focus for allowed contacts.
- **Delivery analytics**: record that the notification reached the device, which APNs does not tell you.

Limits: a small memory budget (tens of megabytes), no UI, it cannot suppress a notification unless Apple grants the filtering entitlement, and it does not run for background pushes.

### Notification Content Extension

A content extension provides a **custom view controller** for the expanded notification (long press). The `UNNotificationExtensionCategory` key in its Info.plist binds it to categories. Since iOS 12 the view can be interactive, and it can update actions dynamically. Use it for previews that need more than an image: a map for a delivery, a short video, a reply UI with context.

### Live Activities over push, briefly

ActivityKit gives each Live Activity its own push token (`activity.pushTokenUpdates`). Your server sends `apns-push-type: liveactivity` to the topic `<bundle-id>.push-type.liveactivity` with an `aps` payload containing `timestamp`, `event` (`update` or `end`) and `content-state`, optionally `stale-date`, `dismissal-date` and an `alert`. Since iOS 17.2, **push-to-start** lets the server start an activity using a push-to-start token (`Activity<Attributes>.pushToStartTokenUpdates`) with `event: start`, `attributes-type` and `attributes`. iOS 18 added broadcast push over channels for activities that many users follow, such as a live match. High-priority updates are budgeted by the system.

### Delivery guarantees

APNs is **best effort**. There is no delivery receipt to the provider. If the device is offline, APNs stores **only one** notification per app and device, normally the most recent, until `apns-expiration` (30 days at most). Order is not guaranteed. The user can disable notifications, Focus can silence them, and the app may be force-quit (which blocks background pushes). Therefore push is a **signal**, and the source of truth is always your API: the app fetches the actual state when it opens or when a push arrives.

## Code examples

### Requesting permission at the right moment

```swift
import UIKit
import UserNotifications

@MainActor
final class NotificationPermission {
    private let center = UNUserNotificationCenter.current()

    /// Call during onboarding: quiet delivery with no prompt.
    func enableProvisional() async {
        _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge, .provisional])
        UIApplication.shared.registerForRemoteNotifications()
    }

    /// Call after the user opts in to something that needs alerts,
    /// for example "Notify me when my order ships".
    func requestFullAuthorization() async -> Bool {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .ephemeral:
            return true
        case .denied:
            return false            // show an explanation with a link to Settings
        case .notDetermined, .provisional:
            let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            if granted { UIApplication.shared.registerForRemoteNotifications() }
            return granted
        @unknown default:
            return false
        }
    }
}
```

### Token handling in the app delegate

```swift
import UIKit
import UserNotifications

final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = PushRouter.shared
        PushRouter.shared.registerCategories()
        application.registerForRemoteNotifications()     // every launch
        return true
    }

    func application(_ application: UIApplication,
                     didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        // Opaque bytes of variable length: hex-encode, never parse.
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { await TokenUploader.shared.upload(token) }   // only if it changed
    }

    func application(_ application: UIApplication,
                     didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        // Simulator without remote push support, missing entitlement, no network.
        print("APNs registration failed: \(error)")
    }
}

actor TokenUploader {
    static let shared = TokenUploader()
    private var lastUploaded: String?

    func upload(_ token: String) async {
        guard token != lastUploaded else { return }
        // POST { token, environment, appVersion, locale } to your server here.
        lastUploaded = token
    }
}
```

### Routing foreground presentation and taps

```swift
import Foundation
import UserNotifications

// @preconcurrency: the delegate protocol is not isolated, and its parameters
// are not Sendable, but these methods run on the main actor.
@MainActor
final class PushRouter: NSObject, @preconcurrency UNUserNotificationCenterDelegate {
    static let shared = PushRouter()

    func registerCategories() {
        let reply = UNTextInputNotificationAction(
            identifier: "REPLY", title: "Reply", options: [],
            textInputButtonTitle: "Send", textInputPlaceholder: "Message")
        let markRead = UNNotificationAction(identifier: "MARK_READ", title: "Mark as Read")
        let message = UNNotificationCategory(
            identifier: "MESSAGE", actions: [reply, markRead],
            intentIdentifiers: [], options: [.customDismissAction])
        UNUserNotificationCenter.current().setNotificationCategories([message])
    }

    // Called when a notification arrives while the app is in the foreground.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let thread = notification.request.content.threadIdentifier
        let isVisible = ChatScreen.isShowing(thread: thread)
        return isVisible ? [] : [.banner, .list, .sound]   // do not banner the open chat
    }

    // Called when the user taps, acts on or dismisses a notification.
    // Main actor: UIKit can crash if this async method finishes off the main thread.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        // Copy plain values out of the notification, then route them.
        let action = response.actionIdentifier
        let route = response.notification.request.content.userInfo["route"] as? String
        let reply = (response as? UNTextInputNotificationResponse)?.userText

        switch action {
        case "REPLY":
            if let reply, let route { await ChatScreen.send(reply, toRoute: route) }
        case UNNotificationDefaultActionIdentifier:
            if let route, let url = URL(string: route) { DeepLinkRouter.shared.open(url) }
        default:
            break
        }
    }
}

@MainActor enum ChatScreen {
    static func isShowing(thread: String) -> Bool { false }
    static func send(_ text: String, toRoute route: String) async {}
}

@MainActor final class DeepLinkRouter {
    static let shared = DeepLinkRouter()
    func open(_ url: URL) { /* parse to a route, navigate when the UI is ready */ }
}
```

> [!TIP]
> Keep the async delegate methods on the main actor. A `nonisolated` async `didReceive` finishes on a background thread, and UIKit is known to crash then with "Call must be made on main thread". A `@preconcurrency` conformance settles the Swift 6 errors about non-`Sendable` notification objects. Copying what you need (strings, identifiers) out of the notification first keeps the routing testable with plain values.

### A Notification Service Extension that decrypts and attaches an image

```swift
import UserNotifications

final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    // @unchecked: the lock guards the mutable state below. The system can call
    // didReceive and serviceExtensionTimeWillExpire on different threads.
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttempt: UNMutableNotificationContent?
    private var work: Task<Void, Never>?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        content.body = "New message"                      // safe fallback text
        let ciphertext = content.userInfo["ciphertext"] as? String
        let imageURL = (content.userInfo["image"] as? String).flatMap(URL.init(string:))
        lock.withLock {
            self.contentHandler = contentHandler
            self.bestAttempt = content
        }

        let task = Task { [weak self] in
            var plain: String?
            if let ciphertext {
                plain = try? MessageCrypto.decrypt(ciphertext)   // key from the shared Keychain
            }
            var attachment: UNNotificationAttachment?
            if let imageURL {
                attachment = await Self.attachment(from: imageURL)
            }
            self?.finish(body: plain, attachment: attachment)
        }
        lock.withLock { work = task }
    }

    override func serviceExtensionTimeWillExpire() {
        lock.withLock { work }?.cancel()
        finish()                                           // deliver whatever we have
    }

    /// Calls the content handler exactly once, from whichever path gets here first.
    private func finish(body: String? = nil, attachment: UNNotificationAttachment? = nil) {
        let (handler, content) = lock.withLock {
            defer { contentHandler = nil }
            return (contentHandler, bestAttempt)
        }
        guard let handler, let content else { return }
        if let body { content.body = body }
        if let attachment { content.attachments = [attachment] }
        handler(content)
    }

    private static func attachment(from url: URL) async -> UNNotificationAttachment? {
        guard let (tempURL, _) = try? await URLSession.shared.download(from: url) else { return nil }
        let fileURL = tempURL.deletingPathExtension().appendingPathExtension(url.pathExtension)
        try? FileManager.default.moveItem(at: tempURL, to: fileURL)   // extension matters
        return try? UNNotificationAttachment(identifier: "image", url: fileURL)
    }
}

enum MessageCrypto {
    static func decrypt(_ base64: String) throws -> String { base64 }   // placeholder
}
```

`finish` can be reached from the task or from the expiry callback, possibly on different threads, so it takes the handler under a lock and clears it, which guarantees exactly one call. The task only captures `Sendable` values (strings and URLs) and hands its results back through `finish`, which keeps Swift 6 data race checking satisfied with a single documented `@unchecked Sendable`. The fallback body is set first, so even a timeout never shows ciphertext.

### Sending a push from the command line

```bash
# Headers and body for an alert push to the sandbox environment.
# JWT is an ES256 token signed with the .p8 key: header {"alg":"ES256","kid":"KEY_ID"},
# claims {"iss":"TEAM_ID","iat":<unix time>}. Reuse it for 20 to 60 minutes.
curl --http2 \
  --header "authorization: bearer $JWT" \
  --header "apns-topic: com.example.app" \
  --header "apns-push-type: alert" \
  --header "apns-priority: 10" \
  --header "apns-collapse-id: order-1042" \
  --data '{"aps":{"alert":{"title":"Order shipped","body":"Arrives Thursday"},"mutable-content":1},"route":"app://orders/1042"}' \
  "https://api.sandbox.push.apple.com/3/device/$DEVICE_TOKEN"

# Simulator: deliver a payload file to a booted simulator without APNs.
xcrun simctl push booted com.example.app payload.json
```

### A Live Activity update payload

```json
{
  "aps": {
    "timestamp": 1765900000,
    "event": "update",
    "content-state": {
      "status": "outForDelivery",
      "etaMinutes": 12
    },
    "stale-date": 1765903600,
    "alert": {
      "title": "Your courier is nearby",
      "body": "Arriving in about 12 minutes"
    }
  }
}
```

Sent with `apns-push-type: liveactivity` and `apns-topic: com.example.app.push-type.liveactivity` to the activity's own push token. `content-state` must decode into the activity's `ContentState` type exactly, or the update is dropped.

## Pitfalls and interview traps

> [!TRAP]
> "No permission means no token." Wrong. Registering for remote notifications works without user permission; permission only controls alerts, sounds and badges. Background pushes still arrive.

> [!TRAP]
> "APNs guarantees delivery." It does not. Offline devices get only the latest notification per app, nothing tells the provider it was delivered, and the user or Focus can silence it. Design for loss: the app must fetch the real state.

> [!WARNING]
> Mixing environments: a debug build registers with the sandbox, TestFlight and App Store builds with production. Storing tokens without their environment and sending them to the wrong endpoint produces `BadDeviceToken` and looks like random failures.

> [!TRAP]
> "I'll convert the token with `String(data:encoding:)` or `description`." The token is binary; hex-encode each byte. `description` formatting changed in iOS 13 and broke many apps that parsed it.

> [!WARNING]
> Setting the `UNUserNotificationCenter` delegate lazily (for example in a view controller) loses the tap that launched the app from a terminated state. Set it before `didFinishLaunching` returns.

> [!TRAP]
> "The service extension runs for every push." Only for alert pushes with `mutable-content: 1`. It never runs for background pushes, and the app itself is not launched when an alert push arrives.

> [!WARNING]
> Forgetting to detach the token on logout sends one user's notifications to the next user of a shared device. Treat the token-to-user mapping as security-relevant data.

## Interview questions

### Q1. Explain how a push notification gets from your server to the device.

The app registers with the system, which obtains a device token from APNs and hands it to the app; the app uploads it to the provider server with the user's identity. To send, the server makes an authenticated HTTP/2 POST to APNs at `/3/device/<token>` with headers such as `apns-topic`, `apns-push-type` and `apns-priority`, and a JSON payload under 4 KB. APNs validates the request, replies with a status and an `apns-id`, and forwards the notification over the persistent encrypted connection that each device keeps with APNs through a system daemon. On the device, the system checks the user's settings and Focus, runs a Notification Service Extension if `mutable-content` is set, and either shows the notification or, for background pushes, wakes the app. If the device is offline, APNs keeps only one notification for that app, normally the latest, until it expires.

### Q2. Token-based or certificate-based authentication: which and why?

Token-based. You create a `.p8` signing key for the team, and one key can work for all your apps and both environments; since 2025 you can also limit a key to one environment or to specific topics, which reduces the damage if it leaks. The provider signs a short JWT with ES256, containing the key ID in the header and the team ID and issue time in the claims, and sends it as a bearer token. The key does not expire, so there is no yearly certificate renewal outage, and rotation is under your control. The operational rule is to cache the JWT and refresh it between 20 and 60 minutes: refreshing per request triggers `TooManyProviderTokenUpdates`, and using it beyond an hour gives `ExpiredProviderToken`. Certificates are per app, expire yearly and use mutual TLS; they still work, but there is no reason to choose them for new systems.

### Q3. Describe the lifecycle of a device token.

The app calls `registerForRemoteNotifications()` on every launch and receives the token in `didRegisterForRemoteNotificationsWithDeviceToken`. Usually the same token comes back, but it can change after a restore to a new device, an OS reinstall, a reinstall of the app and in cases Apple does not document, so the app sends it to the server whenever it differs from the last uploaded value. The token is specific to the app, the device and the environment (sandbox or production). The server stores it with the user, the environment, the app version and a last-updated timestamp. It is removed when APNs answers `410 Unregistered` with a timestamp newer than the last update, when the user logs out, or after a long period without refresh. Tokens are opaque and variable length; hex-encode them and never parse them.

### Q4. What is the difference between an alert push and a background push?

An alert push displays something to the user: title, body, sound or badge. It uses `apns-push-type: alert`, can be priority 10, and is not throttled the way background pushes are. The app itself is not woken when it arrives; if it has a service extension and the payload asks for it, only that extension runs, in a separate process. A background push has `content-available: 1` and no alert, sound or badge, uses `apns-push-type: background` and must use priority 5. It wakes or launches the app in the background for about 30 seconds to fetch data. It is throttled and coalesced by the system, limited to a few per hour, and not delivered to an app the user force-quit. Use alert pushes for anything the user must see, and background pushes only as a best-effort prefetch hint.

### Q5. What are `apns-priority`, `apns-expiration` and `apns-collapse-id` for?

Priority tells APNs how urgently to deliver: 10 sends immediately and wakes the device, 5 lets APNs group notifications and consider the device's power state, and 1 puts power first and never wakes the device. Background pushes must be 5. Expiration is the time until which APNs should keep trying to deliver to an offline device; 0 means try once and do not store, which suits notifications that are useless when late, such as "your ride is here". The collapse ID makes notifications replace each other on the device: a score update or a delivery status with the same collapse ID shows only the latest, instead of filling Notification Center. Combined with APNs only storing the latest notification per app for offline devices, collapse IDs are the main tool for "state" notifications.

### Q6. How do you ask for notification permission well?

Do not prompt at first launch. Request provisional authorisation early, which delivers quietly to Notification Center without a prompt, so the user sees useful notifications and can choose to keep them. Ask for full authorisation in context, at the moment the user does something that clearly benefits from alerts, such as tracking an order or following a match, ideally after a custom pre-prompt screen that explains the value, because the system prompt can only be shown once. Read `notificationSettings()` on every foreground, adapt the UI if notifications are off, and offer a link to the app's Settings page. Track the opt-in rate as a product metric; it often moves more with timing than with copy.

### Q7. What can a Notification Service Extension do, and what are its limits?

It runs in its own process when an alert push has `mutable-content: 1`, and can change the content before it is displayed: decrypt end-to-end encrypted payloads, download and attach images or video, localise or personalise text, turn a message into a communication notification with the sender's avatar, and record delivery for analytics. It has about 30 seconds; `serviceExtensionTimeWillExpire` must deliver a best-effort version, so the payload should always carry safe fallback text. It has a small memory budget, no UI, it shares data with the app only through an App Group and shared Keychain, it does not run for background pushes, and it cannot drop a notification without the filtering entitlement that Apple grants case by case.

### Q8. How would you implement end-to-end encrypted notifications?

The sender's app encrypts the message for the recipient device's key, so the server only ever holds ciphertext. The server sends a push whose visible alert is generic ("New message") with `mutable-content: 1`, plus the ciphertext in a custom key. The Notification Service Extension reads the decryption key from a Keychain item shared with the app through a keychain access group (stored as "after first unlock", so it can be read while the device is locked), decrypts the content, and replaces the title and body. If decryption fails or time runs out, the generic text is shown, so nothing sensitive leaks. The payload limit of 4 KB constrains the ciphertext, so for long messages the push carries a message ID and the extension fetches the encrypted body over the network. This way neither APNs nor any push intermediary can read the content.

### Q9. How do you handle notifications while the app is in the foreground?

By default, iOS does not show alert notifications while the app is in the foreground. The `UNUserNotificationCenterDelegate` method `willPresent` decides: return `[.banner, .list, .sound, .badge]` to show it, or an empty set to suppress it. A typical rule is to suppress notifications for the screen the user is looking at, such as the open chat, and show others. The delegate must be set before launch finishes. In Swift 6, I keep the async delegate methods on the main actor, because a `nonisolated` async `didReceive` finishes off the main thread and can crash in UIKit. The notification objects are not `Sendable`, so the class uses a `@preconcurrency` conformance to the delegate protocol.

### Q10. What does "APNs is best effort" mean for your design?

It means a push may be delayed, collapsed, silenced by Focus or settings, or never delivered, and the provider gets no delivery receipt. For an offline device, APNs keeps only one notification per app, normally the most recent. So the notification is never the data itself: it is a signal plus a pointer. The app keeps an inbox or state that it fetches from the API on launch, on foreground and when a push arrives, using a cursor so nothing is missed. Notifications carry an event ID so the app can de-duplicate and mark them read across devices. For analytics, delivery is measured in the service extension, and opens are measured in the response handler.

### Q11. How do Live Activities receive push updates, and what is push-to-start?

Each Live Activity can request a push token through ActivityKit; the app sends it to the server, which then sends pushes with `apns-push-type: liveactivity` to the topic `<bundle-id>.push-type.liveactivity`. The payload's `aps` contains a `timestamp`, an `event` (`update` or `end`), and a `content-state` that decodes into the activity's `ContentState`, optionally a `stale-date`, a `dismissal-date` and an alert to light up the screen. Since iOS 17.2, push-to-start lets the server start a new activity with a push-to-start token that the app registered earlier, sending `event: start` with the attributes type and attributes, so an activity can begin even when the app is not running. iOS 18 adds broadcast push over channels for activities that many people follow. Updates are budgeted, so high-frequency updates need the frequent-updates key and still use priority carefully.

### Q12. How do you debug "notifications don't arrive"?

Work from the server to the device. Check the APNs response: `BadDeviceToken` almost always means an environment mismatch (sandbox token sent to production or the reverse), `DeviceTokenNotForTopic` means the wrong bundle ID in `apns-topic`, 403 means the JWT is wrong or stale. Use the ID from the APNs response (`apns-id`, or `apns-unique-id` in the development environment) in the Push Notifications Console to see delivery logs, and send a test push from the console to the token to isolate the provider. On the device, confirm the `aps-environment` entitlement, that the token the server has is the latest, that notifications are allowed in Settings and not filtered by Focus, and for background pushes that the app was not force-quit and that the push type and priority are correct. Console logs from the push daemon show whether the device received it. In the simulator, `simctl push` or drag-and-drop tests handling, and recent simulators on Apple silicon can receive real sandbox pushes.

### Q13. What is the role of a Notification Content Extension?

It provides a custom view controller for the expanded notification, shown when the user long-presses it. Its Info.plist binds it to one or more notification categories, can hide the default content and sets the initial size. Since iOS 12 the view can be interactive and can change the notification's actions while it is displayed. Use it when the notification benefits from a richer preview: a map showing a courier, a small chart, an image carousel, or a reply UI with conversation context. It runs in its own process with the usual extension memory limits and shares data with the app through an App Group.

### Q14. Design the notification system for a chat app with millions of users.

On the device: provisional then contextual permission, tokens registered every launch and uploaded with environment, app version and locale, detached on logout. Messages are end-to-end encrypted, so pushes carry a generic alert and either the ciphertext or a message ID; the service extension decrypts, creates a communication notification and records delivery. Notifications use `thread-id` per conversation and the message ID as the collapse ID, so an edited message or a retried send replaces the earlier notification; typing state and read receipts go over the socket, not push. On the server: a notification service consumes "message created" events from a queue, looks up the recipients' devices, applies preferences, mutes and rate limits, and sends to APNs over a pool of long-lived HTTP/2 connections with cached JWTs. It handles 410 by deleting tokens, retries 429 and 5xx with backoff, and is idempotent per event and device so retries do not notify twice. The app never trusts the push as data: on open it syncs from a cursor, so missed pushes cost freshness, not messages.

### Q15. As a lead, what notification metrics and safeguards would you put in place?

Metrics: permission opt-in rate by prompt placement, send volume per user per day, APNs error rates by reason, delivery rate measured from the service extension, open rate per category, and disable rate (users turning notifications off), which is the real cost of spam. Safeguards: a per-user daily cap and quiet hours on the server, a kill switch per campaign or category, staged rollout for new notification types, mandatory collapse IDs for state updates, and a review step for any notification using time-sensitive interruption level. I also make sure the token store has an owner and a cleanup job, because stale tokens silently inflate costs and error rates.

> [!SENIOR]
> The test of a good notification architecture is what happens when pushes are lost. If the answer is "the user misses data", the design is wrong. If the answer is "the user sees it a bit later when the app syncs", the design is right, and push is just a latency optimisation.

## Recap

- APNs keeps one persistent connection per device; your provider sends HTTP/2 requests with a JWT to `/3/device/<token>`.
- Use token-based `.p8` authentication; cache the JWT for 20 to 60 minutes.
- Tokens are per app, device and environment; register every launch, upload when changed, hex-encode, detach on logout, delete on `410`.
- Payloads are JSON under 4 KB with an `aps` dictionary; headers set push type, topic, priority, expiration and collapse ID.
- Alert pushes show UI; background pushes (`content-available`, priority 5) wake the app but are throttled and unreliable.
- Provisional authorisation first, full authorisation in context; categories and actions through `UNUserNotificationCenter`, delegate set before launch ends.
- Service extensions modify alert content (decryption, media, communication notifications, delivery analytics); content extensions provide custom expanded UI.
- Live Activities have their own push tokens; push-to-start since iOS 17.2, broadcast channels since iOS 18.
- APNs is best effort and stores only one notification per app offline, normally the latest. Push is a signal; the API is the source of truth.
