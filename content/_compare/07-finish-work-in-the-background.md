---
title: Finish work in the background
question: How do you finish work after the user leaves the app?
summary: "What iOS and Android really promise after the user leaves, how Flutter and React Native sit on top, and what a force quit stops."
from:
  ios:
    - app-platform/background-execution: "How does `beginBackgroundTask` work, and how long do you get?"
    - app-platform/background-execution: "How do background URL sessions work, and what are their constraints?"
    - app-platform/background-execution: "Why do background tasks not run when you expect?"
  android:
    - jetpack-libraries/workmanager-and-background-work: "How do you choose between a coroutine, WorkManager, a foreground service and an alarm?"
    - android-fundamentals/application-and-process-model: "What is the difference between process death, removing the app from Recents and force stop?"
  flutter:
    - data-networking/offline-first-and-sync: "How do you run sync in the background on iOS and Android from Flutter?"
    - system-design/design-offline-first-field-app: "What can you rely on for background sync on iOS and Android?"
  react-native:
    - concurrency-threading/offloading-work-worklets-and-background-tasks: "How does `expo-background-task` work, and what are its limits?"
    - concurrency-threading/offloading-work-worklets-and-background-tasks: "iOS users say \"offline changes only sync when I open the app\". Is that a bug?"
checked: 2026-12-24
---

First I save the work, so that nothing is lost if the process dies in the next second. Then I ask what kind of work it is: a few seconds to finish, something that can wait, or a large transfer. Each has its own tool. Android promises to run saved work at some point. iOS promises very little, so the next launch must always be able to finish the job.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| A few more seconds | `beginBackgroundTask`, roughly 30 seconds | Expedited work in WorkManager | One-off task: a grace period on iOS, WorkManager on Android | Native code. No JavaScript API in core |
| Work that can wait | `BGTaskScheduler`. iOS decides when, maybe never | WorkManager. Saved, survives reboot, runs when conditions allow | `workmanager` plugin, with each system's own rules | `expo-background-task`, repeating, at least 15 minutes apart |
| A large transfer | Background `URLSession`, in a system process | User-initiated data transfer job, or a foreground worker | A plugin that uses the native transfer | A library that uses the native transfer |
| Where my code runs | In the app, launched without UI if needed | In the app process, without an activity | A headless engine, except one-off tasks on iOS | A JavaScript task with no screen |
| The user swipes the app away | Force quit: transfers cancelled, background launches blocked | Scheduled work stays. Only force stop cancels it | Stopped on iOS, still scheduled on Android | Stopped on iOS, still scheduled on most Android phones |
| When you get it wrong | Data waits for the next launch, without an error | Work stopped after about 10 minutes, or a service crash | A one-off task that Android would retry is lost on iOS | A task defined inside a component isn't found when there is no UI |

## iOS

To let a short request finish, I call `beginBackgroundTask` before I start it, and end it on every path. The time is not documented, so I use it for nothing longer. For later, I ask for a refresh task. For files, I use a background `URLSession`: the system does the transfer and wakes my app at the end.

```swift
@main
struct NotesApp: App {
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup { NotesView() }
            .onChange(of: phase) { if phase == .background { scheduleSync() } }
            .backgroundTask(.appRefresh("notes.sync")) { await flushOutbox() }
    }
}

nonisolated func scheduleSync() {
    let request = BGAppRefreshTaskRequest(identifier: "notes.sync")
    try? BGTaskScheduler.shared.submit(request)   // iOS 27: submitTaskRequest
}
```

A refresh task gets about 30 seconds. A processing task gets minutes, but only while the device is idle. Since iOS 26, a `BGContinuedProcessingTask` can continue a long job that the user started, with visible progress. The trap is "background URLSession always finishes". If the user force quits the app, iOS cancels the transfers and blocks background launches until the user opens the app again. Apple says there are exceptions but doesn't document them, so I never count on one.

## Android

If the work must happen, it goes to WorkManager. The request is stored in a database, so it survives process death and reboot.

```kotlin
class OutboxWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {
    override suspend fun doWork(): Result =
        if (flushOutbox()) Result.success() else Result.retry()
}

fun scheduleSync(context: Context) {
    val online = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED).build()
    val request = OneTimeWorkRequestBuilder<OutboxWorker>()
        .setConstraints(online).build()
    WorkManager.getInstance(context)
        .enqueueUniqueWork("outbox", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
}
```

It promises that the work runs, not when. It can also run twice, so it must be safe to repeat. The trap is a foreground service for everything. It is for work the user can see, such as navigation. It needs a type and a notification, normally can't start from the background, and `dataSync` is limited to 6 hours a day. Swiping the app away doesn't cancel scheduled work. Force stop does, until the user opens the app again.

## Flutter

The `workmanager` plugin starts my Dart function in a headless engine. That is a new isolate, so it opens its own database and client.

```dart
const syncId = 'com.example.app.sync'; // also in Info.plist
final online = Constraints(networkType: NetworkType.connected);

@pragma('vm:entry-point')
void backgroundMain() => Workmanager().executeTask((task, input) async {
      final sync = await openOutboxSync(); // nothing from the UI exists here
      return sync.flush(); // false: Android retries, iOS doesn't
    });

// After Workmanager().initialize(backgroundMain) in main().
Future<void> scheduleSync() => Platform.isIOS
    ? Workmanager().registerProcessingTask(syncId, syncId, constraints: online)
    : Workmanager().registerOneOffTask(syncId, syncId,
        constraints: online, existingWorkPolicy: ExistingWorkPolicy.append);
```

The trap is to think that one method means one behaviour. `registerOneOffTask` is saved work on Android. On iOS it starts at once, normally in the engine that is already running, inside a `beginBackgroundTask` period. It isn't scheduled, ignores the network constraint, and is gone if the app dies. For later work on iOS I register a processing or periodic task, and iOS still decides when.

## React Native

When iOS suspends the app, the JS thread stops too. `expo-background-task` runs a JavaScript task through WorkManager on Android and a processing task on iOS.

```typescript
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

const SYNC = 'outbox-sync';

TaskManager.defineTask(SYNC, async () => {   // module scope: there may be no UI
  try {
    await flushOutbox();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export const scheduleSync = () =>
  BackgroundTask.registerTaskAsync(SYNC, { minimumInterval: 15 });
```

The interval is a minimum. On iOS a run needs network and an idle device, and it may come at night. For a few more seconds, or for uploads, I use native code. The trap is headless JS as the answer for both platforms. It exists only on Android, needs a native service to start it, and that service follows the same background limits. By default it also crashes if it runs while the app is in the foreground.

## Changing platform

- **From Android to iOS:** swiping the app away is a force quit. It stops far more than removing an app from Recents, and no API lets you override it.
- **From iOS to Android:** you can rely on scheduled work, but not on its time. Test with battery saving on, and on phones whose maker treats a swipe as a force stop.
- **From native to Flutter:** the background isolate has no providers, no session in memory and no open database. Build the sync code so that it can start from nothing.
- **From native to React Native:** the JavaScript runtime has to start inside the time limit. Keep the task short, and leave large transfers to native code.

## What a lead adds

I correct the requirement before I choose an API. "Sync every five minutes in the background" can't be promised on either system, so I agree on "saved at once, sent when possible, and always sent on the next launch". Then I show unsent work in the UI, and measure the time from edit to server on each platform, so that we know what background work really gives us.
