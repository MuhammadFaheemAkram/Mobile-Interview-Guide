---
title: Services & Foreground Services
summary: Started and bound services, their lifecycle and onStartCommand contract, foreground service types, background start restrictions, while-in-use access, dataSync and mediaProcessing timeouts, Binder, Messenger and AIDL, choosing WorkManager instead, and Android 17 background audio rules.
level: advanced
tags: [android, kotlin, services, foreground-service, binder, aidl, workmanager, background-work, media]
checked: 2026-12-23
---

## Overview

A `Service` is an application component without UI that tells the system "this process is doing something worth keeping alive". It is **not** a thread: its callbacks run on the main thread, and it does nothing in the background unless you start a coroutine or thread yourself. What a service really buys you is **process priority** and an entry point that other components (and other apps) can start or bind to.

There are two ways to use one. A **started** service runs work that the caller fires and forgets (`startService` or `startForegroundService`). A **bound** service offers an interface (`bindService` returns an `IBinder`) and lives while clients are bound. A **foreground** service is a started service that shows a notification and is treated almost like a visible app, which is why Android has narrowed it every release: mandatory types since Android 14, start restrictions from the background since Android 12, time limits for `dataSync` and `mediaProcessing` since Android 15, and stricter audio rules in Android 17.

Interviewers ask about services to see whether you know the modern answer to "how do I run this in the background": usually WorkManager, sometimes a foreground service of the right type, rarely a plain background service. Senior candidates are expected to explain process importance, the FGS restrictions and their exemptions, Binder and AIDL basics, and to pick the right mechanism for a ride tracking, music, upload or sync feature. WorkManager internals are owned by WorkManager & Background Work, the process model by Application & Process Model, and FCM by Notifications & Push Messaging.

## How it works under the hood

### Services and process importance

The system ranks processes by importance and kills the least important first when memory is low. A service changes your process's rank:

| What the process has | Rough importance | Killed when |
| --- | --- | --- |
| A visible foreground activity | Foreground | Almost never |
| A foreground service (notification shown) | Perceptible, close to foreground | Only under extreme pressure |
| Bound by a foreground client with `BIND_AUTO_CREATE` | Inherits much of the client's importance | Rarely while the client is visible |
| A started background service | Service process | Sooner; and on Android 8+ the app's background services are stopped shortly after it leaves the foreground |
| Nothing running, recent activities | Cached | First |

`ActivityManagerService` tracks the service record (who started it, which clients are bound, whether it is foreground) in `system_server`. Your `Service` object is the app-side half. When the service is started or bound, the system schedules `onCreate`, `onStartCommand` or `onBind` on your **main thread**.

That gives the most important rule of services: they are about **lifetime and priority**, never about threads. A service that does network work in `onStartCommand` without switching threads blocks the main thread and gets an ANR.

### Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Created: startService or bindService
  Created --> Started: onStartCommand
  Created --> Bound: onBind
  Started --> Started: onStartCommand again for each start
  Started --> StartedAndBound: onBind
  Bound --> StartedAndBound: startService
  StartedAndBound --> Bound: stopSelf or stopService
  StartedAndBound --> Started: last client unbinds
  Started --> Destroyed: stopSelf or stopService
  Bound --> Destroyed: last client unbinds
  Destroyed --> [*]: onDestroy
```

- `onCreate()` runs once per instance. There is at most one instance of a given service per process.
- `onStartCommand(intent, flags, startId)` runs for **every** `startService` call. `startId` increases with each start.
- `onBind(intent)` runs for the first client binding with a given intent (filterEquals); the system caches the returned `IBinder` and hands it to later clients without calling `onBind` again.
- `onUnbind(intent)` runs when all clients have unbound. Return `true` to get `onRebind` instead of `onBind` next time.
- `onDestroy()` runs when the service is **both** stopped (if it was started) and has no bound clients. A started and bound service survives `stopSelf()` until the last client unbinds.

`stopSelf(startId)` is the safe way to stop after concurrent starts: it stops only if `startId` is the most recent start, so a start that arrived while you were finishing earlier work is not lost.

### `onStartCommand` return values

The return value tells the system what to do if it kills your process while the service is started.

| Value | After the process is killed | Use for |
| --- | --- | --- |
| `START_NOT_STICKY` | Do not recreate until there is a new start | Work that can wait for the next explicit trigger |
| `START_STICKY` | Recreate the service and call `onStartCommand` with a `null` intent | Long-running state the service rebuilds itself (a music player that restores its queue) |
| `START_REDELIVER_INTENT` | Recreate and redeliver the last intent (and any not yet completed with `stopSelf(startId)`) | Work defined by the intent that must complete, such as processing a specific file |
| `START_STICKY_COMPATIBILITY` | Like sticky, without the guarantee | Legacy |

`flags` tell you why you are called again: `START_FLAG_REDELIVERY` or `START_FLAG_RETRY`. Two caveats: on modern Android a background app's sticky service may not be allowed to restart, and `shortService` foreground services cannot be sticky at all. Do not design correctness around sticky restarts; persist work and schedule it with WorkManager.

### Background limits for plain services

From Android 8.0 (API 26), an app in the background cannot call `startService()`: it throws `IllegalStateException`. A few minutes after the app leaves the foreground (about a minute in AOSP), the system stops its started background services as if `stopSelf()` had been called. Bound services are not stopped this way while a client holds them, but their process priority follows the client.

So on modern Android a "background service" only makes sense while the app is in the foreground, or when bound by a visible client. Everything else is either WorkManager (deferrable, guaranteed) or a foreground service (user-visible, ongoing).

### Foreground services

A foreground service is a started service that calls `startForeground(id, notification, type)` and shows an ongoing notification. The rules, in the order they were added:

| Version | Rule |
| --- | --- |
| 8.0 (API 26) | Start from the background with `startForegroundService()`; the service must call `startForeground()` within **5 seconds** or the app gets an ANR (and on newer versions a crash) |
| 9 (API 28) | `FOREGROUND_SERVICE` normal permission required |
| 10 (API 29) | `foregroundServiceType="location"` needed to access location from an FGS |
| 11 (API 30) | FGS started while the app is in the background cannot access camera or microphone (and location without background permission) |
| 12 (API 31) | Apps targeting 31 cannot **start** an FGS from the background except for listed exemptions: `ForegroundServiceStartNotAllowedException`. Notification may be deferred up to 10 seconds for short services |
| 13 (API 33) | Users can stop an app running an FGS from the Task Manager in the notification drawer. Notification permission denial hides the notice but the FGS still runs |
| 14 (API 34) | Every FGS must declare a **type** in the manifest and request `FOREGROUND_SERVICE_<TYPE>`; type prerequisites (runtime permissions) are checked at `startForeground`. Users can dismiss even ongoing FGS notifications, with a few exceptions. Types must be declared in Play Console |
| 15 (API 35) | `dataSync` and the new `mediaProcessing` type get **6 hours per 24 hours** each, with `onTimeout(startId, fgsType)`. `BOOT_COMPLETED` receivers cannot start `dataSync`, `camera`, `mediaPlayback`, `phoneCall`, `mediaProjection` or `microphone` FGS. The `SYSTEM_ALERT_WINDOW` exemption needs a visible overlay |
| 16 (API 36) | Jobs that run while an FGS runs now count against job runtime quotas |
| 17 (API 37) | Background audio needs a visible activity or an FGS (not `shortService`); apps targeting 37 need an FGS with while-in-use capability |

```mermaid
flowchart TD
  S["startForegroundService called"] --> B{"App in foreground or exempt"}
  B -->|"no"| X["ForegroundServiceStartNotAllowedException"]
  B -->|"yes"| C["Service onCreate, onStartCommand"]
  C --> T{"startForeground within 5 s"}
  T -->|"no"| A["ANR and ForegroundServiceDidNotStartInTimeException"]
  T -->|"yes"| P{"Type declared and prerequisites met"}
  P -->|"no"| E["SecurityException or MissingForegroundServiceTypeException"]
  P -->|"yes"| F["Running as FGS, notification shown"]
  F --> W{"Started with while-in-use"}
  W -->|"yes"| W1["Can use location, camera, mic, background audio"]
  W -->|"no"| W2["Those accesses denied or silenced"]
```

### Foreground service types

Each type has a permission and, for some, runtime prerequisites checked when you call `startForeground`.

| Type | Permission | Prerequisite or limit | Typical use |
| --- | --- | --- | --- |
| `location` | `FOREGROUND_SERVICE_LOCATION` | Location permission granted; from background also `ACCESS_BACKGROUND_LOCATION` | Navigation, driver tracking |
| `mediaPlayback` | `FOREGROUND_SERVICE_MEDIA_PLAYBACK` | None, but see Android 17 audio rules | Music, podcasts, background video audio |
| `camera`, `microphone` | `..._CAMERA`, `..._MICROPHONE` | Runtime permission; while-in-use restrictions | Video calls, voice recording |
| `connectedDevice` | `..._CONNECTED_DEVICE` | A Bluetooth, NFC, USB or network permission | Wearables, BLE sessions |
| `dataSync` | `..._DATA_SYNC` | 6 h per 24 h (targeting 35) | Upload or download the user started; prefer alternatives |
| `mediaProcessing` | `..._MEDIA_PROCESSING` | 6 h per 24 h | Transcoding, video export |
| `mediaProjection` | `..._MEDIA_PROJECTION` | `createScreenCaptureIntent` consent first | Screen recording, casting |
| `phoneCall` | `..._PHONE_CALL` | `MANAGE_OWN_CALLS` or dialer role | VoIP calls with Telecom |
| `health` | `..._HEALTH` | Sensor or health permissions | Workout tracking |
| `remoteMessaging` | `..._REMOTE_MESSAGING` | None | Moving messages between devices |
| `shortService` | base `FOREGROUND_SERVICE` only | About 3 minutes, not sticky, cannot start other FGS | Finishing a critical short task |
| `specialUse` | `..._SPECIAL_USE` | Manifest `<property>` explaining the use, reviewed by Play | Cases no other type covers |
| `systemExempted` | `..._SYSTEM_EXEMPTED` | Device owner, VPN, exact alarm holders and similar | System-like apps |

`shortService` is worth knowing in detail: the timeout counts from `startForeground`, the system calls `onTimeout(startId)` (API 34) or `onTimeout(startId, fgsType)` (API 35+), and if the service has not stopped a few seconds later the app gets an ANR, even if it runs other foreground services.

### Background start exemptions

Since Android 12, an app targeting 31+ may start an FGS while in the background only in listed situations. The common ones:

- The app has a visible activity, or was visible very recently (a short grace period after leaving).
- The user interacted with a notification, widget or bubble of the app (the `PendingIntent` carries the privilege).
- A **high-priority FCM message** arrived (and the app did not abuse the priority).
- An **exact alarm** fired (`setExact`, `setAlarmClock`), or the app handles certain system broadcasts such as `LOCKED_BOOT_COMPLETED`, `BOOT_COMPLETED` (minus the types restricted in Android 15) and `MY_PACKAGE_REPLACED`.
- Geofence or activity recognition transitions, companion device apps, VPN apps, device owners.
- The user exempted the app from battery optimisation.
- A visible app binds the service with appropriate flags.

The exemption only lets you **start**. Whether the FGS gets **while-in-use** capabilities (location, camera, microphone, and on Android 17 background audio) depends on how it was started: an FGS started while the app is visible or from a user interaction gets them; one started from `BOOT_COMPLETED` or an FCM message usually does not.

### Timeouts and ANRs for services

| Situation | Limit |
| --- | --- |
| `onCreate`, `onStartCommand`, `onBind` on the main thread | AOSP defaults: 20 s when the process is in the foreground, 200 s in the background, then ANR |
| `startForegroundService` without `startForeground` | 5 s, ANR plus crash |
| `shortService` after `onTimeout` | A few seconds, then ANR |
| `dataSync` and `mediaProcessing` after `onTimeout` | A few seconds, then a fatal `RemoteServiceException` ("did not stop within its timeout") |
| Starting `dataSync` with the 6-hour budget exhausted | `ForegroundServiceStartNotAllowedException` until the user brings the app to the foreground |

The 6-hour budget is per type and shared by all of an app's services of that type. It resets when the user brings the app to the foreground.

### Bound services and Binder

`bindService(intent, connection, flags)` asks the system to connect you to a service. When it is ready, `onServiceConnected(name, binder)` delivers an `IBinder` on the main thread. What that binder is depends on where the service runs:

| Pattern | Same process | Cross process | Threads that run your methods |
| --- | --- | --- | --- |
| Local `Binder` subclass returning the service | Yes | No | Caller's thread (direct call) |
| `Messenger` | Yes | Yes | One `Handler` thread, messages queued in order |
| AIDL interface | Yes | Yes | Binder thread pool, **concurrently** |

Binder is the kernel IPC mechanism behind all of this (and behind every system service call). A cross-process call copies the parcelled arguments into the target process through the kernel driver once, runs the method on one of the target's binder threads, and blocks the caller until it returns, unless the method is `oneway`. The per-process transaction buffer is 1 MB shared by in-flight transactions; exceeding it throws `TransactionTooLargeException`. If the remote process dies, calls throw `DeadObjectException` (a `RemoteException`), and `IBinder.linkToDeath` notifies you.

```mermaid
sequenceDiagram
  participant Client as ClientApp
  participant AMS as ActivityManager
  participant Svc as ServiceProcess
  Client->>AMS: bindService with explicit Intent
  AMS->>Svc: create service if needed, onBind
  Svc-->>AMS: return IBinder stub
  AMS-->>Client: onServiceConnected with proxy
  Client->>Svc: proxy call, parcel sent through Binder driver
  Svc->>Svc: stub runs method on a binder thread
  Svc-->>Client: reply parcel, caller unblocks
```

Binding also shares importance: a visible client bound with `BIND_AUTO_CREATE` keeps the service process almost as important as itself. Flags tune this: `BIND_NOT_FOREGROUND`, `BIND_WAIVE_PRIORITY`, `BIND_IMPORTANT`, `BIND_ABOVE_CLIENT`, `BIND_ALLOW_ACTIVITY_STARTS` (Android 14 BAL rules). API 34 added `Context.BindServiceFlags` for the long-valued flags.

### Choosing the mechanism

```mermaid
flowchart TD
  Q["Work to do outside a screen"] --> U{"Does the user expect it right now and notice if it stops"}
  U -->|"no, deferrable"| WM["WorkManager with constraints"]
  U -->|"yes"| L{"Ongoing, user-visible, needs sensors or audio"}
  L -->|"media playback"| M["Media3 MediaSessionService"]
  L -->|"location, call, device connection"| F["FGS of the matching type"]
  L -->|"user-started transfer"| T{"Minutes or longer"}
  T -->|"yes"| J["User-initiated data transfer job or WorkManager with setForeground"]
  T -->|"under 3 minutes"| SS["shortService or expedited work"]
  U -->|"only while the screen is open"| C["Coroutine in viewModelScope"]
  Q --> I{"Exposing an API to other apps or processes"}
  I -->|"yes"| BS["Bound service with Messenger or AIDL"]
```

- **Coroutines in `viewModelScope`**: work tied to a screen. Cancelled when the user leaves, which is usually correct.
- **WorkManager**: deferrable, persistent, guaranteed work with constraints (sync, uploads, cleanup). It survives process death and reboots. It runs on JobScheduler and respects Doze and standby buckets. Expedited work covers "start soon" work; long-running workers call `setForeground(ForegroundInfo)` with a type.
- **User-initiated data transfer jobs** (Android 14+, `JobInfo.Builder.setUserInitiated(true)` with `RUN_USER_INITIATED_JOBS`): the platform's answer for large user-started downloads and uploads over the network (a network constraint is mandatory), with a notification and no 6-hour `dataSync` budget.
- **Foreground service**: ongoing, user-visible work that must continue now: navigation, a ride in progress, a call, a workout, media.
- **Bound service**: an IPC surface or a local object whose lifetime is tied to clients. Rarely needed inside a single-process app, where DI singletons do the job.
- **AlarmManager exact alarms**: user-facing alarms and calendar reminders only (Android 14 denies `SCHEDULE_EXACT_ALARM` by default for most apps).

### Android 17 background audio

Android 17 blocks audio playback, audio focus requests and volume changes that the user did not intend. For all apps on Android 17, audio from the background requires either a visible activity (including Picture-in-Picture) or a running foreground service that is not `shortService`. Apps **targeting** API 37 additionally need that FGS to have **while-in-use** capability, which it gets when it started while the app was visible or from a user interaction (notification, widget, media key from an external device). Apps holding the exact alarm permission are exempt for `USAGE_ALARM` streams.

Failures are silent: `AudioTrack.write` (and therefore ExoPlayer) plays silence, `requestAudioFocus` returns `AUDIOFOCUS_REQUEST_FAILED`, volume calls are ignored. The migration is to use Media3's `MediaSessionService` (which manages the playback FGS correctly), or to start a `mediaPlayback` FGS **at the moment the user presses play**, keep it through transient interruptions such as buffering, and stop it on permanent ends (`AUDIOFOCUS_LOSS`, playback finished, pause from the media controls). Test with `adb shell cmd audio set-enable-hardening throw`, which makes the failures loud: exceptions for focus and volume calls, an error code from `AudioTrack.write`.

## Code examples

### Manifest for a typed foreground service

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
    <!-- Android 12+: precise location must be requested together with coarse. -->
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <application>
        <!-- Not exported: only our own app starts it. -->
        <service
            android:name=".trip.TripTrackingService"
            android:exported="false"
            android:foregroundServiceType="location" />
    </application>
</manifest>
```

### A location foreground service with a coroutine scope

```kotlin
@AndroidEntryPoint
class TripTrackingService : LifecycleService() {

    @Inject lateinit var locationSource: LocationSource          // wraps FusedLocationProviderClient
    @Inject lateinit var tripRepository: TripRepository

    private var trackingJob: Job? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        when (intent?.action) {
            ACTION_START -> {
                // Promote first, unconditionally: startForegroundService gave us 5 seconds,
                // and stopping before startForeground would still crash.
                val tripId = intent.getStringExtra(EXTRA_TRIP_ID)
                promote(tripId)
                if (tripId == null) return stopAndForget(startId)
                track(tripId)
            }
            ACTION_STOP -> stopTracking()
            else -> return stopAndForget(startId)     // unknown action; not started as FGS
        }
        return START_NOT_STICKY
    }

    private fun promote(tripId: String?) {
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            buildNotification(tripId),
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            } else 0
        )
    }

    private fun track(tripId: String) {
        if (trackingJob?.isActive == true) return
        trackingJob = lifecycleScope.launch {
            locationSource.updates(intervalMillis = 5_000)
                .collect { fix -> tripRepository.append(tripId, fix) }   // Room write, main-safe
        }
    }

    private fun stopTracking() {
        trackingJob?.cancel()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun stopAndForget(startId: Int): Int {
        stopSelf(startId)
        return START_NOT_STICKY
    }

    private fun buildNotification(tripId: String?): Notification =
        NotificationCompat.Builder(this, CHANNEL_TRIPS)
            .setSmallIcon(R.drawable.ic_car)
            .setContentTitle(getString(R.string.trip_in_progress))
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openTripPendingIntent(this, tripId))   // opens the trip, or home if null
            .addAction(R.drawable.ic_stop, getString(R.string.end_trip), stopPendingIntent(this))
            .build()

    companion object {
        const val ACTION_START = "trip.START"
        const val ACTION_STOP = "trip.STOP"
        const val EXTRA_TRIP_ID = "trip_id"
        private const val NOTIFICATION_ID = 42
        private const val CHANNEL_TRIPS = "trips"

        /** Call from a visible screen, after the location permission is granted. */
        fun start(context: Context, tripId: String) {
            val intent = Intent(context, TripTrackingService::class.java)
                .setAction(ACTION_START)
                .putExtra(EXTRA_TRIP_ID, tripId)
            ContextCompat.startForegroundService(context, intent)
        }

        private fun stopPendingIntent(context: Context): PendingIntent =
            PendingIntent.getService(
                context, 1,
                Intent(context, TripTrackingService::class.java).setAction(ACTION_STOP),
                PendingIntent.FLAG_IMMUTABLE
            )
    }
}
```

`LifecycleService` (from `androidx.lifecycle:lifecycle-service`) gives a `lifecycleScope` that is cancelled in `onDestroy`, so the collection cannot outlive the service. The FGS starts from a visible screen, so it gets while-in-use location access. `START_NOT_STICKY` is deliberate: if the process dies, the trip state is in Room and the app resumes tracking when the driver reopens it, instead of a sticky restart without while-in-use rights.

### Starting from the background, handled honestly

```kotlin
fun startUploadIfAllowed(context: Context, uploadId: String) {
    try {
        ContextCompat.startForegroundService(
            context,
            Intent(context, UploadService::class.java).putExtra("id", uploadId)
        )
    } catch (e: ForegroundServiceStartNotAllowedException) {
        // API 31+: we were in the background without an exemption.
        // Fall back to guaranteed deferred work instead of failing silently.
        WorkManager.getInstance(context).enqueueUniqueWork(
            "upload-$uploadId",
            ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<UploadWorker>()
                .setInputData(workDataOf("id" to uploadId))
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .build()
        )
    }
}
```

`ForegroundServiceStartNotAllowedException` exists from API 31, so code with a lower `minSdk` should guard the catch with a version check or catch `IllegalStateException`, its parent. Better still, design so the decision does not depend on catching: user-started transfers go through a long-running worker or a user-initiated job from the start.

### Handling the `dataSync` timeout

```kotlin
class ExportService : LifecycleService() {

    private var exportJob: Job? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        ServiceCompat.startForeground(
            this, 7, exportNotification(),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        )
        exportJob = lifecycleScope.launch {
            exporter.run(resumeFrom = checkpoints.last())   // checkpoints as it goes
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    // API 35+: the 6 hour per 24 hour budget for dataSync is used up.
    override fun onTimeout(startId: Int, fgsType: Int) {
        exportJob?.cancel()
        // Persisted checkpoints let a WorkManager job or the next user action resume.
        WorkManager.getInstance(this).enqueue(OneTimeWorkRequestBuilder<ResumeExportWorker>().build())
        stopSelf()   // must happen within a few seconds or the app crashes
    }
}
```

### A local bound service exposing state as a Flow

```kotlin
class PlayerConnectionService : Service() {

    inner class LocalBinder : Binder() {
        val controller: PlayerController get() = this@PlayerConnectionService.controller
    }

    private val binder = LocalBinder()
    private val controller = PlayerController()

    override fun onBind(intent: Intent): IBinder = binder

    override fun onDestroy() {
        controller.release()
        super.onDestroy()
    }
}

/** Binds while collected, unbinds when the collector is cancelled. */
fun Context.playerController(): Flow<PlayerController?> = callbackFlow {
    val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, service: IBinder) {
            trySend((service as PlayerConnectionService.LocalBinder).controller)
        }
        override fun onServiceDisconnected(name: ComponentName) {
            trySend(null)   // process crashed; the system will reconnect if still bound
        }
    }
    val bound = bindService(
        Intent(this@playerController, PlayerConnectionService::class.java),
        connection,
        Context.BIND_AUTO_CREATE
    )
    if (!bound) close(IllegalStateException("Service not found"))
    awaitClose { unbindService(connection) }
}
```

Collected with `collectAsStateWithLifecycle` or inside `repeatOnLifecycle(STARTED)`, the binding follows the screen's visibility. The `LocalBinder` pattern only works in the same process; casting a cross-process binder to it throws `ClassCastException`.

### An AIDL interface for another process

```java
// src/main/aidl/com/example/vault/IVaultService.aidl
package com.example.vault;

import com.example.vault.IVaultCallback;

interface IVaultService {
    // Runs on a binder thread in the service process. Blocks the caller until it returns.
    int getItemCount();

    // oneway: returns immediately, no reply, calls from one client are delivered in order.
    oneway void sync(IVaultCallback callback);
}
```

```kotlin
class VaultService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val binder = object : IVaultService.Stub() {
        override fun getItemCount(): Int {
            enforceCaller()                       // runs on a binder thread: thread-safe code only
            return vault.count()
        }

        override fun sync(callback: IVaultCallback) {
            enforceCaller()
            scope.launch {
                val ok = try {
                    vault.sync()
                    true
                } catch (e: CancellationException) {
                    throw e                      // service destroyed: not a failed sync
                } catch (e: Exception) {
                    false
                }
                try { callback.onSyncFinished(ok) } catch (e: RemoteException) { /* client died */ }
            }
        }
    }

    private fun enforceCaller() {
        // Only apps signed with our certificate (declared as a signature permission).
        enforceCallingPermission("com.example.vault.permission.BIND_VAULT", "Not allowed")
    }

    override fun onBind(intent: Intent): IBinder = binder

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
```

Methods on the stub run concurrently on binder threads, so the implementation must be thread-safe. A blocking call from the client's main thread to a slow AIDL method causes an ANR in the **client**. Use `oneway` with a callback interface for anything slow, and `linkToDeath` on the client to notice when the service process dies.

### Messenger: simple, serial IPC

```kotlin
class CommandService : Service() {

    private val handler = object : Handler(Looper.getMainLooper()) {
        override fun handleMessage(msg: Message) {
            when (msg.what) {
                MSG_PING -> try {
                    msg.replyTo?.send(Message.obtain(null, MSG_PONG))
                } catch (e: RemoteException) { /* client died */ }
                else -> super.handleMessage(msg)
            }
        }
    }
    private val messenger = Messenger(handler)

    override fun onBind(intent: Intent): IBinder = messenger.binder

    companion object {
        const val MSG_PING = 1
        const val MSG_PONG = 2
    }
}
```

`Messenger` funnels every call through one `Handler`, so the service handles commands one at a time without locks. It suits small command protocols. AIDL is for typed, concurrent interfaces.

### Media playback the Android 17 way

```kotlin
class PlaybackService : MediaSessionService() {

    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val player = ExoPlayer.Builder(this)
            .setAudioAttributes(AudioAttributes.DEFAULT, /* handleAudioFocus = */ true)
            .setHandleAudioBecomingNoisy(true)
            .build()
        session = MediaSession.Builder(this, player).build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    // Stop when the user swipes the app away and nothing is playing.
    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = session?.player ?: return
        if (!player.playWhenReady || player.mediaItemCount == 0) stopSelf()
    }

    override fun onDestroy() {
        session?.run { player.release(); release() }
        session = null
        super.onDestroy()
    }
}
```

```xml
<service
    android:name=".PlaybackService"
    android:exported="true"
    android:foregroundServiceType="mediaPlayback">
    <intent-filter>
        <action android:name="androidx.media3.session.MediaSessionService" />
    </intent-filter>
</service>
```

Media3 promotes the service to a `mediaPlayback` FGS when playback starts from the UI (so it has while-in-use), keeps it through short pauses, and takes it out of the foreground after about 10 minutes paused or stopped, which fits the Android 17 audio rules. The app also needs the `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_MEDIA_PLAYBACK` permissions. The service is exported because system UI, Bluetooth controllers and Android Auto connect to the session.

## Pitfalls and interview traps

> [!TRAP]
> **"A service runs in the background thread."** Its callbacks run on the main thread. A service only changes lifetime and process priority. Network or disk work inside `onStartCommand` without a coroutine on `Dispatchers.IO` causes ANRs.

> [!TRAP]
> **"`START_STICKY` guarantees my work continues."** It asks the system to recreate the service with a null intent when resources allow. Background restrictions may prevent the restart, a restarted FGS started from the background lacks while-in-use access, and `shortService` cannot be sticky. Persist work and use WorkManager for guarantees.

> [!TRAP]
> **"I can start a foreground service whenever I need one."** Since Android 12 (targeting 31), starting an FGS from the background throws `ForegroundServiceStartNotAllowedException` unless an exemption applies. And an exemption to start does not grant while-in-use access to location, camera, microphone or (Android 17) background audio.

> [!WARNING]
> Calling `startForegroundService()` and then doing slow work before `startForeground()` (waiting for a database, inflating a large notification) crashes the app on slow devices: on a cold start the 5-second window also covers `Application.onCreate` and the service's `onCreate`. Call `startForeground` first thing in `onStartCommand`.

> [!TRAP]
> **"Declare `specialUse` to avoid picking a type."** Play reviews the `specialUse` declaration, and most uses fit a real type or should not be an FGS. Picking `dataSync` for an endless sync also fails on Android 15: 6 hours per 24 hours, then `onTimeout` and a crash if you do not stop.

> [!WARNING]
> Not implementing `onTimeout` for `dataSync`, `mediaProcessing` or `shortService` services is a production crash waiting for the first long session: the app gets a fatal exception or an ANR a few seconds after the callback.

> [!TRAP]
> **"Unbinding stops the service."** Only if it was not also started. A service that is both started and bound is destroyed only when it is stopped and the last client unbinds. Forgetting `stopSelf()` in a started-and-bound player leaks the service until the process dies.

> [!WARNING]
> On Android 17, background audio that fails is silent: no exception, ExoPlayer just writes silence and `requestAudioFocus` returns failure. Apps that start playback from a `BOOT_COMPLETED` receiver or a push message will appear to "play" with no sound. Check return values and test with `adb shell cmd audio set-enable-hardening throw`.

> [!TRAP]
> **"Use a bound service to share data between screens."** Inside one process, a DI-scoped singleton or repository exposing `Flow` is simpler, testable and has no binding lifecycle. Bound services earn their keep for IPC or when the object's lifetime must follow clients.

## Interview questions

### Q1. What is a Service, and what is it not?

A `Service` is an app component that runs without UI and signals to the system that the process is doing useful work. It has a lifecycle managed by `ActivityManagerService`, can be started or bound by other components, and can be exposed to other apps.

It is not a thread and not a guarantee. Its callbacks run on the main thread, so work must move to coroutines or threads. And it does not guarantee completion: a background service is stopped about a minute after the app leaves the foreground on Android 8+, and any process can be killed. What a service gives you is **priority** (a foreground service keeps the process near the top) and an **entry point**.

In a modern app, most "background" work belongs in WorkManager, ongoing user-visible work in a typed foreground service, and screen-bound work in `viewModelScope`.

### Q2. Started versus bound services: what is the difference?

A started service is launched with `startService` or `startForegroundService`, receives `onStartCommand` for every start, and runs until it calls `stopSelf()` or someone calls `stopService()`. The caller gets no handle back.

A bound service is reached with `bindService`, returns an `IBinder` from `onBind`, and lives while at least one client is bound. Clients call methods on the binder.

A service can be both: a music player is started (so it keeps playing when the activity goes away) and bound (so the UI can control it). It is destroyed only when it is stopped **and** unbound. That combination is the source of many leaks: the UI unbinds, but nobody stopped the started part.

### Q3. Walk through the lifecycle of a service.

`onCreate` runs once when the instance is created. For each `startService`, `onStartCommand(intent, flags, startId)` runs with an increasing `startId`. The first `bindService` with a given intent calls `onBind`, and the system reuses the returned binder for later clients. When all clients unbind, `onUnbind` runs; returning `true` means the next bind calls `onRebind`. `onDestroy` runs when the service is no longer started and has no clients.

Use `stopSelf(startId)` when starts can overlap: it stops only if no newer start arrived. All of these callbacks are on the main thread, and the system expects them to return quickly (AOSP uses 20 seconds for a foreground process before declaring an ANR).

### Q4. What do the `onStartCommand` return values mean?

They tell the system what to do if it kills the process while the service is started. `START_NOT_STICKY`: do not recreate until a new start. `START_STICKY`: recreate and call `onStartCommand` with a null intent, for services that rebuild their own state. `START_REDELIVER_INTENT`: recreate and redeliver the last intent (and pending ones not finished with `stopSelf(startId)`), for work defined by its input.

In practice I default to `START_NOT_STICKY` and keep durable work in a database and WorkManager. Sticky restarts happen when the system has resources and are subject to background start rules, so building correctness on them produces flaky behaviour, especially for foreground services that lose while-in-use access when restarted from the background.

### Q5. What is a foreground service, and what does Android 14 require?

A foreground service is a started service that has called `startForeground` with an ongoing notification. The process is treated as perceptible by the user and is almost never killed for memory.

Android 14 (targeting 34) requires every FGS to declare `android:foregroundServiceType` in the manifest, request the matching `FOREGROUND_SERVICE_<TYPE>` permission in addition to `FOREGROUND_SERVICE`, satisfy the type's runtime prerequisites when calling `startForeground` (for example location permission for `location`, `RECORD_AUDIO` for `microphone`), and declare the types and their use in Play Console. Starting without a type throws `MissingForegroundServiceTypeException`; missing prerequisites throw `SecurityException`.

The intent is accountability: every FGS must say what user-visible thing it does, and Play reviews it.

### Q6. Can you start a foreground service from the background?

For apps targeting Android 12+, not in general: `startForegroundService` throws `ForegroundServiceStartNotAllowedException`. Exemptions include a visible app or recent visibility, the user interacting with the app's notification or widget, a high-priority FCM message, an exact alarm firing, some system broadcasts such as `BOOT_COMPLETED` (minus restricted types on Android 15), geofence transitions, companion device apps and apps the user exempted from battery optimisation.

The important follow-up is that being allowed to start is not the same as getting **while-in-use** capability. An FGS started from `BOOT_COMPLETED` or FCM generally cannot use location (without background location permission), camera or microphone, and on Android 17 cannot play audio if the app targets 37. So "start tracking when the device boots" only works with `ACCESS_BACKGROUND_LOCATION`, which needs a strong reason and a Play declaration.

> [!SENIOR]
> When designing a feature that needs an FGS, I ask "which user action starts it?" first. If there is no user action, the answer is usually WorkManager or a high-priority push that shows a notification the user taps, which then legitimately starts the FGS.

### Q7. What are the foreground service timeouts?

Three types have limits. `shortService` (Android 14) has about 3 minutes from `startForeground`; then `onTimeout` is called and the service must stop within a few seconds or the app gets an ANR. For apps targeting Android 15, `dataSync` and `mediaProcessing` each get 6 hours of runtime in any 24-hour period, shared across all of the app's services of that type. When it runs out, `onTimeout(startId, fgsType)` is called; not stopping within a few seconds causes a fatal `RemoteServiceException`, and starting another `dataSync` FGS throws until the user brings the app to the foreground, which resets the budget.

Handling it well means checkpointing progress, implementing `onTimeout` to save and stop, and moving long transfers to user-initiated data transfer jobs or WorkManager, which is the direction Google pushes.

### Q8. How would you implement continuous location tracking for a driver app?

A `location` foreground service, started by the driver's explicit "Go online" or "Start trip" action from a visible screen, so it gets while-in-use location access without needing background location permission. The service collects `FusedLocationProviderClient` updates as a `Flow` in its `lifecycleScope`, writes fixes to Room (the source of truth), and a separate uploader batches them to the server through a socket when connected or WorkManager when not.

Details that matter: `startForeground` immediately in `onStartCommand`; a notification with the trip state and an "Go offline" action; `START_NOT_STICKY` with recovery when the driver reopens the app; adaptive intervals (high accuracy and 2 to 5 seconds while moving on a trip, balanced and slower while idle) for battery; and the location permission check before starting, because Android 14 throws if prerequisites are missing.

If the product needs tracking to resume after a reboot without the driver touching the phone, that requires `ACCESS_BACKGROUND_LOCATION` and a Play policy declaration, which I would push back on unless it is essential.

### Q9. How do bound services communicate, and how do you choose between a local Binder, Messenger and AIDL?

All three return an `IBinder` from `onBind`.

- **Local Binder**: a `Binder` subclass that returns the service object or a controller. Direct method calls, same process only. Simplest for an in-app player controller.
- **Messenger**: wraps a `Handler`. Clients send `Message` objects, which queue on one thread and are processed in order. Works across processes, no concurrency concerns, but untyped (`what`, `arg1`, `Bundle`).
- **AIDL**: generates a typed `Stub` and `Proxy`. Calls across processes run on the service's binder thread pool concurrently, so the implementation must be thread-safe. Supports `oneway` calls and callback interfaces.

I choose local Binder inside one process, Messenger for a small cross-process command protocol, AIDL for a real API used by other apps or another process of the same app (for example an isolated media or sync process).

### Q10. Explain Binder at the level an interviewer expects.

Binder is Android's kernel-level IPC. Each process has a memory region mapped by the Binder driver. A client calls a method on a proxy, which writes the arguments into a `Parcel`; the driver copies that data once into the target process's buffer, wakes one of the target's binder threads, and the stub unmarshals and runs the method. The reply comes back the same way. Normal calls are synchronous: the client thread blocks until the reply. `oneway` calls return immediately and are queued per binder object.

Binder also carries identity: the callee can read `Binder.getCallingUid()` and `getCallingPid()`, which is how system services and your services check permissions. Object references (other binders, file descriptors) can be passed and are reference counted across processes, and `linkToDeath` notifies you when the remote process dies.

Limits worth naming: the 1 MB per-process transaction buffer (`TransactionTooLargeException`), the limited binder thread pool (a slow service can starve other callers), and `DeadObjectException` when the other side has died.

> [!SENIOR]
> Every system call your app makes (`getSystemService` managers, `startActivity`, ContentResolver) is a Binder transaction to another process, usually `system_server` (for `ContentResolver`, the provider's process). That is why doing many small `PackageManager` or `ContentResolver` calls on the main thread shows up in ANR traces as `BinderProxy.transact`: the main thread is blocked waiting for another process.

### Q11. When should you use WorkManager instead of a service?

Whenever the work is deferrable or must be guaranteed across process death and reboots: syncing, uploading logs or photos when on Wi-Fi, periodic refresh, cleanup. WorkManager persists requests in its own database, re-schedules after reboot, applies constraints (network, charging, storage), retries with backoff, and runs on JobScheduler, which respects Doze and App Standby buckets so the system can batch work for battery.

A foreground service is right when the work is ongoing, user-visible and must continue now with the user aware of it: navigation, an active ride, a call, playback, a workout. For user-started large network transfers, Android 14's user-initiated data transfer jobs are better than a `dataSync` FGS, which has a 6-hour budget on Android 15. A long-running worker with `setForeground` is convenient on older versions, but it runs as a foreground service of the type you pass, so a `dataSync` worker spends the same budget.

Plain background services are almost never the answer for new code: they cannot be started from the background since Android 8 and are stopped soon after the app leaves the foreground.

### Q12. What is while-in-use access?

It is a capability attached to a foreground service that lets it use location, camera and microphone as if the app were in the foreground. An FGS gets it when it is started while the app is visible or in response to a user interaction (notification action, widget, media button from an external device). An FGS started from the background through another exemption, such as `BOOT_COMPLETED` or an FCM message, generally does not get it.

Without it, a `location` FGS only receives location if the app holds `ACCESS_BACKGROUND_LOCATION`, and camera or microphone access is denied. Android 17 extends the idea to audio: apps targeting API 37 can only play audio, request focus or change volume from the background if their FGS has while-in-use capability.

### Q13. What changes in Android 17 for background audio, and how do you adapt a podcast app?

For all apps on Android 17, playback, audio focus and volume changes from the background require a visible activity or a non-`shortService` foreground service. Apps targeting 37 also need that service to have while-in-use capability. Failures are silent: silence instead of sound, `AUDIOFOCUS_REQUEST_FAILED`, ignored volume calls.

For a podcast app: use Media3's `MediaSessionService`, which starts the `mediaPlayback` FGS when the user presses play in the app or the media controls and leaves the foreground after a long pause or the end of playback. Do not start playback from a push notification or boot receiver directly; instead show a notification the user taps. Keep the FGS alive through short interruptions (buffering, `AUDIOFOCUS_LOSS_TRANSIENT`) and stop it on `AUDIOFOCUS_LOSS` or end of queue. Add a test pass with `adb shell cmd audio set-enable-hardening throw` to make silent failures loud, and log the result of `requestAudioFocus`.

### Q14. What happens if you call `startForegroundService` but never call `startForeground`?

The documented limit is 5 seconds to call `startForeground`. If it does not, the app gets an ANR and, on recent versions, crashes with `ForegroundServiceDidNotStartInTimeException` (a `RemoteServiceException`). On a cold start the window also has to cover `Application.onCreate` and the service's own `onCreate`, so a slow device or heavy app startup eats into it.

Common causes: doing I/O before calling it, an early `return` in `onStartCommand` for an unexpected intent, or calling `stopSelf()` before `startForeground` (which still crashes on some versions). The fix is to call `startForeground` unconditionally at the top of `onStartCommand` with a simple notification, then decide whether to continue or stop.

### Q15. How do you keep a service's coroutines from leaking?

Give the service a scope bound to its lifecycle. `LifecycleService` provides `lifecycleScope`, cancelled in `onDestroy`. Otherwise create `CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)` in the service and cancel it in `onDestroy`. Never use `GlobalScope`: the work outlives the service, keeps references to it, and nobody can cancel it.

Stop the service when the work completes (`stopSelf(startId)` inside the coroutine) so the scope and the FGS notification do not linger. For work that must finish even if the service is destroyed, the service is the wrong tool: hand it to WorkManager.

### Q16. How do you secure a service that other apps bind to?

Keep it `exported="false"` unless it is meant for other apps. If it is, protect it with a custom permission declared with `android:protectionLevel="signature"` (only apps signed with your certificate can hold it) and set `android:permission` on the service. Inside the binder, check `Binder.getCallingUid()` or call `enforceCallingPermission` per method, because a binder reference can be passed to another app once obtained. Validate every argument as untrusted input, never perform privileged actions based on caller-supplied identities, and avoid returning file descriptors or binders to internal objects without checks.

Also bind with explicit intents only (implicit service intents throw since Android 5.0), and on the client side verify the service's package signature before trusting it, so a malicious app with the same action cannot impersonate it.

### Q17. A crash report shows `ForegroundServiceStartNotAllowedException` from a push handler. How do you fix it properly?

The push handler started an FGS from the background. This is allowed only for **high-priority** FCM messages that result in user-visible notifications, and Android demotes priority for apps that send high-priority messages without showing notifications. So first check whether the message was sent as high priority and whether we post a notification.

The proper fix is usually architectural. If the work is a sync triggered by push, use an expedited `WorkManager` request (`setExpedited`), which runs soon and falls back to normal work when out of quota. If the user must see something ongoing (an incoming call), use the Telecom APIs and a high-priority message. Catching the exception and retrying later hides the bug and still loses the work.

> [!SENIOR]
> I would add a metric for FGS start failures by trigger source and Android version. These restrictions change every year, and a dashboard catches a new platform behaviour in the first week of a rollout instead of through support tickets.

### Q18. Design the upload pipeline for a video app that uploads 2 GB files the user just recorded.

Requirements: the user started it, the user expects progress, it must survive the app going to the background, network changes and process death, and must not drain the battery or violate FGS limits.

- **Mechanism**: on Android 14+, a user-initiated data transfer job, which shows a notification, is not subject to the `dataSync` 6-hour budget and runs with the network constraint. On older versions, a WorkManager `CoroutineWorker` that calls `setForeground(ForegroundInfo(id, notification, FOREGROUND_SERVICE_TYPE_DATA_SYNC))`. A thin abstraction picks the implementation by API level.
- **Protocol**: resumable uploads in chunks (say 8 MB) with server-side offsets, so a kill or network change resumes from the last acknowledged chunk rather than restarting 2 GB.
- **State**: the upload queue lives in Room (file URI, offset, status). The UI observes it as `Flow`. The worker updates progress with `setProgress`.
- **Constraints**: network required; optionally unmetered by user setting; storage not low.
- **Failure handling**: retry with exponential backoff for transient errors, permanent failure states for 4xx responses other than 408 and 429, user-visible retry.
- **Battery**: one upload at a time with a large chunk, no wake locks of our own.

The answer an interviewer wants to hear is that a hand-rolled `dataSync` foreground service is the wrong default since Android 15, and why.

## Problem solving

### Problem 1: Choose the mechanism

For each feature, name the mechanism and the reason: (a) a running app records the route of a run for an hour; (b) the app refreshes its product catalogue every night; (c) a chat app sends a message the user typed while offline; (d) a radio app keeps playing with the screen off; (e) a file manager copies 20 GB to a USB stick after the user taps Copy; (f) a banking app's main process needs a crypto operation implemented in an isolated process.

#### Solution

| Feature | Mechanism | Reason |
| --- | --- | --- |
| (a) Run tracking | `location` FGS (or `health` with sensors) started from the Start button | Ongoing, user-visible, needs while-in-use location |
| (b) Nightly refresh | Periodic WorkManager with network and charging constraints | Deferrable, the system batches it for battery |
| (c) Offline message | Outbox row in Room plus unique WorkManager work with a network constraint | Guaranteed delivery across process death; not visible ongoing work |
| (d) Radio playback | Media3 `MediaSessionService` (`mediaPlayback` FGS) started from Play | Android 17 needs an FGS with while-in-use for background audio |
| (e) Large copy | `dataSync` FGS, or a long-running worker with `setForeground` of that type, started from the tap | User-started, long, must survive backgrounding. A user-initiated data transfer job does not fit: it must declare a network. Checkpoint per file and handle `onTimeout` |
| (f) Isolated crypto | Bound service with AIDL in a separate process (`android:process`, optionally `isolatedProcess`) | Process isolation and a typed IPC surface |

The pattern to say out loud: start from "who started it and does the user see it", then constraints and duration, then the platform limit that applies.

### Problem 2: Spot the bugs

```kotlin
class SyncService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val items = database.loadPending()                       // 1
        GlobalScope.launch {                                     // 2
            items.forEach { api.upload(it) }
        }
        startForeground(1, notification())                       // 3
        return START_STICKY                                      // 4
    }
}

// Called from a FirebaseMessagingService on every data message.
fun onPush(context: Context) {
    context.startForegroundService(Intent(context, SyncService::class.java))   // 5
}
```

#### Solution

1. **Disk I/O on the main thread** before `startForeground`. It risks an ANR and eats into the 5-second window. Move it into the coroutine.
2. **`GlobalScope`**: the upload outlives the service, cannot be cancelled, and the service never calls `stopSelf`, so the FGS notification stays forever. Use a service-owned scope and stop the service when done.
3. **No type** and called late. On Android 14+ (targeting 34) this throws `MissingForegroundServiceTypeException`. Call `ServiceCompat.startForeground` first, with `FOREGROUND_SERVICE_TYPE_DATA_SYNC` and the manifest type and permission.
4. **`START_STICKY`** restarts with a null intent and may not be allowed to start in the background; the sync is not idempotent here. Use `START_NOT_STICKY`.
5. **FGS from push for every data message**: normal-priority messages do not grant the exemption, so this throws `ForegroundServiceStartNotAllowedException` on Android 12+. A sync triggered by push is deferrable: replace the whole service with expedited WorkManager work.

```kotlin
class PushSync : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        WorkManager.getInstance(this).enqueueUniqueWork(
            "sync",
            // KEEP would drop a push that arrives after a running sync already fetched.
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            OneTimeWorkRequestBuilder<SyncWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                .build()
        )
    }
}
```

### Problem 3: A reconnecting AIDL client

Write a client wrapper for `IVaultService` (another app) that binds while a screen is visible, exposes the connection as a `StateFlow`, survives the service process dying, and never blocks the main thread on remote calls.

#### Solution

```kotlin
sealed interface VaultState {
    data object Disconnected : VaultState
    data class Connected(val service: IVaultService) : VaultState
}

class VaultClient(private val context: Context) {

    private val _state = MutableStateFlow<VaultState>(VaultState.Disconnected)
    val state: StateFlow<VaultState> = _state.asStateFlow()

    private var deathRecipient: IBinder.DeathRecipient? = null

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            val recipient = IBinder.DeathRecipient {
                // Called on a binder thread. While still bound, the system rebinds
                // automatically when the service restarts. Ignore a late callback for
                // an old binder if a new connection is already in place.
                _state.update {
                    if (it is VaultState.Connected && it.service.asBinder() === binder) VaultState.Disconnected else it
                }
            }
            try {
                binder.linkToDeath(recipient, 0)
            } catch (e: RemoteException) {      // already dead; wait for the reconnect
                return
            }
            deathRecipient = recipient
            _state.value = VaultState.Connected(IVaultService.Stub.asInterface(binder))
        }

        override fun onServiceDisconnected(name: ComponentName) {
            _state.value = VaultState.Disconnected
        }

        override fun onBindingDied(name: ComponentName) {
            // The binding will never recover (for example the app was updated). Rebind.
            unbind()
            bind()
        }
    }

    fun bind(): Boolean {
        val intent = Intent("com.example.vault.BIND").setPackage("com.example.vault")
        return context.bindService(intent, connection, Context.BIND_AUTO_CREATE)
    }

    fun unbind() {
        (state.value as? VaultState.Connected)?.service?.asBinder()?.let { binder ->
            deathRecipient?.let { binder.unlinkToDeath(it, 0) }
        }
        runCatching { context.unbindService(connection) }
        _state.value = VaultState.Disconnected
    }

    /** Remote calls run off the main thread and map remote failures to results. */
    suspend fun itemCount(): Result<Int> = withContext(Dispatchers.IO) {
        val connected = state.value as? VaultState.Connected
            ?: return@withContext Result.failure(IllegalStateException("Not connected"))
        try {
            Result.success(connected.service.getItemCount())
        } catch (e: RemoteException) {      // includes DeadObjectException
            Result.failure(e)
        } catch (e: SecurityException) {    // the service's permission check rejected us
            Result.failure(e)
        }
    }
}
```

The screen calls `bind()` in `onStart` and `unbind()` in `onStop` (or wraps the client in a `DefaultLifecycleObserver`). `linkToDeath` and `onServiceDisconnected` both mark the state disconnected; while the binding is held with `BIND_AUTO_CREATE`, the system restarts and reconnects the service. `onBindingDied` (API 26+) covers the case where reconnection is impossible. Remote calls run on `Dispatchers.IO` because a synchronous AIDL call blocks the calling thread for as long as the remote method runs. The client's manifest needs a `<queries>` entry for `com.example.vault` (binding to another app's service is subject to package visibility on Android 11+) and the signature permission the service enforces. In production I would also verify the vault app's signing certificate before binding, so a look-alike package cannot answer.

## Recap

- A service changes lifetime and process priority; its callbacks run on the main thread, so move work to coroutines in a service-owned scope.
- Started services run until stopped; bound services live while clients are bound; a started and bound service needs both to end before `onDestroy`.
- `onStartCommand` return values control restart after a kill; prefer `START_NOT_STICKY` with durable state and WorkManager for guarantees.
- Foreground services need a type and its permission (Android 14), cannot start from the background without an exemption (Android 12), and must call `startForeground` within 5 seconds.
- While-in-use capability comes from a user-initiated or visible start; it gates location, camera, microphone and, on Android 17 for apps targeting 37, background audio.
- `shortService` has about 3 minutes; `dataSync` and `mediaProcessing` have 6 hours per 24 hours on Android 15+; implement `onTimeout` and stop within seconds.
- Local Binder for same-process control, Messenger for serial cross-process commands, AIDL for typed concurrent APIs; Binder calls are synchronous, carry caller identity and share a 1 MB buffer.
- Default to WorkManager for deferrable work, user-initiated data transfer jobs for big user-started network transfers, Media3 `MediaSessionService` for playback, and an FGS only for ongoing user-visible work.
