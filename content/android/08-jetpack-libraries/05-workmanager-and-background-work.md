---
title: WorkManager & Background Work
summary: "Android's background execution limits from Doze to Android 17, how to choose between coroutines, WorkManager, foreground services, jobs and alarms, and how WorkManager works inside: JobScheduler, its Room database, constraints, unique and chained work, periodic and expedited work, long-running workers and testing."
level: advanced
tags: [android, kotlin, workmanager, background-work, jobscheduler, doze, coroutines, foreground-service]
checked: 2026-12-23
---

## Overview

A two-star review says: "My 08:00 pill reminder came at 08:35 on Monday. On Tuesday it came when I picked up the phone."

```kotlin
val reminder = PeriodicWorkRequestBuilder<ReminderWorker>(1, TimeUnit.DAYS)
    .setInitialDelay(untilEight)
    .build()
```

The developer cannot reproduce it. On their desk the reminder comes at almost exactly 08:00 every day, because the test phone is plugged into a USB cable. A phone that lies still on a bedside table, unplugged and with the screen off, enters Doze, and WorkManager's jobs wait for the next maintenance window. The next day is counted from the last run, so one late morning also delays the following one. The code does what WorkManager promises: the work runs. A time was never part of the promise.

WorkManager is the Jetpack library for **persistent, deferrable, guaranteed** background work: work that must eventually run even if the user leaves the app, the process dies or the phone reboots. You describe the work (a `Worker` class), its conditions (constraints such as "on unmetered network"), and its policy (unique, chained, periodic, expedited). WorkManager stores that description in its own database and hands it to the platform scheduler, which is `JobScheduler` on every API level WorkManager now supports.

It is not a thread pool and not a way to "keep the app alive", and it does not bypass Doze or standby buckets: the platform's power management is built around work that can wait.

Interviewers ask about it for three reasons. First, a decade of restrictions (Doze, App Standby Buckets, background service limits, FGS start limits, job quotas) has made "just start a service" wrong. Second, WorkManager is the default answer for sync, uploads, outboxes and cleanup, so you are expected to know what survives what and how retries, unique work and periodic work behave. Third, at senior level the question becomes design: pick the right mechanism for each feature, keep work idempotent, observe it in production and test it.

Neighbouring topics own the rest: typed foreground services in depth are in Services & Foreground Services, `CoroutineWorker` as one coroutine scope among many in Coroutines on Android, the outbox pattern in Offline-First & Sync, and battery profiling in Memory, Battery & Network Performance.

## How it works under the hood

### A decade of background limits

Every Android release since 6.0 has narrowed what an app may do when the user is not looking at it. You need the history because legacy code and interview questions are full of patterns that each release broke.

| Version | What changed for background work |
| --- | --- |
| 6.0 (API 23) | **Doze**: when the device is stationary, unplugged and screen off, network access is cut, wake locks ignored, jobs and standard alarms deferred to maintenance windows. **App Standby** for apps not recently used |
| 7.0 (API 24) | "Doze on the go" (lighter Doze while moving). Manifest receivers for `CONNECTIVITY_ACTION` removed for apps targeting 24 |
| 8.0 (API 26) | Background service limits: `startService` from the background throws, started services are stopped shortly after the app leaves the foreground. Most implicit broadcasts can no longer be received by manifest receivers |
| 9 (API 28) | **App Standby Buckets**: Active, Working set, Frequent, Rare, each with job, alarm and network limits |
| 12 (API 31) | **Expedited jobs**. Foreground services cannot be started from the background (with exemptions). **Restricted** bucket. Exact alarms need `SCHEDULE_EXACT_ALARM` |
| 13 (API 33) | Standby buckets no longer limit high-priority FCM. Users can stop apps with an FGS from the Task Manager |
| 14 (API 34) | Mandatory FGS types. **User-initiated data transfer jobs**. `SCHEDULE_EXACT_ALARM` denied by default for most new installs |
| 15 (API 35) | `dataSync` and `mediaProcessing` foreground services limited to 6 hours per 24 hours |
| 16 (API 36) | Job runtime quotas now apply in the Active bucket, to jobs that started while the app was visible and kept running after, and to jobs running alongside a foreground service. New stop reason for abandoned jobs |
| 17 (API 37) | Strict per-device app memory limits, background audio needs an FGS with while-in-use capability (targeting 37). No new job rule, but memory-heavy workers are now more likely to be killed |

The direction is consistent: the system, not the app, decides when background work runs, and it batches work from many apps into windows to keep the radio and CPU asleep the rest of the time. WorkManager exists so that apps express **intent and conditions** and let the system choose the moment.

### Doze and App Standby Buckets

Doze is a device state. When it is active, jobs, syncs and standard alarms wait for a **maintenance window**; windows come less often the longer the device stays idle. Network access is suspended outside the windows. Only high-priority FCM messages, `setAndAllowWhileIdle` / `setExactAndAllowWhileIdle` alarms (rate limited) and foreground services break through.

App Standby Buckets are an **app** state. The system places each app in a bucket from usage (and from OEM heuristics), and the bucket decides how much background time it gets. The table below is from the developer documentation's power limits page; Google states the values are approximate and may change.

| Bucket | Regular jobs | Expedited jobs | Alarms | Network |
| --- | --- | --- | --- | --- |
| Active | Up to 20 min in a rolling 60 min (since Android 16) | Up to 30 min per 24 h | No limit | Unrestricted |
| Working set | Up to 10 min in a rolling 4 h | Up to 15 min per 24 h | 10 per hour | Unrestricted |
| Frequent | Up to 10 min in a rolling 12 h | Up to 10 min per 24 h | 2 per hour | Unrestricted |
| Rare | Up to 10 min in a rolling 24 h | Up to 10 min per 24 h | 1 per hour | Disabled for jobs |
| Restricted | Once per day for up to 10 min | Up to 5 min per 24 h | 1 per day | Disabled for jobs |

Two consequences matter in interviews. First, a device on the charger lifts most of these limits (except for Restricted), which is why "requires charging" work runs so much more reliably. Second, periodic work that you scheduled every 15 minutes runs far less often for an app in the Rare bucket, and nothing in your code can change that. You can test buckets with `adb shell am set-standby-bucket <package> rare`.

### Choosing the mechanism

WorkManager is one option among several. The first question is always **who started the work, does the user notice if it stops, and must it outlive the screen and the process**.

| Mechanism | Survives leaving the screen | Survives process death and reboot | Timing | Use for |
| --- | --- | --- | --- | --- |
| Coroutine in `viewModelScope` | No (cancelled) | No | Now | Loading data for a visible screen |
| Coroutine in an app-scoped `CoroutineScope` | Yes, while the process lives | No | Now | Finishing a short write after the screen closes (best effort) |
| WorkManager | Yes | Yes | When constraints and the system allow | Sync, uploads, outbox, cleanup, prefetch |
| Expedited WorkManager | Yes | Yes | As soon as possible, within quota | Short, user-important work: send a message, apply a purchase |
| Long-running worker (`setForeground`) | Yes | Yes (restarts) | Now, with a notification | Large uploads or exports that run minutes |
| User-initiated data transfer job | Yes | Yes (after a reboot only with `setPersisted(true)`) | Now, with a notification | Big user-started downloads or uploads (Android 14+, JobScheduler directly) |
| Foreground service of a type | Yes | No (restart is not guaranteed) | Now, ongoing | Navigation, calls, workouts, media |
| `AlarmManager` exact alarm | Wakes the app | Must reschedule after reboot | Exact time | Alarm clocks, calendar reminders |

An app-scoped scope is the right tool more often than people think: "save the draft after the user closes the editor" is a few hundred milliseconds of work and does not need persistence. But anything that must happen **eventually** goes to WorkManager, because the process can die one second after the user swipes the app away.

### WorkManager's architecture

```mermaid
flowchart TD
  A["App enqueues WorkRequest"] --> B["WorkManagerImpl"]
  B --> C["WorkDatabase: Room, WorkSpec rows"]
  B --> D["Schedulers"]
  D --> E["GreedyScheduler: in-process, runs when constraints already met"]
  D --> F["SystemJobScheduler: one JobInfo per WorkSpec"]
  F --> G["JobScheduler in system_server"]
  G -->|"constraints met, quota ok"| H["SystemJobService.onStartJob"]
  E --> I["Processor"]
  H --> I
  I --> J["WorkerWrapper: creates Worker via WorkerFactory"]
  J --> K["Worker.doWork or CoroutineWorker.doWork"]
  K --> L["Result written back to WorkDatabase"]
  L --> M["Dependent work unblocked, WorkInfo Flow emits"]
```

The pieces worth naming:

- **WorkDatabase** is a Room database inside the WorkManager library. Every request becomes a `WorkSpec` row with its worker class name, input `Data`, constraints, state, run attempt count, backoff and periodicity. Dependencies, tags and unique names are separate tables. This is why work survives process death: the truth is on disk, not in memory.
- **Schedulers**. On API 23 and above (and WorkManager 2.11 raised `minSdk` to 23, 2.12 to 24), the system scheduler is `SystemJobScheduler`, which translates each `WorkSpec` into a `JobInfo` for `JobScheduler`. The **GreedyScheduler** runs inside your process: if the process is alive and the constraints are already met, it starts the work immediately instead of waiting for the job to fire. Both paths converge on the **Processor**, which makes sure a given work runs only once at a time.
- **SystemJobService** is a `JobService` declared in the library's manifest. When `JobScheduler` decides the job may run, it binds to that service, which tells the Processor to run the work.
- **WorkerWrapper** instantiates your worker through the `WorkerFactory` (default reflection, or Hilt's), calls `startWork()`, and records the result.
- **ForceStopRunnable** runs at initialisation. A force stop cancels all of an app's jobs and alarms; WorkManager detects that it happened and reschedules everything from its database the next time the app process starts. A **RescheduleReceiver** handles reboots and time changes.
- **Initialisation** happens through App Startup (`WorkManagerInitializer`) by default, or on demand if the `Application` implements `Configuration.Provider` and the default initializer is removed.

Because the scheduling backend is `JobScheduler`, everything in the previous sections applies: Doze windows, bucket quotas, the roughly 10-minute execution limit for a regular job, Android 16's quota changes. WorkManager adds persistence, chaining, uniqueness, a coroutine API, testing tools and a single API across versions; it does not add priority.

### Work states

```mermaid
stateDiagram-v2
  [*] --> ENQUEUED: enqueue
  [*] --> BLOCKED: has unfinished prerequisites
  BLOCKED --> ENQUEUED: prerequisites succeeded
  BLOCKED --> FAILED: a prerequisite failed
  BLOCKED --> CANCELLED: a prerequisite was cancelled
  ENQUEUED --> RUNNING: constraints met, scheduler starts it
  RUNNING --> SUCCEEDED: Result.success
  RUNNING --> FAILED: Result.failure
  RUNNING --> ENQUEUED: Result.retry or stopped by system
  RUNNING --> CANCELLED: cancelWorkById or REPLACE
  ENQUEUED --> CANCELLED: cancel
  SUCCEEDED --> [*]
  FAILED --> [*]
  CANCELLED --> [*]
```

`SUCCEEDED`, `FAILED` and `CANCELLED` are terminal (`WorkInfo.State.isFinished`). **Periodic work never reaches a terminal state on its own**: after each run, success or failure, it goes back to `ENQUEUED` for the next period. Only cancellation ends it. That is why a periodic worker returning `Result.failure()` does not stop the schedule, and why observers of periodic work should watch `ENQUEUED` and `RUNNING` rather than wait for `SUCCEEDED`. WorkManager also does not save `outputData` for periodic work (it stays empty), so write results to your own database.

When the system stops a running worker (constraints no longer met, quota exhausted, timeout, app moved to Restricted), the work goes back to `ENQUEUED` and runs again later. That is different from `Result.retry()`, which starts a new **backoff** delay from the current time. The run attempt count does not tell them apart: it goes up every time the worker starts, so system stops use up attempts too. Since WorkManager 2.9, `WorkInfo.stopReason` (and `ListenableWorker.stopReason`) tells you which system stop happened, for example `STOP_REASON_CONSTRAINT_CONNECTIVITY`, `STOP_REASON_QUOTA`, `STOP_REASON_TIMEOUT` or (2.10) `STOP_REASON_FOREGROUND_SERVICE_TIMEOUT`.

### Worker types and threading

| Class | `doWork` signature | Runs on | Stopping |
| --- | --- | --- | --- |
| `Worker` | `fun doWork(): Result` (blocking) | WorkManager's background `Executor` | `onStopped()` is called; you poll `isStopped` |
| `CoroutineWorker` | `suspend fun doWork(): Result` | `Dispatchers.Default` by default, or `Configuration.workerCoroutineContext` (2.10+) | The coroutine is cancelled; suspension points throw `CancellationException` |
| `RxWorker` | `fun createWork(): Single<Result>` | Subscribes on the WorkManager executor by default | The subscription is disposed |
| `ListenableWorker` | `fun startWork(): ListenableFuture<Result>` | Starts on the **main thread** | `onStopped()` |

The default executor allows only a few threads at a time (at most four, depending on the CPU count; since 2.12 they come from `Dispatchers.Default`, before that from its own fixed pool). All `Worker` instances share it, so a blocking `Worker` that waits on the network for minutes occupies a slot others need. `CoroutineWorker` is the default choice in Kotlin: it is cancellation-aware, does not block a thread while waiting for I/O, and composes with suspend APIs from Retrofit and Room. Inside it, use `withContext(Dispatchers.IO)` for blocking calls exactly as anywhere else.

### Constraints

Constraints are conditions JobScheduler checks before starting the work and keeps checking while it runs. If one stops being met, the job is stopped and the worker is cancelled.

| Constraint | Builder method | Notes |
| --- | --- | --- |
| Network type | `setRequiredNetworkType(NetworkType.CONNECTED / UNMETERED / NOT_ROAMING / METERED / TEMPORARILY_UNMETERED)` | `CONNECTED` means validated internet is expected, not that your server is reachable |
| Specific network | `setRequiredNetworkRequest(NetworkRequest, NetworkType)` (2.10+) | Capabilities such as not VPN or a transport; uses the platform `NetworkRequest` on API 28+ |
| Charging | `setRequiresCharging(true)` | Lifts most quota limits; good for heavy maintenance |
| Battery not low | `setRequiresBatteryNotLow(true)` | Device-defined threshold |
| Storage not low | `setRequiresStorageNotLow(true)` | For downloads and caches |
| Device idle | `setRequiresDeviceIdle(true)` (API 23+) | Very deferrable work only; idle may take hours |
| Content URI triggers | `addContentUriTrigger(uri, triggerForDescendants)` (API 24+) | Run when a `ContentProvider` URI changes, such as new photos |

Expedited work accepts only network and storage constraints, and cannot have an initial delay.

### Retries and backoff

`Result.retry()` reschedules the work with the backoff policy set by `setBackoffCriteria(policy, delay)`. The default is **exponential with a 30-second initial delay**. The delay is clamped to at least 10 seconds and at most 5 hours. `runAttemptCount` (on `WorkerParameters` and `WorkInfo`) counts attempts so you can give up after N tries. It is 0 on the first run and also counts runs that the system stopped.

The important design decision is **which failures to retry**. A timeout, a 5xx or a 429 is transient: retry. A 400, a 404 or a deserialisation failure is permanent: `Result.failure()` with output data explaining why, otherwise you burn battery and quota retrying a request that can never succeed. A 401 is neither: refresh the token in the networking layer (Retrofit & OkHttp owns that) and only fail if the refresh token itself is rejected; a refresh that hits a timeout or a 5xx is transient.

### Unique work, tags and ids

Every request has a `UUID` id. Tags (`addTag`) group requests for observation and cancellation. **Unique work** gives a name to a chain so that enqueueing it again resolves a conflict with a policy instead of creating a duplicate.

| Policy | One-time work (`ExistingWorkPolicy`) | Periodic work (`ExistingPeriodicWorkPolicy`) |
| --- | --- | --- |
| Keep the existing | `KEEP`: ignore the new request if unfinished work exists | `KEEP` |
| Replace | `REPLACE`: cancel the existing (and its chain), enqueue the new | `CANCEL_AND_REENQUEUE` (the old `REPLACE` is deprecated) |
| Update in place | Not available for one-time names; use `updateWork(request)` with the same id | `UPDATE` (2.8+): update the spec without cancelling a running worker, keep the id and schedule |
| Append | `APPEND`: new work runs after the existing chain; if it failed, the new work fails too | Not available |
| Append, tolerating failure | `APPEND_OR_REPLACE`: like `APPEND`, but starts a new chain if the existing one failed or was cancelled | Not available |

The classic bug is scheduling periodic sync in `Application.onCreate` with `enqueue()` instead of `enqueueUniquePeriodicWork`: every cold start adds another periodic request, and after a month the app has dozens of identical syncs. With `KEEP` or `UPDATE` the call is idempotent.

### Chaining and input merging

`beginWith(a).then(b).then(c).enqueue()` creates dependencies. A request depending on several parents starts only when all succeed, and its input is built by an `InputMerger` from the parents' outputs: `OverwritingInputMerger` (default: if parents output the same key, one value overwrites the other, and with parallel parents you cannot rely on which) or `ArrayCreatingInputMerger` (values with the same key become arrays). If a parent fails, every dependent is marked `FAILED`; if a parent is cancelled, dependents are `CANCELLED`. Chains cannot include periodic work.

### Periodic work

- Minimum interval is **15 minutes** (`PeriodicWorkRequest.MIN_PERIODIC_INTERVAL_MILLIS`), and the minimum flex window is 5 minutes. Smaller values are raised to the minimum with only a log warning.
- The interval is a **minimum** between runs, not a schedule: with a flex window the work is meant to run near the end of the period, without one at any time in it, and only when constraints and the bucket allow. Over time it drifts.
- `setInitialDelay` delays only the first run. For a "run around 2 am" schedule, compute the initial delay to the next 2 am and use a 24-hour interval, accepting drift; or, since 2.9, use `setNextScheduleTimeOverride(millis)` for precise next-run control, re-setting it each time with `UPDATE`.
- Periodic work cannot be chained, cannot be expedited and never reaches `SUCCEEDED`.

### Expedited work

Expedited work (WorkManager 2.7+, built on Android 12 expedited jobs) is for work the user cares about **now** but that is short: sending a message, applying a just-made purchase, uploading a single photo the user tapped Share on. JobScheduler starts it as soon as possible, ignores most Doze deferral, and the process gets elevated priority while it runs.

The cost is a **quota** per standby bucket (see the table above). When the app is out of quota, the `OutOfQuotaPolicy` decides: `RUN_AS_NON_EXPEDITED_WORK_REQUEST` downgrades it to regular work, `DROP_WORK_REQUEST` drops it. On Android 11 and below there are no expedited jobs, so WorkManager runs the worker inside a **foreground service**: it calls your `getForegroundInfo()` to build the notification, and a `CoroutineWorker` that does not override it throws on those devices. On 12+ WorkManager does not call it for expedited work, so you may skip it only if your `minSdk` is 31 or higher.

### Long-running workers

A regular worker is stopped after about 10 minutes of execution (the JobScheduler limit). For a 2 GB export or upload, call `setForeground(ForegroundInfo(...))` from inside `doWork`. WorkManager then runs the work inside its own `SystemForegroundService`, shows your notification, and the work is no longer bound by the 10-minute job limit. Since Android 14 the `ForegroundInfo` must carry a foreground service type, the library's `SystemForegroundService` must be merged in your manifest with that type, and you must hold `FOREGROUND_SERVICE_<TYPE>`. The FGS rules still apply: starting it from the background needs an exemption, and `dataSync` has a 6-hour daily budget on Android 15+, which surfaces as `STOP_REASON_FOREGROUND_SERVICE_TIMEOUT`.

For large transfers the user started, Android 14's **user-initiated data transfer jobs** (`JobInfo.Builder.setUserInitiated(true)` plus the `RUN_USER_INITIATED_JOBS` permission) are the platform's preferred tool. They are scheduled through `JobScheduler` directly, are not subject to the `dataSync` budget, and must be started while the app is visible.

### Data, progress and observation

`Data` is a small key-value bag of primitives, strings and their arrays, serialised into the WorkSpec row. Its size limit is **10 KB** (`Data.MAX_DATA_BYTES`); exceeding it throws at build time. Pass identifiers (a Room row id, a file path), never payloads. The same applies to output data.

Progress goes through `setProgress(data)` (suspend in `CoroutineWorker`). It is stored separately and is only visible while the work is `RUNNING`.

Observation is through `WorkInfo`: `getWorkInfoByIdFlow(id)`, `getWorkInfosByTagFlow(tag)`, `getWorkInfosForUniqueWorkFlow(name)`, and `getWorkInfosFlow(WorkQuery)` (all since 2.9; LiveData and `ListenableFuture` variants still exist). These flows are backed by Room's invalidation tracker, so they emit after every state change written to the database. Finished work is pruned from the database after a retention period (by default about a day, configurable with `keepResultsForAtLeast`), so do not use WorkInfo as a permanent history.

### Initialisation, configuration and DI

By default WorkManager initialises at app start through App Startup. You customise it by implementing `Configuration.Provider` on the `Application` and removing the default initializer from the manifest. Then WorkManager initialises **on demand** the first time `WorkManager.getInstance(context)` is called. The configuration sets the `WorkerFactory` (Hilt's `HiltWorkerFactory` for constructor injection), the executor, `workerCoroutineContext`, the minimum logging level, the job id range (when the app also uses JobScheduler directly, to avoid id collisions) and, in 2.12, experimental listeners for worker and scheduling events.

A worker class name is persisted in the database. **Renaming or moving a worker class breaks already-enqueued work**: the default factory cannot find the class and the work fails. A custom `WorkerFactory` can map old names to new classes during a migration.

### Recent versions in one table

| Version | Date | What a senior should know |
| --- | --- | --- |
| 2.9 | Nov 2023 | Flow observation APIs, stop reasons, `setNextScheduleTimeOverride`, `CoroutineWorker` moved into `work-runtime` (`work-runtime-ktx` is empty) |
| 2.10 | Oct 2024 | `workerCoroutineContext`, `setRequiredNetworkRequest`, trace tags with worker names in `dumpsys jobscheduler`, FGS timeout stop reason |
| 2.11 | Oct 2025 | `minSdk` 23, remote session timeout for multi-process WorkManager |
| 2.12 | Sep 2026 | `minSdk` 24, experimental `work-analytics` metrics (`WorkMetricsInfoRepository`), experimental worker and scheduling event listeners, worker class name on `WorkInfo`. Run attempt and stop reason counts are in `WorkMetricsInfo`, not `WorkInfo` |

## Code examples

### Dependencies and on-demand initialisation with Hilt

```toml
[versions]
work = "2.12.0"
hilt = "2.61"
androidx-hilt = "1.3.0"

[libraries]
androidx-work-runtime = { module = "androidx.work:work-runtime", version.ref = "work" }
androidx-work-testing = { module = "androidx.work:work-testing", version.ref = "work" }
androidx-hilt-work = { module = "androidx.hilt:hilt-work", version.ref = "androidx-hilt" }
androidx-hilt-compiler = { module = "androidx.hilt:hilt-compiler", version.ref = "androidx-hilt" }
```

The version numbers for Hilt and `androidx.hilt` are examples; take the current ones from their release pages. `work-runtime` now contains `CoroutineWorker` and the Kotlin builders, so `work-runtime-ktx` is no longer needed.

```kotlin
@HiltAndroidApp
class App : Application(), Configuration.Provider {

    @Inject lateinit var workerFactory: HiltWorkerFactory

    // Read lazily by WorkManager the first time getInstance() is called.
    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setWorkerFactory(workerFactory)
            .setMinimumLoggingLevel(if (BuildConfig.DEBUG) Log.DEBUG else Log.ERROR)
            // Run CoroutineWorkers on IO instead of Default (2.10+).
            .setWorkerCoroutineContext(Dispatchers.IO)
            .build()
}
```

```xml
<!-- Remove the default App Startup initializer so WorkManager uses the config above. -->
<provider
    android:name="androidx.startup.InitializationProvider"
    android:authorities="${applicationId}.androidx-startup"
    android:exported="false"
    tools:node="merge">
    <meta-data
        android:name="androidx.work.WorkManagerInitializer"
        android:value="androidx.startup"
        tools:node="remove" />
</provider>
```

If you forget the manifest change, App Startup initialises WorkManager with the default configuration before Hilt injects the factory, and workers with constructor dependencies fail with "Could not create Worker".

### A CoroutineWorker that classifies failures

```kotlin
@HiltWorker
class UploadPhotoWorker @AssistedInject constructor(
    @Assisted appContext: Context,
    @Assisted params: WorkerParameters,
    private val photos: PhotoRepository,   // Room-backed
    private val api: PhotoApi,             // Retrofit
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        // Input carries an id, never the bytes: Data is limited to 10 KB.
        val photoId = inputData.getLong(KEY_PHOTO_ID, -1L)
        if (photoId == -1L) return Result.failure(errorData("missing photo id"))

        val photo = photos.find(photoId)
            ?: return Result.success() // Deleted meanwhile: nothing to do, not an error.

        if (photo.remoteId != null) return Result.success() // Idempotent: already uploaded.

        return try {
            setProgress(workDataOf(KEY_PROGRESS to 0))
            val remote = api.upload(
                idempotencyKey = photo.clientUuid,  // server deduplicates retries
                file = photo.asMultipartBody(),
            )
            photos.markUploaded(photoId, remote.id)
            setProgress(workDataOf(KEY_PROGRESS to 100))
            Result.success(workDataOf(KEY_REMOTE_ID to remote.id))
        } catch (e: CancellationException) {
            throw e // Stopped by the system or cancelled: never swallow.
        } catch (e: IOException) {
            retryOrFail(e) // Network trouble is transient.
        } catch (e: HttpException) {
            when (e.code()) {
                408, 429, in 500..599 -> retryOrFail(e)
                else -> Result.failure(errorData("http ${e.code()}")) // 4xx will not fix itself.
            }
        }
    }

    private fun retryOrFail(e: Exception): Result =
        if (runAttemptCount + 1 < MAX_ATTEMPTS) Result.retry() // 0 on the first run
        else Result.failure(errorData(e.javaClass.simpleName))

    private fun errorData(reason: String) = workDataOf(KEY_ERROR to reason)

    companion object {
        const val KEY_PHOTO_ID = "photo_id"
        const val KEY_PROGRESS = "progress"
        const val KEY_REMOTE_ID = "remote_id"
        const val KEY_ERROR = "error"
        private const val MAX_ATTEMPTS = 8
    }
}
```

The worker is written to be **run more than once**: it re-reads state from the database, exits early when the job is already done, and sends an idempotency key so a request that reached the server before the process died is not duplicated. WorkManager guarantees "at least once", never "exactly once".

### Enqueueing unique work and observing it from a ViewModel

```kotlin
class PhotoUploadScheduler @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    private val workManager = WorkManager.getInstance(context)

    fun enqueue(photoId: Long): UUID {
        val request = OneTimeWorkRequestBuilder<UploadPhotoWorker>()
            .setInputData(workDataOf(UploadPhotoWorker.KEY_PHOTO_ID to photoId))
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .setRequiresStorageNotLow(true)
                    .build()
            )
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .addTag(TAG_UPLOADS)
            .build()

        // One unique name per photo: tapping Upload twice does not upload twice.
        workManager.enqueueUniqueWork("upload-$photoId", ExistingWorkPolicy.KEEP, request)
        // If KEEP found unfinished work, this id was never enqueued: observe by name, not by id.
        return request.id
    }

    fun observe(photoId: Long): Flow<UploadState> =
        workManager.getWorkInfosForUniqueWorkFlow("upload-$photoId")
            .map { infos -> infos.firstOrNull().toUploadState() }

    companion object { const val TAG_UPLOADS = "uploads" }
}

sealed interface UploadState {
    data object Idle : UploadState
    data object Waiting : UploadState              // ENQUEUED or BLOCKED
    data class Running(val percent: Int) : UploadState
    data object Done : UploadState
    data class Failed(val reason: String?) : UploadState
}

private fun WorkInfo?.toUploadState(): UploadState = when (this?.state) {
    null, WorkInfo.State.CANCELLED -> UploadState.Idle
    WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED -> UploadState.Waiting
    WorkInfo.State.RUNNING -> UploadState.Running(progress.getInt(UploadPhotoWorker.KEY_PROGRESS, 0))
    WorkInfo.State.SUCCEEDED -> UploadState.Done
    WorkInfo.State.FAILED -> UploadState.Failed(outputData.getString(UploadPhotoWorker.KEY_ERROR))
}

@HiltViewModel
class PhotoDetailViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val scheduler: PhotoUploadScheduler,
) : ViewModel() {
    private val photoId: Long = checkNotNull(savedStateHandle["photoId"])

    val uploadState: StateFlow<UploadState> = scheduler.observe(photoId)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), UploadState.Idle)

    fun upload() { scheduler.enqueue(photoId) }
}
```

The UI never talks to WorkManager directly and never assumes the upload happens while it is on screen. The database flow (`photos.observe(photoId)`) is usually the better source of truth for "uploaded or not"; WorkInfo adds the transient "waiting for network" and progress states.

### A chain with parallel steps and array merging

```kotlin
fun exportAlbum(albumId: Long, photoIds: List<Long>) {
    val workManager = WorkManager.getInstance(context)

    // One compression request per photo, run in parallel.
    val compressSteps = photoIds.map { id ->
        OneTimeWorkRequestBuilder<CompressWorker>()
            .setInputData(workDataOf("photo_id" to id))
            .build()
    }

    // Each CompressWorker outputs "path"; the merger turns them into a String array.
    val zip = OneTimeWorkRequestBuilder<ZipWorker>()
        .setInputMerger(ArrayCreatingInputMerger::class.java)
        .setInputData(workDataOf("album_id" to albumId)) // merged too: arrives as a LongArray
        .build()

    val upload = OneTimeWorkRequestBuilder<UploadZipWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
        .build()

    workManager
        .beginUniqueWork("export-$albumId", ExistingWorkPolicy.REPLACE, compressSteps)
        .then(zip)      // waits for all compress steps
        .then(upload)   // waits for zip
        .enqueue()
}

class ZipWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    // zipFiles is a plain blocking helper that writes a zip to filesDir and returns its path
    // (not cacheDir: the upload may wait days for Wi-Fi, and the system can clear the cache).
    override suspend fun doWork(): Result {
        val paths = inputData.getStringArray("path") ?: return Result.failure()
        val zipPath = withContext(Dispatchers.IO) { zipFiles(paths.toList()) }
        return Result.success(workDataOf("zip_path" to zipPath))
    }
}
```

If any compress step fails, `zip` and `upload` are marked `FAILED` without running. `REPLACE` means a second export of the same album cancels the first chain, which is what a user who tapped Export again expects. The merged paths are also `Data`, so an album of a hundred or so photos can pass the 10 KB limit: for large albums pass a directory or an album id instead.

### Periodic sync that updates instead of duplicating

```kotlin
object SyncScheduler {
    private const val NAME = "periodic-sync"

    fun schedule(context: Context, intervalHours: Long) {
        val request = PeriodicWorkRequestBuilder<SyncWorker>(
            intervalHours, TimeUnit.HOURS,
            1, TimeUnit.HOURS,           // flex: run in the last hour of each period
        )
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .setRequiresBatteryNotLow(true)
                    .build()
            )
            .build()

        // UPDATE keeps the existing id and schedule and never cancels a running sync.
        WorkManager.getInstance(context)
            .enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.UPDATE, request)
    }
}

class SyncWorker(
    context: Context,
    params: WorkerParameters,
    private val syncRepository: SyncRepository, // injected through a WorkerFactory or Hilt
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        // Periodic work never ends in SUCCEEDED and keeps no outputData: report results in the database.
        return runCatchingNonCancellation { syncRepository.sync() }
            .fold(
                onSuccess = { Result.success() },
                onFailure = { if (runAttemptCount < 3) Result.retry() else Result.failure() },
            )
    }
}

// runCatching swallows CancellationException; this variant rethrows it.
inline fun <T> runCatchingNonCancellation(block: () -> T): kotlin.Result<T> =
    try { kotlin.Result.success(block()) }
    catch (e: CancellationException) { throw e }
    catch (e: Exception) { kotlin.Result.failure(e) }
```

`Result` inside a worker is `ListenableWorker.Result`, which clashes with `kotlin.Result`, hence the qualified name. Retrying a periodic worker applies backoff within the current period; failing it just waits for the next period.

### A long-running worker in a foreground service

```kotlin
class ExportVideoWorker(
    context: Context,
    params: WorkerParameters,
    private val exporter: VideoExporter, // injected; export(uri, onProgress: suspend (Int) -> Unit)
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        // Promote to a foreground service before the heavy part; lifts the ~10 minute job limit.
        setForeground(foregroundInfo(progress = 0))

        val input = inputData.getString("uri") ?: return Result.failure()
        exporter.export(Uri.parse(input)) { percent ->
            setForeground(foregroundInfo(percent))  // updates the same notification
            setProgress(workDataOf("progress" to percent))
        }
        return Result.success()
    }

    // Called by WorkManager for expedited work on Android 11 and below.
    override suspend fun getForegroundInfo(): ForegroundInfo = foregroundInfo(progress = 0)

    private fun foregroundInfo(progress: Int): ForegroundInfo {
        val cancel = WorkManager.getInstance(applicationContext).createCancelPendingIntent(id)
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_EXPORTS)
            .setSmallIcon(R.drawable.ic_export)
            .setContentTitle("Exporting video")
            .setProgress(100, progress, progress == 0)
            .setOngoing(true)
            .addAction(R.drawable.ic_close, "Cancel", cancel)
            .build()
        // This type exists from API 35; on older versions use another declared type, such as dataSync.
        return ForegroundInfo(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING)
    }

    companion object {
        private const val NOTIFICATION_ID = 42
        private const val CHANNEL_EXPORTS = "exports"
    }
}
```

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROCESSING" />

<application>
    <!-- Merge the library's service and declare the type the worker uses. -->
    <service
        android:name="androidx.work.impl.foreground.SystemForegroundService"
        android:foregroundServiceType="mediaProcessing"
        tools:node="merge" />
</application>
```

`mediaProcessing` (like `dataSync`) has a 6-hour daily budget on Android 15+; when the system stops the worker for that reason, `stopReason` is `STOP_REASON_FOREGROUND_SERVICE_TIMEOUT` and the work is rescheduled. Make the export resumable (write chunks, record progress in a database) so the next run does not start from zero.

### Expedited work for a message send

```kotlin
// The message is already in Room as PENDING; the worker sends the conversation's pending rows in order.
fun sendPendingMessages(context: Context, conversationId: Long) {
    val request = OneTimeWorkRequestBuilder<SendMessageWorker>()
        .setInputData(workDataOf("conversation_id" to conversationId))
        // Out of quota: still send, just as regular work.
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        // Only network and storage constraints are allowed with expedited work.
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()

    WorkManager.getInstance(context)
        // One name per conversation, so a later message cannot overtake an earlier one. APPEND, not KEEP:
        // KEEP could drop a message added while the worker is finishing.
        .enqueueUniqueWork("outbox-$conversationId", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
}
```

`SendMessageWorker` must override `getForegroundInfo()`; on Android 11 and below expedited work runs as a foreground service and needs a notification.

### Testing a worker and a schedule

```kotlin
@RunWith(AndroidJUnit4::class) // Robolectric or instrumented
class UploadPhotoWorkerTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val photos = FakePhotoRepository()
    private val api = FakePhotoApi()

    // A factory that builds the worker with fakes instead of Hilt.
    private val factory = object : WorkerFactory() {
        override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters) =
            UploadPhotoWorker(appContext, workerParameters, photos, api)
    }

    @Test
    fun `server error retries, client error fails`() = runTest {
        photos.insert(Photo(id = 1, clientUuid = "abc", remoteId = null))

        api.nextResponseCode = 503
        val worker = TestListenableWorkerBuilder<UploadPhotoWorker>(context)
            .setInputData(workDataOf(UploadPhotoWorker.KEY_PHOTO_ID to 1L))
            .setWorkerFactory(factory)
            .build()
        assertThat(worker.doWork()).isEqualTo(ListenableWorker.Result.retry())

        api.nextResponseCode = 400
        val result = worker.doWork()
        assertThat(result).isInstanceOf(ListenableWorker.Result.Failure::class.java)
    }

    @Test
    fun `unique work with constraints runs once constraints are met`() {
        val config = Configuration.Builder()
            .setExecutor(SynchronousExecutor())
            .setWorkerFactory(factory)
            .build()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, config)
        photos.insertBlocking(Photo(id = 2, clientUuid = "def", remoteId = null))

        val id = PhotoUploadScheduler(context).enqueue(2)
        val workManager = WorkManager.getInstance(context)
        assertThat(workManager.getWorkInfoById(id).get()!!.state).isEqualTo(WorkInfo.State.ENQUEUED)

        // Pretend JobScheduler decided the network is available.
        WorkManagerTestInitHelper.getTestDriver(context)!!.setAllConstraintsMet(id)

        assertThat(workManager.getWorkInfoById(id).get()!!.state).isEqualTo(WorkInfo.State.SUCCEEDED)
    }
}
```

`TestListenableWorkerBuilder` tests `doWork` logic in isolation. The test driver (`setAllConstraintsMet`, `setInitialDelayMet`, `setPeriodDelayMet`) tests the **schedule**: unique names, chains, constraints. Testing owns the wider setup in Robolectric & Integration Tests.

## Pitfalls and interview traps

> [!TRAP]
> **"WorkManager runs my work at the time I ask."** It runs it after the constraints are met and when the system allows, which depends on Doze, the standby bucket and quotas. Periodic intervals are minimums, not a schedule, and drift. For an exact time (an alarm clock, a medication reminder), use `AlarmManager` with the exact alarm permission; for "soon", expedited work.

> [!TRAP]
> **"WorkManager is for anything off the main thread."** Work that belongs to a screen should be a coroutine in `viewModelScope`; it should stop when the user leaves. Enqueueing a worker to load a list costs a database write, a job and process wake-ups, and the result arrives when the user has gone.

> [!TRAP]
> **"Returning `Result.failure()` stops my periodic work."** Periodic work goes back to `ENQUEUED` after every run whatever the result. Only `cancelUniqueWork` (or cancel by id or tag) ends it.

> [!TRAP]
> **"`Result.retry()` and a system stop are the same."** A system stop (constraint lost, quota, timeout) puts the work back in the queue without starting a new backoff delay; `retry()` starts one. Both use up an attempt, because `runAttemptCount` goes up each time the worker starts, so a tight cap can fail work that never had an error. Log `stopReason` to tell them apart in production.

> [!WARNING]
> Calling `enqueue()` for periodic work in `Application.onCreate` adds a new periodic request on every cold start. Always use `enqueueUniquePeriodicWork` with `KEEP` or `UPDATE`. The same applies to one-time work started from screens the user can open twice.

> [!TRAP]
> **"Catch everything in `doWork`."** A `catch (e: Exception)` around suspend calls also catches `CancellationException`, so a worker the system stopped runs its error path: it may mark a row as failed or log a false error, although WorkManager ignores its result and will run the work again. Rethrow cancellation, and do not use plain `runCatching` around suspend calls.

> [!WARNING]
> Renaming, moving or obfuscating a worker class without a keep rule breaks work already in users' databases: the default factory instantiates by the stored class name. WorkManager ships consumer keep rules for `ListenableWorker` subclasses, but a refactor that moves a worker to another package still needs a mapping in a custom `WorkerFactory` for one release.

> [!TRAP]
> **"Expedited work is a free fast lane."** It has a per-bucket quota (as little as 5 minutes per 24 hours in Restricted), accepts only network and storage constraints, cannot be periodic, and on Android 11 and below needs `getForegroundInfo()` because it runs as a foreground service.

> [!WARNING]
> Putting payloads in `Data` fails with `IllegalStateException` once serialised data passes 10 KB. It often works in testing with short strings and fails in production with a long message or a list of ids. Store the payload in Room and pass its id.

> [!TRAP]
> **"WorkManager guarantees exactly-once execution."** It guarantees the work runs at least once and is retried after stops and process death. A worker can be stopped after the server processed the request but before `Result.success()` was recorded. Idempotency keys and state checks at the start of `doWork` are your responsibility.

## Interview questions

### Q1. What is WorkManager, and what problem does it solve?

WorkManager is the Jetpack library for **persistent, deferrable work that must be guaranteed to run** even if the app is closed, the process is killed or the device restarts. You give it a worker class, input data, constraints and a policy; it stores that in its own Room database and schedules it with `JobScheduler`.

The problem it solves is that the platform has made "keep running in the background" impossible for ordinary apps: background services are stopped, Doze defers jobs, standby buckets ration them. WorkManager is the sanctioned way to say "do this eventually, under these conditions", with persistence, retries with backoff, unique work, chaining and a single API across versions. It is not for work tied to a screen (use `viewModelScope`) and not for exact timing (use `AlarmManager`).

### Q2. How do you choose between a coroutine, WorkManager, a foreground service and an alarm?

Ask who started the work, whether the user notices if it stops, and whether it must outlive the process.

| Need | Choice |
| --- | --- |
| Data for a visible screen | Coroutine in `viewModelScope` |
| Must happen eventually, may wait for conditions | WorkManager |
| Short and important to the user right now | Expedited WorkManager |
| Ongoing and visible (navigation, call, workout, playback) | Foreground service of the right type |
| Large transfer the user started | User-initiated data transfer job, or a long-running worker with `setForeground` |
| Exact wall-clock time | `AlarmManager` exact alarm |

In practice most "background" features in a product app are WorkManager; foreground services are for a handful of user-visible, ongoing experiences.

### Q3. What happens under the hood when you call `enqueue`?

The request becomes a `WorkSpec` row in WorkManager's Room database, with dependencies, tags and unique names in related tables. Then WorkManager hands it to its schedulers. `SystemJobScheduler` creates a `JobInfo` with the matching constraints and backoff and schedules it with `JobScheduler`. The in-process `GreedyScheduler` also tracks constraints while the process is alive and can start the work immediately if they are already met.

When `JobScheduler` decides the job may run, it binds `SystemJobService`; the `Processor` makes sure the work runs once, `WorkerWrapper` creates the worker through the `WorkerFactory` and calls `startWork`, and the result is written back to the database, which unblocks dependents and makes the `WorkInfo` flows emit. Because the source of truth is the database, the work survives process death; `ForceStopRunnable` reschedules everything after a force stop, and a reschedule receiver handles reboots.

### Q4. `Worker` or `CoroutineWorker`, and what thread does each run on?

`Worker.doWork()` is blocking and runs on WorkManager's executor, which allows only a few threads at a time. When the system stops it, `onStopped()` is called and you must poll `isStopped`. `CoroutineWorker.doWork()` is a suspend function that runs on `Dispatchers.Default` by default (configurable with `workerCoroutineContext` since 2.10); stopping cancels the coroutine, so suspend calls throw `CancellationException` and cleanup happens naturally in `finally`.

In Kotlin I use `CoroutineWorker` by default: it composes with suspend Retrofit and Room APIs, cancellation is automatic, and it does not hold a pool thread while waiting for I/O. A blocking `Worker` that waits on a slow server occupies one of only a few threads shared by all workers.

### Q5. What do `Result.success`, `failure` and `retry` mean?

`success(output)` marks the work `SUCCEEDED`, stores output data and unblocks dependents. `failure(output)` marks it `FAILED` and fails every dependent in the chain. `retry()` sends it back to `ENQUEUED` with the backoff policy applied (exponential, 30 seconds by default, clamped between 10 seconds and 5 hours). `runAttemptCount` goes up each time the worker starts, so the next run sees a higher number.

The design decision is classification: retry transient errors (I/O, timeouts, 5xx, 429), fail permanent ones (4xx, bad input), cap attempts with `runAttemptCount`, and never catch `CancellationException`. For periodic work, none of these ends the schedule.

> [!SENIOR]
> Say that a system stop is not a retry: no new backoff delay starts and `stopReason` explains it, but the next run still counts as another attempt. In production, log `stopReason` and `runAttemptCount` for failed and long-running work; that is how you find out that uploads are dying on `STOP_REASON_QUOTA` in the Rare bucket rather than on server errors.

### Q6. What constraints are available, and what happens if one stops being met?

Network type (`CONNECTED`, `UNMETERED`, `NOT_ROAMING`, `METERED`, `TEMPORARILY_UNMETERED`) or a specific `NetworkRequest` (2.10+), charging, battery not low, storage not low, device idle, and content URI triggers. They are passed to JobScheduler, which also keeps monitoring them.

If a constraint stops being met while the worker runs, the job is stopped: `onStopped` or coroutine cancellation, then the work goes back to `ENQUEUED` and reruns when the constraint returns. So workers must tolerate being interrupted at any point, ideally resuming from persisted progress. And `CONNECTED` only means the device believes it has internet; your server can still be unreachable, so network errors still need handling.

### Q7. What is unique work, and how do the policies differ?

Unique work gives a name to a request or chain so that enqueueing it again is resolved by a policy instead of creating a duplicate. For one-time work: `KEEP` ignores the new request if unfinished work exists, `REPLACE` cancels the old one and enqueues the new, `APPEND` queues the new work after the existing chain (and fails if that chain failed), `APPEND_OR_REPLACE` appends but starts fresh if the old chain failed. For periodic work: `KEEP`, `UPDATE` (change the spec in place without cancelling a running worker) and `CANCEL_AND_REENQUEUE`.

Choosing is about user intent: "sync now" pressed twice is `KEEP`; "search with new filters" is `REPLACE`; "send these messages in order" is `APPEND_OR_REPLACE` on a per-conversation name; a periodic sync whose settings changed in a release is `UPDATE`.

### Q8. Why is the minimum periodic interval 15 minutes, and how precise is periodic work?

It is a platform decision to protect battery: JobScheduler does not allow periodic jobs more often than every 15 minutes, with a minimum flex of 5 minutes, and WorkManager enforces the same values. The interval is the minimum time between runs; with a flex window the run is meant to fall near the end of the period, and it happens only when constraints and the standby bucket allow. In Rare or Restricted buckets, or in Doze, a "15 minute" job may run a few times a day.

If the product needs fresher data, the answer is a push (FCM) that triggers expedited work, not a shorter interval. If it needs a specific time, `setNextScheduleTimeOverride` (2.9+) improves precision but still respects the system; an exact alarm is the only way to hit a wall-clock time.

### Q9. What is expedited work and what are its limits?

Expedited work (2.7+, on Android 12 expedited jobs) asks JobScheduler to run the work as soon as possible, largely ignoring Doze deferral and giving the process elevated priority. It is meant for short work the user is waiting on: sending a message, confirming a payment.

Its limits: a time quota per standby bucket (up to 30 minutes per 24 hours in Active, down to 5 in Restricted per the documentation), an `OutOfQuotaPolicy` for when the quota is gone (`RUN_AS_NON_EXPEDITED_WORK_REQUEST` or `DROP_WORK_REQUEST`), only network and storage constraints, no periodic expedited work, and on Android 11 and below it runs as a foreground service, so the worker must implement `getForegroundInfo()`. Since Android 16 the quota is enforced even in the Active bucket.

### Q10. How do you run a worker for longer than ten minutes?

Call `setForeground(ForegroundInfo(id, notification, type))` from `doWork`. WorkManager then runs the work inside its `SystemForegroundService` with your notification, and it is no longer stopped at the regular job limit. On Android 14+ you must give a foreground service type, merge the library's `SystemForegroundService` in the manifest with that `foregroundServiceType`, and hold `FOREGROUND_SERVICE_<TYPE>`.

The foreground service rules still apply: starting it from the background needs an FGS exemption, and the `dataSync` and `mediaProcessing` types get 6 hours per 24 hours on Android 15+, after which the work is stopped with `STOP_REASON_FOREGROUND_SERVICE_TIMEOUT`. For large user-started transfers on Android 14+, a user-initiated data transfer job through JobScheduler avoids that budget. In both cases the work should be resumable.

### Q11. How do Doze and App Standby Buckets affect WorkManager?

WorkManager schedules through JobScheduler, so it inherits all of it. In Doze, jobs wait for maintenance windows, which become rarer the longer the device is idle. Buckets ration job runtime: roughly 10 minutes per rolling 4 hours in Working set, per 12 hours in Frequent, per 24 hours in Rare, once a day in Restricted, and since Android 16 even the Active bucket has a runtime quota. Rare and Restricted also disable network for jobs.

Practically: deferrable work is delayed for rarely used apps, charging lifts most limits, and anything user-critical must be triggered by user interaction or a high-priority push rather than a timer. You test with `adb shell am set-standby-bucket` and `adb shell cmd jobscheduler run -f <package> <jobId>` to force a job (on Android 14+ add `-n androidx.work.systemjobscheduler`, the namespace WorkManager uses there).

### Q12. How do you pass data into and out of a worker?

Through `Data`, a key-value map of primitives, strings and their arrays, created with `workDataOf(...)`. It is serialised into the database and limited to 10 KB. Pass ids and paths, not payloads: the worker reads the real data from Room or a file. Output data from `Result.success(data)` is visible in `WorkInfo.outputData` and becomes the input of dependent work through an `InputMerger`.

Progress is separate: `setProgress(data)` updates `WorkInfo.progress`, which is only visible while the work is running. For anything the UI must show after the fact, such as "uploaded at 10:42", write it to your own database; WorkInfo for finished work is pruned after about a day.

### Q13. How do you observe work from the UI?

Use the Flow APIs (2.9+): `getWorkInfoByIdFlow`, `getWorkInfosForUniqueWorkFlow`, `getWorkInfosByTagFlow`, or `getWorkInfosFlow(WorkQuery)`. They are backed by Room's invalidation tracker and emit on every state or progress change. In the ViewModel, map `WorkInfo` to a UI state and expose it with `stateIn(viewModelScope, WhileSubscribed(5_000), initial)`.

Two cautions: prefer unique names or tags over ids stored in memory, because the screen may be recreated after process death and the id lost; and treat WorkInfo as transient status, not the source of truth. "Is this photo uploaded" belongs in the photo row, which the worker updates.

### Q14. How does WorkManager get its dependencies, and how do you use Hilt with it?

WorkManager instantiates workers through a `WorkerFactory`. The default uses reflection with the two-argument constructor `(Context, WorkerParameters)`. For constructor injection with Hilt, annotate the worker with `@HiltWorker` and its constructor with `@AssistedInject` (context and params `@Assisted`), make the `Application` implement `Configuration.Provider` with `HiltWorkerFactory`, and remove `WorkManagerInitializer` from the App Startup provider so WorkManager initialises on demand with that configuration.

Forgetting the manifest change is the classic bug: WorkManager initialises at startup with the default factory and every injected worker fails. In a multi-module app, a `DelegatingWorkerFactory` lets each feature module contribute its own factory.

### Q15. How do you test workers?

Two levels. For the logic of `doWork`, `TestListenableWorkerBuilder<MyWorker>(context)` builds a worker with given input data, run attempt count and factory, and you call `doWork()` directly inside `runTest`, with fakes for repositories and APIs. For scheduling behaviour (constraints, unique policies, chains, periodic), initialise a test WorkManager with `WorkManagerTestInitHelper.initializeTestWorkManager(context, config)` using a `SynchronousExecutor`, enqueue through your real scheduler class, then use the `TestDriver` (`setAllConstraintsMet`, `setInitialDelayMet`, `setPeriodDelayMet`) and assert on `WorkInfo`.

These run on Robolectric or as instrumented tests. On a device, `adb shell dumpsys jobscheduler` (with worker names in trace tags since 2.10) and the Background Task Inspector in Android Studio show what is scheduled and why it has not run.

### Q16. A user says their uploads "never happen" on some phones. How do you investigate?

First, data: log `stopReason`, `runAttemptCount` and final state for upload work, and correlate with standby bucket and device manufacturer in analytics. Typical findings: the app is in Rare or Restricted so jobs run once a day with no network; constraints are too strict (unmetered and charging for a user who is never on Wi-Fi); the worker fails permanently on a 4xx that is being retried forever; or an OEM battery manager kills the app aggressively.

Then fixes in order of leverage: relax constraints to what the feature really needs; make user-triggered uploads expedited, or long-running with a notification; ensure idempotent, resumable uploads so partial runs make progress; and surface state in the UI ("waiting for Wi-Fi", "tap to upload now on mobile data") so the user can choose. Asking users to disable battery optimisation is a last resort and restricted by Play policy to apps whose core function needs it.

> [!SENIOR]
> A senior answer names the measurement first (stop reasons, bucket, OEM, constraint mix), separates platform limits from bugs, and changes the product (visible state, user choice) as well as the code. It also mentions that OEM-specific killing exists and is tracked by the community, without making it the default explanation.

### Q17. Design an outbox for messages sent offline.

The UI writes the message to Room with `status = PENDING` and a client-generated UUID, so it appears immediately. It enqueues unique work per conversation, `enqueueUniqueWork("outbox-$conversationId", APPEND_OR_REPLACE, request)`, expedited with `RUN_AS_NON_EXPEDITED_WORK_REQUEST` and a network constraint. The worker reads **all** pending messages for the conversation in order, sends each with the UUID as an idempotency key, and marks each `SENT` with the server id. Transient errors return `retry()`; a permanent rejection marks that message `FAILED` for the UI to offer "retry or delete" and continues with the rest.

Why this shape: the database is the source of truth, so a crash between send and mark is safe; ordering per conversation comes from the unique chain and reading in order; parallelism across conversations comes from separate names; idempotency keys make at-least-once delivery effectively once. Offline-First & Sync owns the general pattern; WorkManager is the delivery engine.

### Q18. Your team schedules a dozen periodic workers at startup. What would you change?

Twelve periodic jobs each wake the process, open the database and possibly the network on their own schedule, which is bad for battery and for the bucket quota they share. I would first inventory why each exists and how fresh its data must be. Then consolidate: one periodic "maintenance" worker with sensible constraints (charging, battery not low, unmetered for heavy parts) that runs small tasks in sequence; event-driven work instead of polling where a push or a user action can trigger it; one-time work for things that only need to happen after a specific event.

All scheduling goes through `enqueueUniquePeriodicWork` with `UPDATE`, from one place in the codebase, so every worker has an owner and a name. I would add metrics per worker (duration, stop reasons) using `WorkInfo`, or the 2.12 experimental metrics and event listeners where the team is comfortable with opt-in APIs, and review them like any other performance budget.

> [!SENIOR]
> Frame it as a shared resource with a budget: all of the app's background work competes for the same bucket quota, so one greedy worker starves the important ones. Ownership, consolidation and measurement are the lead-level parts of the answer.

## Problem solving

### Problem 1: Spot the bugs

```kotlin
class MainApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val sync = PeriodicWorkRequestBuilder<SyncWorker>(5, TimeUnit.MINUTES).build()
        WorkManager.getInstance(this).enqueue(sync)                              // 1, 2
    }
}

class SyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result = try {
        val items = api.fetchAll()                                                 // 3
        WorkManager.getInstance(applicationContext).enqueue(
            OneTimeWorkRequestBuilder<SaveWorker>()
                .setInputData(workDataOf("items" to Json.encodeToString(items)))   // 4
                .build()
        )
        Result.success()
    } catch (e: Exception) {                                                       // 5
        Result.retry()                                                             // 6
    }
}
```

#### Solution

1. **Not unique**: `enqueue` adds a new periodic request on every cold start. Use `enqueueUniquePeriodicWork("sync", ExistingPeriodicWorkPolicy.KEEP or UPDATE, request)`.
2. **5 minutes is silently raised to 15**, and there are no constraints, so it also tries to run without network. Use a realistic interval and `NetworkType.CONNECTED`, plus battery not low.
3. **`fetchAll` with no paging or delta** inside a worker that may be stopped at any time. Sync incrementally with a stored cursor so a stopped run still makes progress.
4. **Payload in `Data`**: the JSON passes 10 KB quickly and throws. Also the second worker is unnecessary. Write to Room directly in this worker inside a transaction.
5. **`catch (e: Exception)` swallows `CancellationException`**: a stopped worker runs its error path as if the sync had failed. Rethrow cancellation.
6. **Retrying every error forever**, including 4xx and parsing errors. Classify errors and cap attempts with `runAttemptCount`.

Corrected core:

```kotlin
override suspend fun doWork(): Result {
    return try {
        do {
            val delta = api.fetchChanges(since = syncState.cursor()) // bounded page
            db.withTransaction {
                itemDao.upsertAll(delta.items.map { it.toEntity() })
                syncState.save(delta.nextCursor)                     // a stopped run resumes here
            }
        } while (delta.hasMore)
        Result.success()
    } catch (e: CancellationException) {
        throw e
    } catch (e: IOException) {
        if (runAttemptCount < 5) Result.retry() else Result.failure()
    } catch (e: HttpException) {
        val transient = e.code() >= 500 || e.code() == 429
        if (transient && runAttemptCount < 5) Result.retry() else Result.failure()
    }
}
```

Each page is committed together with its cursor, so a run the system stops continues from the last page. Returning `retry()` for "more pages" also works, but it applies backoff and uses up attempts. For very large deltas give the loop a time budget (stop after, say, 5 minutes and let the next periodic run continue).

### Problem 2: Choose the mechanism

For each feature, pick the mechanism and justify it in one line: (a) refresh exchange rates every few hours for an offline cache; (b) upload a 30-second voice note the user just recorded in a chat; (c) back up 4 GB of photos the user selected; (d) remind the user to take medication at 08:00 every day; (e) delete cached files older than 30 days; (f) reload a feed when the user pulls to refresh.

#### Solution

| Feature | Mechanism | Why |
| --- | --- | --- |
| (a) Rates | Unique periodic work, 6 h, network and battery not low | Deferrable, freshness tolerant, batched by the system |
| (b) Voice note | Expedited unique work per conversation (outbox), network constraint | Short, the user is waiting, must survive process death |
| (c) Photo backup | User-initiated data transfer job (Android 14+), or a long-running worker with `setForeground` and a resumable upload | Large, user-started, longer than the job limit, needs a notification |
| (d) Medication | `AlarmManager.setAlarmClock` or `setExactAndAllowWhileIdle` with `SCHEDULE_EXACT_ALARM` granted by the user (`USE_EXACT_ALARM` is reserved by Play policy for apps whose core function is an alarm clock or calendar), rescheduled on boot | Exact wall-clock time; WorkManager cannot guarantee 08:00 |
| (e) Cache cleanup | Unique periodic work, daily, requires charging and device idle | Pure maintenance, run when it costs nothing |
| (f) Pull to refresh | Coroutine in `viewModelScope` | Tied to the visible screen; cancel if the user leaves |

### Problem 3: Ordered, cancellable per-item uploads

A gallery lets users queue photo uploads. Requirements: uploads for the same album must run in the order queued; different albums may upload in parallel; the user can cancel one photo; the UI shows per-photo state after process death. Sketch the scheduling code.

#### Solution

```kotlin
class GalleryUploads @Inject constructor(
    @ApplicationContext context: Context,
    private val dao: UploadDao, // Room table: photoId, albumId, status, workId
) {
    private val workManager = WorkManager.getInstance(context)

    suspend fun queue(albumId: Long, photoId: Long) {
        val request = OneTimeWorkRequestBuilder<UploadPhotoWorker>()
            .setInputData(workDataOf(UploadPhotoWorker.KEY_PHOTO_ID to photoId))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .addTag("photo-$photoId")
            .build()

        dao.insert(UploadRow(photoId, albumId, status = Status.QUEUED, workId = request.id.toString()))

        // Same album: append to its chain, so uploads run in order.
        // APPEND_OR_REPLACE: photos queued after a failed or cancelled one start a new chain.
        workManager.enqueueUniqueWork("album-$albumId", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    suspend fun cancel(photoId: Long) {
        workManager.cancelAllWorkByTag("photo-$photoId")
        dao.updateStatus(photoId, Status.CANCELLED)
    }

    // UI reads Room, which survives process death; the worker updates status as it runs.
    fun observeAlbum(albumId: Long): Flow<List<UploadRow>> = dao.observeAlbum(albumId)
}
```

Trade-offs to state: with plain `APPEND`, cancelling one photo in the middle cancels every photo after it in the chain (dependents of a cancelled work are cancelled), and a failure fails the rest. `APPEND_OR_REPLACE` only helps for work enqueued **after** the failure; work already queued behind a cancelled or failed item is still cancelled or failed with it, so this version does not fully meet the "cancel one photo" requirement. The more robust design is a per-album outbox: one worker per album (unique name `album-$albumId`) reads the pending rows from Room in order, uploads them one by one and skips rows marked cancelled. Cancelling a photo is then only a row update (plus stopping the upload if that photo is in flight), and order is kept. That is what I would pick for a production gallery.

## Recap

- WorkManager is for persistent, deferrable, guaranteed work; it stores requests in its own Room database and schedules them with JobScheduler, so it inherits Doze, standby bucket quotas and the roughly 10-minute job limit.
- Choose by who started the work and whether it must outlive the screen: `viewModelScope` for screens, WorkManager for eventual work, expedited for short urgent work, a typed FGS or user-initiated job for ongoing or large user-visible work, exact alarms for wall-clock times.
- Standby buckets ration runtime (10 minutes per 4, 12 or 24 hours, once a day in Restricted); Android 16 added quotas even in Active and for jobs running alongside an FGS.
- `CoroutineWorker` is the Kotlin default; it runs on `Dispatchers.Default` unless `workerCoroutineContext` says otherwise, and stopping cancels it, so never swallow `CancellationException`.
- Classify failures: retry transient ones with exponential backoff (30 s default) and a cap, fail permanent ones; a system stop is not a retry and `stopReason` tells you why.
- Use unique work everywhere: `KEEP`, `REPLACE`, `APPEND_OR_REPLACE` for one-time, `UPDATE` for periodic; periodic work has a 15-minute minimum, drifts and never reaches `SUCCEEDED`.
- `Data` is capped at 10 KB: pass ids, keep payloads and user-visible status in Room.
- Long-running work calls `setForeground` with a typed `ForegroundInfo` and a merged `SystemForegroundService`; FGS budgets such as 6 hours for `dataSync` still apply.
- Work runs at least once, not exactly once: make workers idempotent and resumable.
- Test logic with `TestListenableWorkerBuilder` and schedules with `WorkManagerTestInitHelper` and the `TestDriver`; debug devices with `dumpsys jobscheduler` and the Background Task Inspector.
