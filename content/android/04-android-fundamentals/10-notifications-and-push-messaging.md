---
title: Notifications & Push Messaging
summary: Notification channels and importance, styles, actions and PendingIntents, POST_NOTIFICATIONS, the trampoline restriction, Live Updates, and FCM end to end, from registration and message types to priority, Doze, killed apps, server design and testing.
level: advanced
tags: [android, kotlin, notifications, fcm, push, pendingintent, live-updates, doze, firebase]
checked: 2026-12-23
---

## Overview

Notifications are the one part of an Android app that runs in someone else's UI. You build a description of what to show (a `Notification`), the system decides whether and how to show it, and the user controls almost everything about it through channels and settings. Push messaging is how a server makes that happen when your app is not running.

Interviewers like this topic because it crosses layers: UI (styles, actions), platform rules (channels, permission, trampolines, PendingIntent mutability, Doze), backend design (registration storage, fan-out, priorities) and reliability ("users say notifications don't arrive"). A senior answer explains both halves and the contract between them.

This topic covers notifications and Firebase Cloud Messaging (FCM). Foreground service notifications are covered in Services & Foreground Services, WorkManager in Jetpack Libraries, deep link handling in Intents, Deep Links & App Links, and the permission request flow in Permissions & Privacy.

## How it works under the hood

### The posting pipeline

```mermaid
flowchart LR
  A["App: NotificationCompat.Builder"] --> B["Notification object, Parcelable"]
  B -->|"Binder: enqueueNotification"| C["NotificationManagerService in system_server"]
  C --> D["Checks: permission, channel, limits, snooze, DND"]
  D --> E["Ranking and grouping"]
  E --> F["SystemUI: shade, heads-up, status bar, lock screen"]
  E --> G["NotificationListenerServices: watches, cars, assistants"]
```

`NotificationManager.notify(tag, id, notification)` sends a Parcelable `Notification` over Binder to `NotificationManagerService` (NMS) in `system_server`. The pair `(tag, id)` identifies it: posting again with the same pair **updates** it, `cancel(tag, id)` removes it. NMS checks that the app may post (`POST_NOTIFICATIONS` on API 33+, notifications not blocked for the app or channel), applies limits (the AOSP implementation caps the number of active notifications per app and rate-limits frequent updates, dropping the excess), applies Do Not Disturb and ranking, then hands it to SystemUI and to notification listeners.

Your app never draws the notification. Content views are described as `RemoteViews` and rendered by SystemUI, which is why custom layouts are restricted and why every tap action is a `PendingIntent`.

### Channels and importance

Since Android 8 (API 26) every notification belongs to a **channel**. The app creates the channel with an initial importance, sound and vibration; after that the **user owns those settings**. Calling `createNotificationChannel` again with the same ID can only update the name, the description and (only if the user has not changed it) lower the importance. To change a channel's behaviour you must create a new channel ID, and the old one stays visible as deleted in Settings.

| Importance | Behaviour | Typical use |
| --- | --- | --- |
| `IMPORTANCE_HIGH` | Sound, heads-up (peeks on screen) | Chat messages, calls, ride arriving |
| `IMPORTANCE_DEFAULT` | Sound, no heads-up | Order updates, reminders |
| `IMPORTANCE_LOW` | No sound, shows in shade and status bar | Progress, sync status, non-urgent news |
| `IMPORTANCE_MIN` | No sound, collapsed, not in the status bar | Weather, background info |
| `IMPORTANCE_NONE` | Blocked | What the user does when they disable a channel |

Design channels around **what the user would want to control**: "Messages", "Order updates", "Promotions", not "FCM channel". A single channel for everything forces users to choose between all notifications and none, and promotions in the same channel as security alerts is how apps get blocked entirely. Channel groups organise channels for apps with several accounts or areas.

You can read user choices back (`NotificationManagerCompat.areNotificationsEnabled()`, `getNotificationChannel(id).importance`) and deep link to the channel's settings screen with `Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS`.

### The notification permission

On Android 13+ the runtime permission `POST_NOTIFICATIONS` is required. Apps targeting 33+ decide when to ask; apps targeting lower levels get a system prompt when they create their first channel. Denied means `notify()` is silently dropped, so check `areNotificationsEnabled()` before you promise the user anything. Foreground service notifications still appear in the Task Manager when the permission is denied, and media session notifications are exempt. The request flow belongs in Permissions & Privacy; the product rule is to ask in context ("Notify me when my order ships"), not on first launch.

### Styles

| Style | Use | Notes |
| --- | --- | --- |
| `BigTextStyle` | Long text, email preview | Expanded view shows full text |
| `BigPictureStyle` | Image content | Download and decode the bitmap before posting, size it to the notification |
| `InboxStyle` | List of short lines | Summary notifications |
| `MessagingStyle` | Conversations | Requires `Person`; with a long-lived sharing shortcut it qualifies as a conversation (Android 11+) and can bubble |
| `CallStyle` | Incoming and ongoing calls (API 31+) | Must belong to a foreground service or user-initiated job, or carry a full-screen intent, otherwise `notify()` throws |
| `MediaStyle` | Playback controls | Generated by Media3 from a `MediaSession`; do not hand-build it |
| `ProgressStyle` | Journeys and multi-step progress (API 36+) | Segments, points, tracker icon; basis for Live Updates |
| `DecoratedCustomViewStyle` | Custom `RemoteViews` inside system chrome | Limited views, height limits, must work in dark theme |

### PendingIntents, mutability and trampolines

Every tap, action button and dismissal is a `PendingIntent`: a token held by `system_server` that lets SystemUI perform an action **as your app** later. Since API 31 you must declare mutability: `FLAG_IMMUTABLE` for almost everything, `FLAG_MUTABLE` only when the system must fill in the intent (direct reply with `RemoteInput`, bubbles). A mutable PendingIntent with an implicit inner intent can be redirected by whoever receives it, which is a known vulnerability class.

`requestCode` and intent "filter equality" (action, data, type, class, categories, but **not extras**) determine whether two PendingIntents are the same token. Two notifications whose PendingIntents differ only in extras, with `FLAG_UPDATE_CURRENT`, overwrite each other's extras: the classic "every notification opens the last chat" bug. Use a unique `requestCode` or put the ID in the intent's data URI.

**Notification trampolines** (apps targeting API 31+): when the user taps a notification or an action, the app cannot start an activity from a `BroadcastReceiver` or `Service` that the tap started. The old pattern "tap goes to a receiver that logs analytics and then starts the activity" now fails to open the activity. The reason is UX: the system cannot animate a launch it does not know is coming. Fix: the content intent is `PendingIntent.getActivity` directly to the destination (with a synthetic back stack if needed), and the analytics are logged when the activity handles the intent. Action buttons that do not open UI (mark as read, archive) can still use a receiver.

### Grouping, conversations and full-screen intents

- **Groups**: `setGroup(key)` on children plus one summary with `setGroupSummary(true)`. On Android 7+ the system shows them bundled; if an app posts several ungrouped notifications, the system auto-groups them.
- **Conversations** (Android 11+): `MessagingStyle` plus a long-lived dynamic shortcut for the person or group (`setShortcutId`) puts the notification in the conversation section at the top of the shade, allows priority conversations and bubbles.
- **Full-screen intents** (`setFullScreenIntent`) launch an activity over the lock screen for incoming calls and alarms. On Android 14+, `USE_FULL_SCREEN_INTENT` is granted by default only to apps whose core function is calling or alarms; check `NotificationManager.canUseFullScreenIntent()` and fall back to a heads-up notification.

### Live Updates (progress-centric notifications)

Android 16 introduced `Notification.ProgressStyle` for user-initiated journeys (rides, deliveries, navigation): a progress bar made of coloured **segments**, **points** for milestones and a **tracker icon** that moves along it. Such a notification can be **promoted** to a Live Update: shown prominently at the top of the shade, on the lock screen and as a status bar chip.

Requirements for promotion:

| Requirement | Detail |
| --- | --- |
| Permission | `android.permission.POST_PROMOTED_NOTIFICATIONS` in the manifest (not a runtime permission) |
| Request | `EXTRA_REQUEST_PROMOTED_ONGOING` set to true, or `NotificationCompat.Builder.setRequestPromotedOngoing(true)` |
| Ongoing, with a title | `setOngoing(true)` and a content title |
| Style | Standard, `BigTextStyle`, `CallStyle`, `ProgressStyle`, or `MetricStyle` (Android 17) |
| Disqualifiers | Custom content views, group summaries, `setColorized(true)`, an `IMPORTANCE_MIN` channel |

`NotificationManager.canPostPromotedNotifications()` tells you whether the user allows it (users can turn Live Updates off per app), and `Notification.FLAG_PROMOTED_ONGOING` tells you whether a posted notification was actually promoted. The status chip shows `setShortCriticalText` or a countdown from `setWhen`, within a 96 dp maximum width. Live Updates are for things the user is actively waiting on; using them for marketing gets them turned off.

### FCM architecture

```mermaid
flowchart LR
  S["App server"] -->|"HTTP v1 send, OAuth2 service account"| F["FCM backend"]
  F --> T["Android transport: Google Play services"]
  T -->|"one shared persistent connection per device"| P["Play services on device"]
  P -->|"broadcast to the app, may start its process"| M["FirebaseMessagingService"]
  M --> N["Your code: show notification, enqueue work"]
  P -->|"notification messages when app is in background"| SH["System tray, displayed by the SDK or proxied by Play services"]
```

Key properties:

- **One connection for all apps.** Google Play services keeps a single persistent connection to Google's servers. Your app does not hold a socket, which is why push works under Doze without battery cost to you. Devices without Google Play services (some markets, some OEMs) need another push provider.
- **Registration.** Each app installation registers with FCM and receives an identifier the server uses as the address. Historically this was the **registration token** (`FirebaseMessaging.getToken()`, `onNewToken`). Firebase has since deprecated token APIs in favour of **Firebase Installation IDs (FIDs)**: with `firebase-messaging` 25.1.0+ and the manifest flag `firebase_messaging_installation_id_enabled`, the SDK calls `FirebaseMessagingService.onRegistered(installationId)`, `register()` and `unregister()` replace `getToken()` and `deleteToken()`, and the HTTP v1 API addresses messages with `fid` instead of `token`. Most production code still uses tokens; the server-side design is identical, only the field and the callbacks change.
- **Identifier lifecycle.** The identifier can change on reinstall, on clearing app data, on restore to a new device, and when the app or server unregisters it. FCM considers a registration stale after a month without the app connecting, and on Android expires registrations inactive for 270 days. Sending to a dead one returns `UNREGISTERED` (HTTP 404); the server must delete it.
- **Payload limit.** A message carries at most 4096 bytes of payload. Push is a signal, not a transport for content.

### Notification messages versus data messages

| Message | App in foreground | App in background | App process not running |
| --- | --- | --- | --- |
| `notification` only | `onMessageReceived` is called; nothing is shown unless you show it | Displayed in the tray by the SDK (or proxied by Play services), `onMessageReceived` not called | Displayed in the tray |
| `data` only | `onMessageReceived` | `onMessageReceived` (process started if needed) | `onMessageReceived` (process started) |
| Both | `onMessageReceived` with both parts | Tray notification shown; data delivered as extras of the launcher activity's intent when tapped | Same as background |

Senior teams usually send **data-only messages** for anything that needs client logic (localisation, grouping, deduplication against local state, choosing a channel, MessagingStyle history) and reserve notification messages for simple broadcasts. The trade-off: data messages depend on your code running, so they depend on the process being startable (not force-stopped) and on high priority being respected.

### Priority, Doze and delivery guarantees

- **Normal priority** is delivered immediately when the device is awake; in Doze it waits for a maintenance window or the device waking. Right for content sync and anything not time-critical.
- **High priority** can wake a device in Doze and grants a short exemption to start work. FCM expects high priority messages to result in a user-visible notification: if it sees a pattern over 7 days of high priority messages that do not, it **deprioritises** that app instance's messages to normal. A silent "sync now" ping at high priority every hour will eventually stop being high.
- **Processing time**: `onMessageReceived` gets several seconds (a bit more for high priority). Anything longer goes to WorkManager: an expedited request for high priority, a regular one for normal.
- **TTL and collapsing**: messages are stored while the device is offline, up to the TTL (default four weeks). Collapsible messages (`collapse_key`) replace each other, so an offline device gets only the latest "you have new mail". FCM keeps at most four different collapse keys per device at a time, so a key per conversation does not work. It stores up to 100 non-collapsible messages per device; when the limit is exceeded it drops them and the app receives `onDeletedMessages`, which should trigger a full sync.
- **Stopped and hibernated apps**: an app in the *stopped state* (force-stopped from Settings, or never launched) does not receive messages until the user opens it. Some OEM builds treat swiping from Recents as a force stop, which is behind many "push doesn't work on brand X" reports. Hibernated apps (unused for months, Android 12+) do not receive messages either.

```mermaid
sequenceDiagram
  participant App
  participant SDK as FcmSdk
  participant API as YourBackend
  participant FCM
  App->>SDK: first launch, auto-init
  SDK->>FCM: register installation
  FCM-->>SDK: registration identifier
  SDK->>App: onRegistered or onNewToken
  App->>API: upsert registration with user, locale, app version
  API->>FCM: send message to identifier
  FCM-->>API: message id, or UNREGISTERED 404
  API->>API: on 404 delete the registration
  FCM->>SDK: deliver when device is reachable
  SDK->>App: onMessageReceived
```

### Server design for push

A push backend is a small distributed system. The parts interviewers expect:

| Concern | Design |
| --- | --- |
| Registration store | Table keyed by installation identifier: user ID (nullable), platform, app version, locale, time zone, notification preferences, `last_seen_at`, `created_at` |
| Upsert | Client sends its identifier on every app start (cheap) and in `onRegistered`/`onNewToken`; server updates `last_seen_at` |
| Logout | Client calls the backend to detach the user, and unregisters or deletes the token so the device stops receiving that user's messages |
| Cleanup | Delete on `UNREGISTERED`; a daily job removes registrations not seen within your window (Firebase's example uses 30 days) |
| Fan-out | Per-user: send to all their active registrations. Broadcast: topics, or batched sends from a queue with rate limits |
| Idempotency | A message ID in the data payload; the client keeps recently shown IDs to drop duplicates after retries |
| Preferences | Server respects per-category opt-outs before sending; client channels are the final filter |
| Security | No secrets or personal data in payloads (they pass through Google); send an ID and let the app fetch content over its own authenticated API |
| Observability | Log send results per message; FCM delivery data and BigQuery export; client logs "received", "displayed", "opened" |

## Code examples

### Creating channels once, at the right time

```kotlin
object Channels {
    const val MESSAGES = "messages"
    const val ORDERS = "orders"
    const val PROMOTIONS = "promotions"

    fun createAll(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java)

        nm.createNotificationChannelGroup(
            NotificationChannelGroup("account", context.getString(R.string.group_account))
        )

        val channels = listOf(
            NotificationChannel(MESSAGES, context.getString(R.string.ch_messages),
                NotificationManager.IMPORTANCE_HIGH).apply {
                description = context.getString(R.string.ch_messages_desc)
                group = "account"
            },
            NotificationChannel(ORDERS, context.getString(R.string.ch_orders),
                NotificationManager.IMPORTANCE_DEFAULT).apply { group = "account" },
            NotificationChannel(PROMOTIONS, context.getString(R.string.ch_promotions),
                NotificationManager.IMPORTANCE_LOW),
        )
        // Idempotent: existing channels keep the user's settings; names update.
        nm.createNotificationChannels(channels)
    }
}
```

Call it from `Application.onCreate` (it is a cheap Binder call) or before the first notification. Re-running it on every start is how renamed channel labels get updated after a localisation change.

### A notification that deep links with a correct back stack

```kotlin
fun Context.showOrderShipped(orderId: String, title: String, body: String) {
    val nm = NotificationManagerCompat.from(this)
    if (!nm.areNotificationsEnabled()) return

    // Unique data URI per order: PendingIntents for different orders never collide.
    val deepLink = Intent(
        Intent.ACTION_VIEW,
        "https://shop.example.com/orders/$orderId".toUri(),
        this,
        MainActivity::class.java,
    )
    val contentIntent = TaskStackBuilder.create(this)
        .addNextIntentWithParentStack(deepLink) // adds parents declared with parentActivityName
        .getPendingIntent(
            orderId.hashCode(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )!!

    val notification = NotificationCompat.Builder(this, Channels.ORDERS)
        .setSmallIcon(R.drawable.ic_stat_box) // monochrome, alpha-only
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setContentIntent(contentIntent)  // an activity, not a receiver: no trampoline
        .setAutoCancel(true)
        .setCategory(NotificationCompat.CATEGORY_STATUS)
        .build()

    try {
        nm.notify("order", orderId.hashCode(), notification)
    } catch (e: SecurityException) {
        // Keeps lint's MissingPermission check happy. Without the permission
        // the system normally drops the notification silently.
    }
}
```

In a single-activity app there is no parent activity to add, so the back stack comes from navigation: `NavDeepLinkBuilder` or a deep link registered on the destination does the job: the activity receives the URI and the navigation library builds the back stack.

### FirebaseMessagingService: register, then hand off quickly

```kotlin
@AndroidEntryPoint
class PushService : FirebaseMessagingService() {

    @Inject lateinit var registrations: PushRegistrationRepository
    @Inject lateinit var notifier: Notifier
    @Inject @ApplicationScope lateinit var appScope: CoroutineScope

    // FID-based registration (firebase-messaging 25.1+ with the manifest flag).
    override fun onRegistered(installationId: String) {
        appScope.launch { registrations.upsert(PushAddress.Fid(installationId)) }
    }

    // Legacy token-based registration, still what most apps run today.
    override fun onNewToken(token: String) {
        appScope.launch { registrations.upsert(PushAddress.Token(token)) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        when (data["type"]) {
            "chat" -> {
                // Quick path: we have what we need to render. Show now.
                notifier.showChatMessage(
                    messageId = data["message_id"] ?: return, // malformed: ignore, don't crash
                    conversationId = data["conversation_id"] ?: return,
                    sender = data["sender_name"].orEmpty(),
                    preview = data["preview"].orEmpty(),
                )
            }
            "sync" -> {
                // Longer work: hand to WorkManager within the processing window.
                val request = OneTimeWorkRequestBuilder<SyncWorker>()
                    .apply {
                        if (message.priority == RemoteMessage.PRIORITY_HIGH) {
                            setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                        }
                    }
                    .build()
                // KEEP collapses a burst, but drops a push that lands while a sync is
                // running. If that change must not wait, use APPEND_OR_REPLACE.
                WorkManager.getInstance(this)
                    .enqueueUniqueWork("push-sync", ExistingWorkPolicy.KEEP, request)
            }
        }
    }

    override fun onDeletedMessages() {
        // FCM dropped pending messages for this device: do a full sync.
        WorkManager.getInstance(this).enqueueUniqueWork(
            "full-sync", ExistingWorkPolicy.KEEP, OneTimeWorkRequestBuilder<SyncWorker>().build()
        )
    }
}
```

```xml
<service
    android:name=".push.PushService"
    android:exported="false">
    <intent-filter>
        <action android:name="com.google.firebase.MESSAGING_EVENT" />
    </intent-filter>
</service>

<!-- Enables FID-based registration. -->
<meta-data
    android:name="firebase_messaging_installation_id_enabled"
    android:value="true" />
<meta-data
    android:name="com.google.firebase.messaging.default_notification_channel_id"
    android:value="@string/default_notification_channel_id" />
```

`appScope.launch` in `onRegistered` is acceptable for a quick upsert, but a robust implementation enqueues a unique WorkManager job with a network constraint, so a registration that arrives while offline is not lost.

### A chat notification with MessagingStyle, grouping and direct reply

```kotlin
class Notifier @Inject constructor(
    @ApplicationContext private val context: Context,
    private val history: RecentMessagesStore, // last few messages per conversation
) {
    fun showChatMessage(messageId: String, conversationId: String, sender: String, preview: String) {
        if (history.alreadyShown(messageId)) return // dedupe retries
        history.add(conversationId, messageId, sender, preview)

        val me = Person.Builder().setName(context.getString(R.string.you)).build()
        val style = NotificationCompat.MessagingStyle(me)
        history.recent(conversationId).forEach { m ->
            style.addMessage(m.text, m.timestamp, Person.Builder().setName(m.sender).build())
        }

        val replyAction = NotificationCompat.Action.Builder(
            R.drawable.ic_reply,
            context.getString(R.string.reply),
            replyPendingIntent(conversationId),
        )
            .addRemoteInput(
                RemoteInput.Builder(KEY_REPLY).setLabel(context.getString(R.string.reply)).build()
            )
            .setAllowGeneratedReplies(true)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .build()

        val notification = NotificationCompat.Builder(context, Channels.MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_chat)
            .setStyle(style)
            .setShortcutId(conversationId) // long-lived shortcut: conversation section
            .setGroup(GROUP_CHATS)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(openConversation(conversationId))
            .addAction(replyAction)
            .setAutoCancel(true)
            .build()

        val summary = NotificationCompat.Builder(context, Channels.MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_chat)
            .setGroup(GROUP_CHATS)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .build()

        NotificationManagerCompat.from(context).apply {
            notify(TAG_CHAT, conversationId.hashCode(), notification)
            notify(TAG_CHAT, SUMMARY_ID, summary)
        }
    }

    private fun replyPendingIntent(conversationId: String): PendingIntent {
        val intent = Intent(context, ReplyReceiver::class.java)
            .setAction(ACTION_REPLY)
            .setData("app://chat/$conversationId".toUri())
        // MUTABLE: the system must insert the RemoteInput results into the intent.
        // The inner intent is explicit, so it cannot be redirected.
        return PendingIntent.getBroadcast(
            context, conversationId.hashCode(), intent,
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun openConversation(conversationId: String): PendingIntent =
        PendingIntent.getActivity(
            context, conversationId.hashCode(),
            Intent(Intent.ACTION_VIEW, "app://chat/$conversationId".toUri(),
                context, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    companion object {
        const val KEY_REPLY = "reply_text"
        const val ACTION_REPLY = "com.example.app.REPLY"
        const val GROUP_CHATS = "chats"
        const val TAG_CHAT = "chat"
        const val SUMMARY_ID = 0
    }
}
```

```kotlin
@AndroidEntryPoint
class ReplyReceiver : BroadcastReceiver() {
    @Inject lateinit var sender: MessageSender
    @Inject @ApplicationScope lateinit var appScope: CoroutineScope

    override fun onReceive(context: Context, intent: Intent) {
        val text = RemoteInput.getResultsFromIntent(intent)
            ?.getCharSequence(Notifier.KEY_REPLY)?.toString() ?: return
        val conversationId = intent.data?.lastPathSegment ?: return

        val pending = goAsync() // keeps the broadcast alive while we write to disk
        appScope.launch {
            try {
                // Durable: saved to an outbox and sent by WorkManager.
                sender.enqueue(conversationId, text)
                // Here, re-post the conversation notification with the reply appended,
                // otherwise the reply UI keeps showing a spinner.
            } finally {
                pending.finish()
            }
        }
    }
}
```

A receiver is fine here because it does not start an activity. The reply must update the notification (append the user's message to the `MessagingStyle`), or SystemUI keeps the input in a "sending" state.

### A Live Update for a delivery journey (API 36+)

```xml
<uses-permission android:name="android.permission.POST_PROMOTED_NOTIFICATIONS" />
```

```kotlin
@RequiresApi(36)
fun Context.showDeliveryProgress(orderId: String, progress: Int, minutesAway: Int) {
    val nm = getSystemService(NotificationManager::class.java)

    // Journey of 1000 units: preparing, handover, on the way. progress is 0..1000.
    val style = Notification.ProgressStyle()
        .setStyledByProgress(true)
        .setProgressSegments(
            listOf(
                Notification.ProgressStyle.Segment(200).setColor(Color.GRAY),
                Notification.ProgressStyle.Segment(100).setColor(Color.YELLOW),
                Notification.ProgressStyle.Segment(700).setColor(Color.GREEN),
            )
        )
        .setProgressPoints(
            listOf(
                Notification.ProgressStyle.Point(200), // order ready
                Notification.ProgressStyle.Point(300), // picked up
            )
        )
        .setProgressTrackerIcon(Icon.createWithResource(this, R.drawable.ic_scooter))
        .setProgress(progress)

    val notification = Notification.Builder(this, Channels.ORDERS)
        .setSmallIcon(R.drawable.ic_stat_box)
        .setContentTitle(getString(R.string.arriving_in, minutesAway))
        .setContentText(getString(R.string.order_number, orderId))
        .setOngoing(true)
        .setStyle(style)
        .setContentIntent(orderPendingIntent(orderId))
        .addExtras(Bundle().apply {
            putBoolean(Notification.EXTRA_REQUEST_PROMOTED_ONGOING, true)
        })
        .build()

    nm.notify("delivery", orderId.hashCode(), notification)

    if (!nm.canPostPromotedNotifications()) {
        // Still shown as a normal ongoing notification. Optionally explain once
        // and offer Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS.
    }
}
```

Update the same `(tag, id)` as the journey progresses, at a sensible rate (on stage changes and every minute or so, not every GPS fix, because updates are rate-limited). Cancel it when the order is delivered. The data driving it usually comes from push messages and a short-lived foreground service or WorkManager job, depending on how live it must be. Older API levels get a regular `NotificationCompat` progress notification.

### Sending a message from the server (HTTP v1)

```json
{
  "message": {
    "token": "REGISTRATION_TOKEN_OR_USE_fid_FIELD",
    "data": {
      "type": "chat",
      "message_id": "m_8f2c",
      "conversation_id": "c_42",
      "sender_name": "Sam",
      "preview": "Are we still on for 7?"
    },
    "android": {
      "priority": "high",
      "ttl": "86400s"
    }
  }
}
```

```bash
# Manual test against the HTTP v1 API with a short-lived OAuth token.
ACCESS_TOKEN=$(gcloud auth print-access-token)
curl -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d @message.json \
  "https://fcm.googleapis.com/v1/projects/PROJECT_ID/messages:send"
```

With FID-based registration, replace `"token"` with `"fid"`. There is no `collapse_key` here on purpose: collapsing would drop earlier chat messages for an offline device. The send endpoint takes one message per request; servers fan out from a queue with concurrency limits and handle `UNREGISTERED` (delete), `QUOTA_EXCEEDED` and `UNAVAILABLE` (retry with exponential backoff).

### Unit testing the mapping from payload to notification

```kotlin
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NotifierTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val nm = context.getSystemService(NotificationManager::class.java)

    @Before fun setUp() {
        shadowOf(context as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        Channels.createAll(context)
    }

    @Test fun chatMessageIsGroupedAndDeduplicated() {
        val notifier = Notifier(context, InMemoryRecentMessages())

        notifier.showChatMessage("m1", "c1", "Sam", "Hi")
        notifier.showChatMessage("m1", "c1", "Sam", "Hi") // retry of the same message

        val posted = shadowOf(nm).allNotifications
        val chat = posted.single { !it.isGroupSummary() }
        assertThat(chat.channelId).isEqualTo(Channels.MESSAGES)
        assertThat(chat.group).isEqualTo(Notifier.GROUP_CHATS)
        assertThat(posted.count { it.isGroupSummary() }).isEqualTo(1)
    }

    private fun Notification.isGroupSummary() =
        flags and Notification.FLAG_GROUP_SUMMARY != 0
}
```

Keep `FirebaseMessagingService` thin (parse, dispatch) so the logic lives in classes like `Notifier` that you can test without FCM.

## Pitfalls and interview traps

> [!TRAP]
> **"I'll change the channel's importance in the next release."** After creation, importance, sound and vibration belong to the user. `createNotificationChannel` with the same ID cannot raise importance. You need a new channel ID, and you should migrate deliberately (delete the old one, which stays visible as deleted).

> [!TRAP]
> **"`onMessageReceived` is always called."** For notification messages while the app is in the background, the SDK (or Play services) displays the notification and your code does not run; the data part arrives only as extras when the user taps. Send data messages when you need client logic.

> [!TRAP]
> **"High priority guarantees immediate delivery."** High priority messages that do not lead to a visible notification are deprioritised after a pattern over 7 days. Force-stopped and hibernated apps receive nothing. Some OEM battery managers kill or stop apps aggressively. Design for "usually fast, sometimes late, occasionally never" and sync on app open.

> [!WARNING]
> Tapping a notification that goes to a `BroadcastReceiver` which then starts an activity fails on apps targeting API 31+ (notification trampoline restriction): the activity does not open. Point the content intent directly at the activity.

> [!TRAP]
> **"Different extras make different PendingIntents."** Extras are not part of intent equality. Two notifications with the same request code and an intent differing only in extras share one PendingIntent, and with `FLAG_UPDATE_CURRENT` the last extras win, so every notification opens the same item. Use a unique request code or a unique data URI.

> [!WARNING]
> `FLAG_MUTABLE` with an implicit inner intent lets the app that receives the PendingIntent rewrite where it goes, running as your app. Use `FLAG_IMMUTABLE` by default, and when mutability is required (RemoteInput, bubbles) make the inner intent explicit.

> [!TRAP]
> **"Put the message content in the push payload, it's encrypted."** It is encrypted in transit, but it passes through Google's infrastructure and is limited to 4096 bytes. For sensitive content send an identifier and fetch the content over your own authenticated API, or encrypt end to end with keys the server never sees.

> [!TRAP]
> **"Store the token once at first launch."** Identifiers change on reinstall, data clear, restore and unregistration, and go stale. Upsert on every app start and on the registration callback, and delete on `UNREGISTERED`. Otherwise the server sends into the void and the user gets nothing.

> [!WARNING]
> Doing network or database work directly in `onMessageReceived` beyond a few seconds risks the process being killed mid-work. Show what you can immediately and enqueue the rest with WorkManager (expedited for high priority).

> [!TRAP]
> **"The user logged out, so they won't get notifications."** Only if the server detaches the user from the registration and the client unregisters. Otherwise the next user on the device receives the previous user's messages, which is a privacy incident.

## Interview questions

### Q1. What is a notification channel, and who controls it?

A channel is a category of notifications that the user can configure independently: importance, sound, vibration, lock screen visibility, badge. Every notification on Android 8+ must belong to one. The app creates channels with initial settings, but once created the user controls those settings, and the app can only rename the channel, change its description or lower its importance.

So channel design is product design. I create channels per kind of content the user might want to treat differently (messages, order updates, promotions, security alerts), give them clear names and descriptions, and never put marketing in the same channel as transactional alerts. If I need different behaviour for an existing channel, I create a new channel ID and migrate.

### Q2. Explain the importance levels and when you use each.

`IMPORTANCE_HIGH` makes sound and shows a heads-up: for things the user must see now, such as messages, calls, a driver arriving. `IMPORTANCE_DEFAULT` makes sound without heads-up: order updates, reminders. `IMPORTANCE_LOW` is silent but visible in the shade and status bar: progress, sync status, news. `IMPORTANCE_MIN` is silent and collapsed, not in the status bar: low-value background information. `IMPORTANCE_NONE` is a blocked channel.

The common mistake is making everything high to get attention. Users respond by disabling the channel or the whole app, and you lose the channel for the important messages too.

### Q3. Walk me through what happens when you call `notify()`.

`NotificationManagerCompat.notify(tag, id, notification)` sends the Parcelable `Notification` through Binder to `NotificationManagerService` in `system_server`. NMS checks that the app can post (notification permission on 13+, app and channel not blocked), applies per-app limits and update rate limiting, snoozing and Do Not Disturb, computes ranking and grouping, then notifies SystemUI and any notification listener services (wearables, Android Auto, assistants).

SystemUI renders it from the `Notification`'s fields and `RemoteViews`; the app never draws it. The `(tag, id)` pair identifies it for updates and cancellation. Taps and actions are `PendingIntent`s that SystemUI fires on the app's behalf.

### Q4. What is a PendingIntent and why do mutability flags matter?

A `PendingIntent` is a token, held by `system_server`, that lets another app or the system perform an operation (start an activity, send a broadcast, start a service) later, **with your app's identity and permissions**. Notifications, widgets and alarms all use them.

Since API 31 you must choose `FLAG_IMMUTABLE` or `FLAG_MUTABLE`. Immutable means the holder cannot change the intent; that is correct for nearly every notification. Mutable is needed when the system fills in data at send time: direct reply (`RemoteInput` results), bubbles, some location and geofence APIs. A mutable PendingIntent with an implicit inner intent can be redirected by a malicious holder to a component of the attacker's choice, running as you, so when it must be mutable, make the inner intent explicit.

Also remember identity: two PendingIntents are the same token if request code and intent filter fields (action, data, type, component, categories) match. Extras do not count.

### Q5. What is the notification trampoline restriction?

For apps targeting Android 12+, when the user taps a notification or one of its actions, the app cannot start an activity from a service or broadcast receiver that the tap launched. Previously many apps routed the tap through a receiver to log analytics or decide the destination, then started the activity. Now that activity start is blocked.

The reason is responsiveness and UX: the system can only animate and prioritise an activity launch it knows about. The fix is to make the content intent `PendingIntent.getActivity` to the final destination, with a back stack from `TaskStackBuilder` or the navigation library, and to do analytics and routing in that activity. Actions that do not open UI (mark as read, snooze) can still use receivers.

### Q6. How do FCM notification messages and data messages differ?

A **notification message** has a `notification` block (title, body, channel). When the app is in the background, FCM's SDK or Google Play services displays it in the tray without running your code; `onMessageReceived` is called only when the app is in the foreground. If it also carries data, that data reaches the app only as extras of the launcher activity's intent when the user taps.

A **data message** has only a `data` block and always goes to `onMessageReceived`, starting the process if needed. Your code decides what to show.

I prefer data messages for anything needing logic: localisation on device, `MessagingStyle` with history, grouping, deduplication against what the user has already read, choosing channels, suppressing when the conversation is open. The cost is that delivery depends on your process running, so you must respect the processing time limit and the high priority rules.

### Q7. How does FCM deliver messages when the device is in Doze or the app is killed?

The device keeps one persistent connection to FCM through Google Play services, shared by all apps. **Normal priority** messages are delivered when the device is awake and, in Doze, deferred to maintenance windows. **High priority** messages can wake the device and give the app a short exemption to run and start work, as long as the app follows FCM's expectation that they lead to a user-visible notification.

"Killed" needs precision. If the process was killed by the system or swiped away on stock Android, Play services starts the process to deliver the message. If the app is in the **stopped state** (force-stopped in Settings, or never opened after install), it receives nothing until the user launches it. Some OEM builds put apps into a stopped state on swipe, and hibernated apps (unused for months) also receive nothing.

> [!SENIOR]
> When asked "how do you guarantee delivery", the honest answer is that push is best effort, so the system design must not depend on it. The source of truth is the server; push is a hint to sync sooner. The app syncs on open and periodically through WorkManager, and the server can fall back to email or SMS for critical events after a delivery timeout. I would also track the funnel (sent, delivered, displayed, opened) per OEM and Android version, because "push doesn't work on brand X" is usually a measurable OEM battery policy, not a bug in your code.

### Q8. What happens if you send high priority messages that do not display a notification?

FCM watches the pattern per app instance over 7 days. If high priority messages consistently do not result in user-visible notifications, FCM deprioritises them to normal priority (or routes them through Play services), so they no longer wake the device from Doze.

So "silent high priority sync pings" stop working over time. Use normal priority for background sync triggers, and high priority only when the message will produce a notification the user sees, such as a chat message or a ride arriving.

### Q9. How do you design the server side of push registration?

A registration table keyed by the installation identifier (FID or token), with user ID, platform, app version, locale, time zone, notification preferences and `last_seen_at`. The client upserts on every app start and in the registration callback, so `last_seen_at` stays fresh and changed identifiers are picked up. On login, attach the user; on logout, detach and have the client unregister.

When sending, look up all active registrations for the user, send per registration, and delete any that return `UNREGISTERED` (404). A daily job prunes registrations not seen within the staleness window; Firebase treats a month without connection as stale and Android registrations expire after 270 days of inactivity. For broadcasts use topics or a queued, rate-limited fan-out. Every message carries an ID so retries can be deduplicated on the client.

| Event | Client | Server |
| --- | --- | --- |
| Install, first launch | Registration callback, upsert | Create row |
| Every app start | Upsert with current identifier | Update `last_seen_at`, app version |
| Login | Upsert with auth | Attach user |
| Logout | Call backend, unregister or delete token | Detach user, mark inactive |
| Send returns 404 | Nothing | Delete row |
| Daily job | Nothing | Delete rows older than the window |

### Q10. What changed with FCM registration recently, and how do you migrate?

Firebase has deprecated the registration token APIs in favour of Firebase Installation IDs. On Android, with `firebase-messaging` 25.1.0 or later and the manifest flag `firebase_messaging_installation_id_enabled` set to true, the SDK registers the installation ID and calls `FirebaseMessagingService.onRegistered(installationId)` instead of `onNewToken`. `register()` replaces `getToken()` (it does not return the ID; the callback delivers it) and `unregister()` replaces `deleteToken()`, with an optional `onUnregistered` callback. On the server, the HTTP v1 API and Admin SDK take `fid`/`fids` instead of `token`/`tokens`; the `token` field still accepts both during the transition.

Migration: ship the client change, store the new identifier type next to the old one, send to `fid` when you have one and `token` otherwise, and expect sends to an instance's old token to return `UNREGISTERED` once it has registered a FID. The architecture (registration table, upserts, cleanup) does not change.

### Q11. How long can `onMessageReceived` run, and how do you do longer work?

Only a few seconds, a little more for high priority. The process may be killed once the window passes. So the handler does the minimum: parse, show a notification if the payload has enough information, and hand anything longer to WorkManager.

For high priority messages, enqueue an expedited `OneTimeWorkRequest` (with `OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST` as the fallback); for normal priority, a regular request with a network constraint. Use unique work names so a burst of pushes collapses into one sync. Do not start a foreground service from a push unless the feature genuinely needs one and the FGS type allows it; background FGS start restrictions apply.

### Q12. How do you handle a push when the app is in the foreground?

For data messages, `onMessageReceived` runs and the app decides. Common policy: if the user is already looking at the relevant screen (the open chat), update the UI and do not post a notification; if they are elsewhere in the app, show an in-app banner or post a normal notification, depending on importance. For notification messages, nothing is shown automatically in the foreground, so you must build and post it yourself or the user sees nothing.

To implement "is the user looking at this conversation", keep a small app-scoped `StateFlow` of the currently visible destination, set by the screen with a lifecycle-aware effect, and read it in the notifier. Do not query the activity stack.

### Q13. How do you build a good chat notification?

Use `MessagingStyle` with `Person` objects and the last few messages, so the notification reads like a conversation. Attach a long-lived sharing shortcut ID for the conversation so it appears in the conversation section, can be prioritised by the user and can bubble. Add a direct reply action with `RemoteInput` (mutable PendingIntent with an explicit intent), a mark-as-read action, and group notifications per app with a summary.

Correctness details: deduplicate by message ID, cancel the notification when the user reads the conversation on this or another device (a data push "read up to X"), update the notification after an inline reply so the spinner clears, and keep notification content out of the lock screen when the user has chosen private mode (`setVisibility` and a public version).

### Q14. What are Live Updates, and when should an app use them?

Live Updates are promoted ongoing notifications, introduced with Android 16, for activities the user started and is actively following: a ride, a delivery, navigation, a timer. They appear prominently in the shade, on the lock screen and as a status bar chip. The usual building block is `ProgressStyle`, which shows a journey as coloured segments with milestone points and a tracker icon; Android 17 adds `MetricStyle`.

To qualify, the app declares `POST_PROMOTED_NOTIFICATIONS`, requests promotion (`EXTRA_REQUEST_PROMOTED_ONGOING` or `setRequestPromotedOngoing`), posts an ongoing notification with a title in a supported style, and avoids custom views, colourised notifications (`setColorized(true)`), group summaries and min-importance channels. `canPostPromotedNotifications()` reports whether the user allows them.

> [!SENIOR]
> The judgement is restraint: Live Updates are scarce screen space, and users can turn them off per app. I would use one only for a time-bound journey the user started, update it on meaningful changes rather than every location fix, remove it as soon as the journey ends, and keep a non-promoted fallback for older versions and for users who disabled promotion.

### Q15. Users report that some notifications open the wrong item. What is the bug?

Almost always PendingIntent identity. Several notifications create `PendingIntent.getActivity(context, 0, intent, FLAG_UPDATE_CURRENT or FLAG_IMMUTABLE)` with intents that differ only in extras (`orderId`). Since extras are not part of intent equality and the request code is the same, they share one PendingIntent, and `FLAG_UPDATE_CURRENT` overwrites its extras with the latest notification's. Every notification now opens the most recent order.

Fix: make each PendingIntent distinct with a unique request code (a stable hash of the item ID) or, better, put the item ID in the intent's data URI, which is part of equality and also works as a deep link.

### Q16. How do you test push notifications?

Several layers:

- **Unit tests** for the mapping from payload to notification, with `FirebaseMessagingService` kept thin. Robolectric's shadow `NotificationManager` lets you assert channel, group, actions and content.
- **Manual and integration sends** through the Firebase console or the HTTP v1 API with `curl` and an OAuth token, against debug builds that log the identifier.
- **Device states**: `adb shell dumpsys deviceidle force-idle` to test Doze, `adb shell am set-standby-bucket <package> rare` (or `restricted`) for standby buckets, force-stop to confirm the stopped state blocks delivery, and swipe from Recents on the OEM devices your users have.
- **UI tests** with UI Automator to open the shade, find the notification, tap it and assert the destination screen, which catches trampoline and back stack bugs.
- **Production monitoring**: send results, delivery data, and client events for received, displayed and opened, broken down by Android version and manufacturer.

### Q17. Users on certain phones say notifications never arrive. How do you investigate?

Work through the chain from server to screen:

1. **Server**: did we send? Check send logs for that user's registrations and the FCM response. `UNREGISTERED` means a stale identifier; no rows means registration never reached the backend.
2. **Registration**: is the identifier current? Compare `last_seen_at` and app version; a client that never upserts after reinstall is a common bug.
3. **Delivery**: FCM delivery data per message. Not delivered often means the device is offline, the app is force-stopped or hibernated, or an OEM battery manager stopped it.
4. **Handling**: did `onMessageReceived` run (client log)? Did it crash or exceed its time? Was it a notification message while backgrounded, bypassing our code?
5. **Display**: notifications disabled for the app or channel, `POST_NOTIFICATIONS` denied, channel importance lowered, Do Not Disturb, grouping hiding it.

Fixes depend on the layer: client upserts, data-only messages with correct priority, channel and permission education in the app, and for OEM battery managers, guidance screens for the affected brands plus sync on app open so nothing is lost.

> [!SENIOR]
> I would turn this into a dashboard rather than a one-off investigation: a funnel of sent, delivered, displayed, opened per manufacturer and OS version, with alerts on drops. Most push problems are distribution problems, not single bugs.

### Q18. What should never go into a push payload?

Secrets and sensitive personal data: authentication tokens, one-time codes in plain form when avoidable, full message bodies of private conversations in a high-privacy product, health or financial details. Payloads pass through Google's infrastructure, can appear in logs, and are limited to 4096 bytes anyway.

The safer pattern is a minimal payload (type, IDs, maybe a non-sensitive preview) and a fetch over your own authenticated API when the notification is built or tapped. Messaging apps with end-to-end encryption send an encrypted payload or a "you have new messages" ping and decrypt or fetch on the device.

## Problem solving

### Problem 1: Reliable registration sync on the client

Write the client component that keeps the server's registration record correct: it must handle identifier changes, offline periods, login and logout, and must not spam the backend on every start.

#### Solution

Persist what the server last acknowledged and sync only when something differs or the record is getting old. Use WorkManager so offline periods and process death do not lose updates.

```kotlin
// The store fills in appVersion and locale from the running app on every read.
data class RegistrationState(
    val address: PushAddress?,       // current FID or token
    val userId: String?,             // null when logged out
    val appVersion: Int,
    val locale: String,
)

data class Acked(val state: RegistrationState, val at: Instant)

sealed interface PushAddress {
    data class Fid(val id: String) : PushAddress
    data class Token(val value: String) : PushAddress
}

class PushRegistrationRepository @Inject constructor(
    private val store: RegistrationStore,   // DataStore: current + last acked
    private val workManager: WorkManager,
) {
    suspend fun upsert(address: PushAddress) {
        store.updateCurrent { it.copy(address = address) }
        scheduleSync()
    }

    suspend fun onLogin(userId: String) {
        store.updateCurrent { it.copy(userId = userId) }
        scheduleSync()
    }

    suspend fun onLogout() {
        store.updateCurrent { it.copy(userId = null) }
        scheduleSync() // server detaches the user
    }

    // Called from Application start, cheap: compares locally.
    suspend fun syncIfNeeded(now: Instant, maxAge: Duration = 7.days) {
        val current = store.current()
        val acked = store.lastAcked()
        if (acked == null || acked.state != current || now - acked.at > maxAge) {
            scheduleSync()
        }
    }

    private fun scheduleSync() {
        val request = OneTimeWorkRequestBuilder<RegistrationSyncWorker>()
            .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        // REPLACE: the latest state wins, a queued older sync is pointless.
        workManager.enqueueUniqueWork("push-registration", ExistingWorkPolicy.REPLACE, request)
    }
}

@HiltWorker
class RegistrationSyncWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val store: RegistrationStore,
    private val api: PushApi,
    private val clock: Clock,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val state = store.current()
        val address = state.address ?: return Result.success() // nothing to send yet
        return try {
            api.upsertRegistration(address, state.userId, state.appVersion, state.locale)
            store.setAcked(Acked(state, clock.now()))
            Result.success()
        } catch (e: IOException) {
            Result.retry()
        } catch (e: HttpException) {
            // Transient server errors retry; other 4xx will not fix themselves.
            if (e.code() >= 500 || e.code() == 429) Result.retry() else Result.failure()
        }
    }
}
```

Why this design: the server is updated when anything that affects targeting changes (identifier, user, version, locale), and at most weekly otherwise, which keeps `last_seen_at` fresh for pruning without a request per launch. `REPLACE` unique work means a login right after a token change sends one request with the final state. If the user logs out offline, the detach is sent as soon as the network returns; until then the client must drop pushes addressed to a user ID that is not the current one. Comparing `state` as a data class is O(1) and runs locally on every start.

### Problem 2: Notifications for a multi-account email app

Design the notification structure for an email app with several accounts: new mail, security alerts, sending failures and newsletters. Users want to mute newsletters for one account but not another.

#### Solution

Per-account channel groups, with channels inside each group, created when an account is added and deleted when it is removed.

| Group | Channel ID | Importance | Notes |
| --- | --- | --- | --- |
| Account A | `a:inbox` | High | Primary inbox, grouped per account, summary with `InboxStyle` |
| Account A | `a:newsletters` | Low | Separate so it can be muted for this account only |
| Account A | `a:send_failures` | Default | Action: retry, open draft |
| App-wide | `security` | High | Sign-in alerts, never mixed with marketing |

```kotlin
fun NotificationManager.createAccountChannels(context: Context, account: Account) {
    if (Build.VERSION.SDK_INT < 26) return
    createNotificationChannelGroup(NotificationChannelGroup(account.id, account.email))
    createNotificationChannels(
        listOf(
            channel("${account.id}:inbox", R.string.ch_inbox, NotificationManager.IMPORTANCE_HIGH, account.id, context),
            channel("${account.id}:newsletters", R.string.ch_newsletters, NotificationManager.IMPORTANCE_LOW, account.id, context),
            channel("${account.id}:send_failures", R.string.ch_send_failures, NotificationManager.IMPORTANCE_DEFAULT, account.id, context),
        )
    )
}

private fun channel(id: String, name: Int, importance: Int, group: String, context: Context) =
    NotificationChannel(id, context.getString(name), importance).apply { this.group = group }

fun NotificationManager.removeAccountChannels(accountId: String) {
    if (Build.VERSION.SDK_INT >= 26) deleteNotificationChannelGroup(accountId) // removes its channels
}
```

Behaviour details: group new-mail notifications per account with a summary (`InboxStyle` listing senders), use a notification tag per account so "mark all read" can cancel by tag, set `setVisibility(VISIBILITY_PRIVATE)` with a public version that hides sender and subject on the lock screen, and on push choose the channel from the message's account and category on the client (data messages make that possible). Trade-off: more channels means a busier Settings screen; grouping by account keeps it navigable, and the split matches exactly what users said they want to control.

### Problem 3: Avoid duplicate and stale notifications across devices

A user has a phone and a tablet. When they read a chat on the tablet, the phone still shows the notification. Retries from the server sometimes produce duplicates. Fix both.

#### Solution

Two mechanisms: idempotent display keyed by message ID, and a "read" sync message that cancels notifications.

```kotlin
class ChatNotificationController @Inject constructor(
    private val notifier: Notifier,
    private val shown: ShownMessagesStore, // small LRU persisted in DataStore or Room
    private val nm: NotificationManagerCompat,
) {
    fun onChatPush(messageId: String, conversationId: String, sender: String, preview: String) {
        if (!shown.markIfNew(messageId)) return // duplicate delivery or retry
        notifier.showChatMessage(messageId, conversationId, sender, preview)
    }

    // Data push sent by the server when any device marks the conversation read.
    // Both times are server timestamps of messages, never the device clock.
    fun onReadPush(conversationId: String, readUpTo: Instant) {
        if (notifier.latestShownAt(conversationId) <= readUpTo) {
            nm.cancel(Notifier.TAG_CHAT, conversationId.hashCode())
            notifier.clearHistory(conversationId)
            notifier.refreshSummaryOrCancel()
        }
    }
}
```

Server side: when a device reports "read up to timestamp T" for a conversation, send a normal-priority data message (no notification, so it does not count as a misused high priority message) to the user's other registrations. Do not give it a `collapse_key` per conversation: FCM keeps at most four different keys per device, so markers would be lost. A short TTL is enough, and the timestamp check makes late or reordered markers harmless. Keep the dedupe store bounded (for example the last few hundred IDs) so it never grows without limit. Trade-off: the read push is best effort; the app also reconciles on open by cancelling notifications for conversations the server reports as read.

## Recap

- `notify()` sends a Parcelable `Notification` to `NotificationManagerService`; SystemUI renders it; `(tag, id)` identifies it for updates and cancellation; limits and update rate limiting apply.
- Channels (API 26+) belong to the user after creation: design them around what users want to control; changing behaviour needs a new channel ID.
- `POST_NOTIFICATIONS` (API 33+): ask in context, check `areNotificationsEnabled()` before relying on notifications.
- PendingIntents run as your app: `FLAG_IMMUTABLE` by default, mutable only for RemoteInput and bubbles with explicit inner intents; extras do not affect identity, so use unique request codes or data URIs.
- Trampolines are blocked for API 31+ targets: content intents must open the activity directly, with a proper back stack.
- Live Updates (Android 16+): `ProgressStyle` journeys promoted with `POST_PROMOTED_NOTIFICATIONS` and a promotion request; ongoing, titled, no custom views; users can turn them off.
- FCM: one shared Play services connection; notification messages bypass your code in the background, data messages always reach `onMessageReceived`; payload at most 4096 bytes.
- High priority wakes Doze but is deprioritised if it does not produce visible notifications; stopped and hibernated apps receive nothing; do longer work in WorkManager.
- Registration: tokens are deprecated in favour of FIDs (`onRegistered`, `register()`, `fid`), but the server design is the same: upsert on start, attach and detach users, delete on `UNREGISTERED`, prune stale rows.
- Push is best effort: sync on app open, deduplicate by message ID, keep sensitive data out of payloads, and monitor a sent, delivered, displayed, opened funnel by OEM and OS version.
