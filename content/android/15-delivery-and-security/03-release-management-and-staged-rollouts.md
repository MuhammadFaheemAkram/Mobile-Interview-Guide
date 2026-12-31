---
title: Release Management & Staged Rollouts
summary: "How Android releases reach users safely: Play testing tracks and review, staged and country rollouts, halting releases, monitoring vitals during a rollout, feature flags and remote config, in-app updates and in-app review, release trains, hotfixes and Play policy compliance."
level: senior
tags: [android, kotlin, release-management, staged-rollout, google-play, feature-flags, remote-config, in-app-updates, in-app-review, release-train, vitals]
checked: 2026-12-23
---

## Overview

Shipping a mobile release is not like deploying a server. Once a binary is on a phone, you cannot replace it: users update when they choose, some never do, and every version you ever shipped is still running somewhere. That changes the whole approach to risk. A mobile team limits **how many users** get a new binary at first (staged rollouts), separates **shipping code** from **turning features on** (feature flags and remote config), keeps a way to **stop** a release (halting, kill switches) and a way to **push users forward** (in-app updates and a minimum supported version).

Interviewers at senior and lead level use this topic to test judgement under pressure: how you structure a release train for many teams, what you watch during a rollout and what thresholds make you halt, how you handle a crash that appears at 20%, how you avoid policy rejections on release day, and how you keep the process boring. A strong answer mixes Play mechanics (tracks, rollouts, halting, the Play Developer API) with engineering practice (flags, monitoring, ownership).

This page covers Play tracks and review, staged and country rollouts, halting, rollout monitoring, feature flags and remote config, in-app updates, in-app review, release trains, hotfixes and policy compliance. Signing, App Bundles & Play Delivery owns version codes and bundles; CI/CD Pipelines owns how builds get to Play; Observability, Crash Reporting & Vitals owns crash and ANR tooling in depth.

## How it works under the hood

### Play tracks

A **track** is a channel of releases with its own audience. A version code is uploaded once and then promoted between tracks.

| Track | Audience | Review | Typical use |
| --- | --- | --- | --- |
| Internal testing | Up to 100 testers by email list | Builds are available to testers quickly after upload | Every build from `main` or a release branch, QA, dogfooding |
| Closed testing | Email lists or Google Groups; you can create several closed tracks | Reviewed | Release candidates for employees, beta programmes, partners, the testing requirement for new personal accounts |
| Open testing | Anyone can join from the store listing; the number of testers can be capped | Reviewed | Public beta, early adopters, large-scale validation |
| Production | Everyone in the selected countries | Reviewed | The real release, usually as a staged rollout |

Wear OS, Android TV, Android Automotive OS and Android XR have dedicated form factor tracks, so a release can go to phones without going to TVs.

```mermaid
flowchart LR
  A["CI uploads AAB, versionCode 51200007"] --> B["Internal track: QA and dogfood"]
  B -->|"promote same versionCode"| C["Closed track: employees and beta group"]
  C -->|"promote"| D["Open track: public beta, optional"]
  D -->|"promote"| E["Production: staged rollout 1 percent"]
  E --> F["5 percent"]
  F --> G["20 percent"]
  G --> H["50 percent"]
  H --> I["100 percent"]
```

**Review.** Releases to closed, open and production tracks go through Google Play's app review. Review time varies: often hours, sometimes several days, and longer for new apps, new developer accounts or apps that request sensitive permissions. Build that uncertainty into the train schedule. **Managed publishing** holds approved changes until you press Publish, so review can finish on Wednesday while the release still goes out on your chosen day; it is also how teams line up a release with a marketing launch.

**Pre-launch report.** For builds uploaded to testing tracks, Play runs an automated crawler on a set of real devices and reports crashes, ANRs, accessibility issues, security vulnerabilities and screenshots. It is free signal and worth reading on every release candidate, though it does not replace your own tests.

**New personal developer accounts** (created after 13 November 2023) must run a closed test with at least 12 testers opted in for the last 14 days before they can apply for production access. Organisation accounts are not subject to this.

### Staged rollouts

A staged rollout releases a production update to a **percentage of users**, chosen at random from new and existing users. You raise the percentage manually; it never increases by itself. Users are not told they are in a rollout.

| Fact | Consequence |
| --- | --- |
| Only for updates, not the first release of an app | The very first launch is all or nothing (pre-registration aside) |
| Users are chosen at random per release | A rollout is a fair sample, but early cohorts are small and noisy |
| A new rollout started before the previous one finished reuses the same group, depending on the percentage | Hotfixes at the same percentage reach the same users who had the broken build |
| Halting stops new users from getting the release | Users who already updated stay on it; they need a new version |
| Resuming a halted rollout targets the same set of users | Resume only if the same bundle is safe |
| Country targeting is possible for production releases | Roll out to one market first; countries cannot be removed once the rollout has started |
| Some users in the percentage receive the update later than others | Auto-update timing (Wi-Fi, charging, idle) spreads arrival over days |

**Halting a fully rolled-out release.** Play Console can also halt a release that is at 100%. New and existing users can then no longer install or update to it, and the **previous fully rolled-out release automatically takes its place** for new installs and for users who have not updated. It works on every track except internal testing, from the console, the mobile app and the Publishing API. It cannot be used for the first release on a track (there is nothing to fall back to), a previous release with a policy violation cannot be restored this way, and it helps less the longer the bad release has been live. A halted release can be resumed later at any percentage.

The rule that does not change: **a device never downgrades**. Users who already have the bad version code keep it until a higher version code arrives. Halting protects everyone else; a fix protects them.

```mermaid
stateDiagram-v2
  state "Staged rollout in progress" as InProgress
  state "Halted" as Halted
  state "Fully rolled out" as Complete
  state "Superseded by a newer release" as Superseded
  [*] --> InProgress: Promote to production at 1 percent
  InProgress --> InProgress: Increase percentage
  InProgress --> Halted: Halt, metrics regress
  Halted --> InProgress: Resume, same users first
  InProgress --> Complete: Raise to 100 percent
  Complete --> Halted: Halt a fully rolled-out release
  Halted --> Superseded: Ship fix with higher versionCode
  InProgress --> Superseded: Newer release rolls out
  Complete --> Superseded: Newer release rolls out
```

### Monitoring a rollout

Watch the new version against the previous one, not against absolute numbers.

| Signal | Source | What a regression looks like |
| --- | --- | --- |
| User-perceived crash rate | Play Console Android vitals, crash reporter | Higher than the previous version at the same age; Play's bad behaviour threshold is 1.09% overall and 8% on any single device model |
| User-perceived ANR rate | Android vitals | Higher than the previous version; Play's threshold is 0.47% overall and 8% per device model |
| Crash-free users and sessions | Crashlytics or another crash reporter | New crash clusters only in the new version code |
| New issues | Crash reporter "new in this version" view | Any new crash in a critical flow, whatever its volume |
| Business and flow metrics | Analytics: login success, checkout conversion, ride requests | A drop in a funnel step with no crash at all (the worst regressions are silent) |
| Backend health by app version | API gateway metrics tagged with the app version header | Error rates or latency only for the new client |
| Reviews and support tickets | Play Console reviews, support tooling | Spikes in one-star reviews mentioning the same feature |

Play Console's release-level views compare a release's vitals with previous releases, and the **Play Developer Reporting API** exposes vitals metrics programmatically, which is what an automated rollout gate reads. Vitals thresholds are measured over a 28-day window, so they matter for store visibility over weeks; during the first days of a rollout, your crash reporter and backend metrics react much faster.

> [!SENIOR]
> Early rollout data is biased, not just small. The first users to update are disproportionately on Wi-Fi, charging, on newer devices and frequent users. A clean 1% does not prove the release is safe on low-memory devices in markets with metered data. I hold at each step long enough to include a full daily cycle and check device and country breakdowns, not only totals.

A typical schedule, with explicit gates:

| Step | Hold | Gate to continue |
| --- | --- | --- |
| Internal and closed tracks | 1 to 3 days | QA sign-off, no new crash clusters from employees, pre-launch report reviewed |
| Production 1% | 24 hours | Crash and ANR rate not worse than the previous version at the same age, no new top crash, key funnels steady |
| 5% | 24 hours | Same, plus device-model breakdown |
| 20% | 24 to 48 hours | Same, plus backend error rate by version |
| 50% | 24 hours | Same |
| 100% | Ongoing | Vitals over the next week |

For a large app, 1% is a lot of people, which is the point: enough data to see a 1-in-10,000 crash, few enough users to fix it cheaply. For a small app, early percentages may give almost no data, so start higher or rely more on testing tracks.

### Feature flags and remote config

Staged rollouts control **which binary** users have. Feature flags control **what that binary does**. Together they separate deploy (shipping code) from release (exposing a feature).

| Flag type | Lifetime | Example | Owner |
| --- | --- | --- | --- |
| Release toggle | Weeks, removed after launch | `new_checkout_enabled` hides an unfinished flow on `main` | Feature team |
| Experiment | Weeks | A/B test of two onboarding variants | Product and data |
| Operational kill switch | Permanent | `disable_live_tracking` if the backend is overloaded | On-call and platform |
| Permission or entitlement | Permanent | Premium-only features | Product |
| Remote configuration value | Permanent | Polling interval, retry limits, a minimum supported version | Platform |

How client-side evaluation works with a typical remote config service (Firebase Remote Config, an in-house service or a third-party flag provider):

1. The app ships **in-code defaults** for every flag, so it works offline and on first launch.
2. On start or on a schedule, it **fetches** values for its context (app version, country, user segment), subject to throttling. Firebase Remote Config's default minimum fetch interval is 12 hours, which teams lower for development builds and sometimes for production.
3. Fetched values are **activated** at a safe moment, usually the next cold start or a screen boundary, so a feature does not change under the user's finger. Real-time update listeners can push changes for kill switches.
4. Values are **cached** on disk, so a second launch uses the last known values even offline.

Flags only work as a safety net if the code path behind them was tested both ways, and if they are cleaned up. A release toggle that lives for two years is a second, untested app inside the first.

> [!WARNING]
> A kill switch is only useful if it was in the binary before the incident. Teams that rely on flags add kill switches to every risky feature as part of the definition of done, not after the first outage. Equally, a flag read once in `Application.onCreate` and cached in a singleton cannot be flipped without a restart; decide per flag whether that is acceptable.

### In-app updates

The Play In-App Updates library (`com.google.android.play:app-update`, with `app-update-ktx`) lets an app prompt users to update from inside the app. It works for apps installed from Google Play on Android 5.0 and later, on phones, tablets and ChromeOS devices, and not for apps that use APK expansion files.

| | Flexible | Immediate |
| --- | --- | --- |
| UX | Background download while the user keeps using the app; the app asks for a restart when the download completes | Full-screen Play UI; the user must update and the app restarts |
| App's job | Listen to install state, show progress, call `completeUpdate()` when `DOWNLOADED` | Resume the flow in `onResume` if the update is `DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS` |
| Use for | Recommended updates, new features | Critical fixes, security issues, incompatible API changes |

Two signals let the app decide which to use:

- **Update priority**, an integer from 0 to 5 set per release through the Play Developer API (`inAppUpdatePriority` on the track release) and read with `AppUpdateInfo.updatePriority()`, which takes into account every version between the installed and the available one, on any track. It cannot be set in the Play Console UI, and it cannot be changed after the release is created.
- **Client version staleness**, `AppUpdateInfo.clientVersionStalenessDays()`: days since the device learned about the update.

A common policy: priority 4 or 5 means immediate; priority 2 or 3 means flexible, escalating to immediate after a number of stale days; 0 or 1 means flexible at most once in a while, or nothing.

In-app updates are a nudge, not an enforcement mechanism: users can decline a flexible update, apps installed from other sources cannot use the flow, and a device may not get the new version yet if the release is still in staged rollout. For hard requirements (an API version the backend no longer supports), the app also needs a **minimum supported version** check from your own backend or remote config that blocks with an "update required" screen.

### In-app review

The Play In-App Review API shows the Play rating and review card inside the app without sending the user to the store.

```mermaid
sequenceDiagram
  participant App as App
  participant RM as ReviewManager
  participant Play as PlayStore
  App->>RM: requestReviewFlow, ahead of time
  RM->>Play: Ask for a ReviewInfo
  Play-->>RM: ReviewInfo, valid for a limited time
  Note over App: User finishes a meaningful task
  App->>RM: launchReviewFlow with activity and ReviewInfo
  RM->>Play: Show card if quota allows
  Play-->>App: Flow finished, no result about whether a review was left
  App->>App: Continue the normal flow
```

Rules that shape the integration:

- Play enforces a **quota** on how often the card is shown to a user, and does not disclose it. Calling the API does not guarantee the card appears.
- The completion callback does not say whether the user rated or even saw the card. Never branch on it.
- Do not trigger it from a "Rate us" button: the card may not show, and the button then appears broken. For an explicit button, open the store listing instead.
- Do not ask any question before or around the prompt, such as "Do you like the app?", and do not alter the card. Play's guidelines forbid gating the prompt on the user's opinion.
- Ask after a positive, completed moment (a delivered order, a finished lesson), not on launch or in the middle of a task.

### Release trains

A **release train** ships on a fixed schedule: a branch is cut on a known day, whatever is merged (and flagged on) goes, and anything not ready waits for the next train. The schedule, not the features, decides the date.

```mermaid
flowchart LR
  A["Monday week 1: cut release branch"] --> B["Monday to Wednesday: QA on internal and closed tracks"]
  B --> C["Wednesday: go or no-go, promote to production"]
  C --> D["Thursday onwards: staged rollout with gates"]
  D --> E["Monday week 2: 100 percent if healthy, next cut"]
```

Roles and rules on a healthy train:

- A rotating **release manager** (or captain) owns the cut, the go or no-go, promotion, rollout steps and halts, with a written checklist and a dashboard.
- **Feature teams own their metrics** during rollout and are on call for their features.
- **Cherry-pick policy**: only fixes for release blockers go to the release branch, and they land on `main` first. Nothing new joins a train after the cut.
- **Flags, not branches**: incomplete features ship dark; turning them on is a separate, monitored decision.
- **Communication**: a release channel with the schedule, the build, the rollout percentage and decisions; release notes owned by product.

The cadence for most large Android apps is weekly or every two weeks. Shorter cadences make each release smaller and missing a train cheap; longer cadences reduce review and QA overhead. The overlap is normal: while train N is rolling out, train N+1 is in QA, so the hotfix process must handle two live branches.

### Hotfix process

```mermaid
flowchart TD
  A["Alert: crash or funnel drop in new version"] --> B["Triage: severity, scope, which versions"]
  B --> C["Server-side or flag mitigation possible?"]
  C -->|"yes"| D["Flip kill switch or change config, monitor"]
  C -->|"no"| E["Halt the rollout in Play Console"]
  D --> F["Root cause and fix on main"]
  E --> F
  F --> G["Cherry-pick to release branch, bump patch, higher versionCode"]
  G --> H["Internal QA, then production at the same percentage"]
  H --> I["Accelerated but still staged rollout"]
  I --> J["Postmortem and checklist update"]
```

Key decisions in order: **mitigate first** (kill switch, server change, halt), then **fix** on `main` and cherry-pick, then **ship** a patch version with a higher version code through the same tracks with shorter holds. The patch should be minimal: a hotfix that also carries unrelated changes is how one incident becomes two. If the bad release was only at 5%, starting the fix at 5% reaches the same users first, which is exactly who needs it.

### Play policy compliance

Release day is a bad time to discover a policy problem, because review can reject or a policy deadline can block updates. The recurring items:

| Area | What Play expects |
| --- | --- |
| Target API level | New apps and updates target API 36 since 31 August 2026 (phones and tablets); existing apps below API 35 lose new users on newer devices |
| Data safety section | Accurate declaration of data collected and shared, including by SDKs; must change when behaviour changes |
| Sensitive permissions | Declarations and justification for SMS and Call Log, all files access, background location, exact alarms and others; the photo and video permissions policy favours the system photo picker |
| Foreground service types | Apps targeting Android 14 or higher declare each foreground service type they use, with a justification in Play Console |
| Account deletion | Apps that let users create an account must offer account deletion in the app and through a web link |
| Developer verification | Since 30 September 2026, certified devices in Brazil, Indonesia, Singapore and Thailand require apps installed from participating stores to come from verified developers; the global rollout continues in 2027 (Play handles registration for Play apps) |
| Families, health, financial features | Extra declarations and requirements when they apply |
| Policy status and inbox | Warnings with deadlines; missing one can block updates or remove the app |

Play Console's **pre-review checks** flag some problems (missing declarations, policy issues) when you create a release, before review starts. A senior engineer turns policy into a calendar: an owner watches the policy inbox, deadlines go into the roadmap, and every release checklist includes "declarations still accurate for what this release does".

## Code examples

### Automated rollout with the Play Developer API

```kotlin
// A small JVM tool (a Gradle task or a script run by CI) that moves a production rollout
// forward one step, or halts it, through the Android Publisher API.
// Dependency: com.google.apis:google-api-services-androidpublisher
import com.google.api.services.androidpublisher.AndroidPublisher
import com.google.api.services.androidpublisher.model.Track
import com.google.api.services.androidpublisher.model.TrackRelease

class PlayRollout(
    private val publisher: AndroidPublisher,
    private val packageName: String,
) {
    /** Sets the production release for [versionCode] to [fraction] (0.0 < fraction < 1.0). */
    fun setFraction(versionCode: Long, fraction: Double) {
        require(fraction > 0.0 && fraction < 1.0) { "Use complete() for 100 percent" }
        updateProduction(
            TrackRelease()
                .setVersionCodes(listOf(versionCode))
                .setStatus("inProgress")
                .setUserFraction(fraction),
        )
    }

    fun complete(versionCode: Long) = updateProduction(
        TrackRelease().setVersionCodes(listOf(versionCode)).setStatus("completed"),
    )

    fun halt(versionCode: Long) = updateProduction(
        TrackRelease().setVersionCodes(listOf(versionCode)).setStatus("halted"),
    )

    private fun updateProduction(release: TrackRelease) {
        val edits = publisher.edits()
        val editId = edits.insert(packageName, null).execute().id
        try {
            // Read the current track first: the new object would otherwise drop the release's
            // name, notes, update priority and country targeting.
            val current = edits.tracks().get(packageName, editId, "production").execute()
            val existing = current.releases.orEmpty()
                .firstOrNull { it.versionCodes.orEmpty().containsAll(release.versionCodes) }
            release.setName(existing?.name)
            release.setReleaseNotes(existing?.releaseNotes)
            release.setInAppUpdatePriority(existing?.inAppUpdatePriority)
            if (release.status == "inProgress") release.setCountryTargeting(existing?.countryTargeting)

            edits.tracks()
                .update(packageName, editId, "production", Track().setReleases(listOf(release)))
                .execute()
            edits.commit(packageName, editId).execute()
        } catch (e: Exception) {
            // Nothing goes live without a commit; delete the abandoned edit instead of letting it expire.
            runCatching { edits.delete(packageName, editId).execute() }
            throw e
        }
    }
}
```

```kotlin
// The gate: decide the next step from health data. The metric source is an interface so
// the rule is testable and can read the crash reporter, the Play Developer Reporting API
// or backend dashboards.
data class VersionHealth(
    val crashFreeUsers: Double,      // 0.0 to 1.0
    val anrRate: Double,             // user-perceived ANR rate, 0.0 to 1.0
    val newTopCrash: Boolean,        // a crash cluster that exists only in this version
    val sessions: Long,
)

interface HealthSource {
    fun health(versionCode: Long): VersionHealth
}

sealed interface RolloutDecision {
    data class Advance(val toFraction: Double) : RolloutDecision
    data object Hold : RolloutDecision
    data class Halt(val reason: String) : RolloutDecision
}

class RolloutGate(
    private val steps: List<Double> = listOf(0.01, 0.05, 0.20, 0.50, 1.0),
    private val minSessions: Long = 20_000,
    private val crashTolerance: Double = 0.002,   // example: at most 0.2 points worse
) {
    fun decide(current: Double, candidate: VersionHealth, previous: VersionHealth): RolloutDecision {
        if (candidate.newTopCrash) return RolloutDecision.Halt("New top crash only in this version")
        // Rates from a small sample are noise: neither halt nor advance on them.
        if (candidate.sessions < minSessions) return RolloutDecision.Hold
        if (candidate.crashFreeUsers < previous.crashFreeUsers - crashTolerance) {
            return RolloutDecision.Halt("Crash-free users ${candidate.crashFreeUsers} vs ${previous.crashFreeUsers}")
        }
        if (candidate.anrRate > previous.anrRate * 1.2) {
            return RolloutDecision.Halt("ANR rate ${candidate.anrRate} vs ${previous.anrRate}")
        }
        val next = steps.firstOrNull { it > current } ?: return RolloutDecision.Hold
        return RolloutDecision.Advance(next)
    }
}
```

The thresholds are examples to tune per app. In practice the bot **advances only with a human's approval** (a button in the release channel) but **halts on its own**: stopping is cheap and reversible, going faster is not. "Previous" means the previous version at the same age after release, not its mature numbers.

### A feature flag layer with a kill switch

```kotlin
// core/flags: the app depends on this interface, never on the vendor SDK.
enum class Flag(val key: String, val default: Boolean) {
    NewCheckout("new_checkout_enabled", default = false),
    LiveTrackingKillSwitch("disable_live_tracking", default = false),
}

interface FeatureFlags {
    fun isEnabled(flag: Flag): Boolean
    /** Emits when values change, for flags that may flip while the app runs (kill switches). */
    fun changes(): kotlinx.coroutines.flow.Flow<Unit>
}
```

```kotlin
// core/flags-firebase: one implementation backed by Firebase Remote Config.
import com.google.firebase.Firebase
import com.google.firebase.remoteconfig.ConfigUpdate
import com.google.firebase.remoteconfig.ConfigUpdateListener
import com.google.firebase.remoteconfig.FirebaseRemoteConfigException
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.tasks.await

class RemoteConfigFlags(isDebugBuild: Boolean) : FeatureFlags {

    private val config = Firebase.remoteConfig

    init {
        config.setConfigSettingsAsync(
            remoteConfigSettings {
                // Default is 12 hours. Debug builds fetch freely; production keeps a sane interval.
                minimumFetchIntervalInSeconds = if (isDebugBuild) 0 else 3_600
            },
        )
        config.setDefaultsAsync(Flag.entries.associate { it.key to it.default })
    }

    /** Call at app start: fetch, then activate. Values apply to code that reads them afterwards. */
    suspend fun refresh() {
        try {
            config.fetchAndActivate().await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Offline or throttled: keep cached or default values.
        }
    }

    override fun isEnabled(flag: Flag): Boolean = config.getBoolean(flag.key)

    override fun changes(): Flow<Unit> = callbackFlow {
        val registration = config.addOnConfigUpdateListener(object : ConfigUpdateListener {
            override fun onUpdate(update: ConfigUpdate) {
                // Activate right away only when a kill switch changed. activate() applies every
                // fetched value, so other flags must tolerate changing here too.
                if (update.updatedKeys.any { it == Flag.LiveTrackingKillSwitch.key }) {
                    config.activate().addOnCompleteListener { trySend(Unit) }
                }
            }

            override fun onError(error: FirebaseRemoteConfigException) = Unit
        })
        awaitClose { registration.remove() }
    }
}
```

```kotlin
// Using the kill switch in a ViewModel: the feature degrades instead of the app crashing
// or hammering an overloaded backend.
class TripViewModel(
    private val flags: FeatureFlags,
    private val tracking: LiveTrackingRepository,
) : ViewModel() {

    val trackingState: StateFlow<TrackingState> =
        flags.changes()
            .onStart { emit(Unit) }
            .flatMapLatest {
                if (flags.isEnabled(Flag.LiveTrackingKillSwitch)) {
                    flowOf(TrackingState.TemporarilyUnavailable)
                } else {
                    tracking.updates().map(TrackingState::Live)
                }
            }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), TrackingState.Loading)
}
```

The interface keeps vendors replaceable and makes flags trivial to fake in tests (`FakeFeatureFlags(mapOf(Flag.NewCheckout to true))`). Each flag has an owner and a removal date in the same file or a tracking issue.

### In-app updates with priority and staleness

```kotlin
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await

/** Decides which flow to use. Pure function, easy to unit test. */
fun chooseUpdateType(info: AppUpdateInfo): Int? {
    if (info.updateAvailability() != UpdateAvailability.UPDATE_AVAILABLE) return null
    val priority = info.updatePriority()                     // 0 to 5, set per release via the API
    val staleDays = info.clientVersionStalenessDays() ?: 0   // null when unknown
    return when {
        priority >= 4 && info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) -> AppUpdateType.IMMEDIATE
        priority >= 2 && staleDays >= 7 && info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) ->
            AppUpdateType.IMMEDIATE
        priority >= 2 && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE) -> AppUpdateType.FLEXIBLE
        staleDays >= 30 && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE) -> AppUpdateType.FLEXIBLE
        else -> null
    }
}

class InAppUpdater(
    private val manager: AppUpdateManager,
    private val launcher: ActivityResultLauncher<IntentSenderRequest>,
    private val onReadyToRestart: () -> Unit,     // show a snackbar with "Restart"
) {
    private val listener = InstallStateUpdatedListener { state ->
        if (state.installStatus() == InstallStatus.DOWNLOADED) onReadyToRestart()
    }
    private var startedType: Int? = null

    init {
        // Register now, not when a flow starts: a download may outlive the previous activity.
        manager.registerListener(listener)
    }

    /** Null when Play cannot answer, for example on a sideloaded or debug install. */
    private suspend fun updateInfo(): AppUpdateInfo? = try {
        manager.appUpdateInfo.await()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

    suspend fun checkForUpdate() {
        val info = updateInfo() ?: return
        val type = chooseUpdateType(info) ?: return
        startedType = type
        manager.startUpdateFlowForResult(info, launcher, AppUpdateOptions.newBuilder(type).build())
    }

    /** Call from onResume: finish what an earlier session started. */
    suspend fun resumeIfNeeded() {
        val info = updateInfo() ?: return
        when {
            // A flexible update finished downloading while the app was in the background.
            info.installStatus() == InstallStatus.DOWNLOADED -> onReadyToRestart()
            // An immediate update was interrupted: Play requires the app to resume it.
            startedType != AppUpdateType.FLEXIBLE && // do not turn a flexible download into a blocking one
                info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS ->
                manager.startUpdateFlowForResult(
                    info, launcher, AppUpdateOptions.newBuilder(AppUpdateType.IMMEDIATE).build(),
                )
        }
    }

    fun restartToInstall() = manager.completeUpdate()

    fun dispose() = manager.unregisterListener(listener)
}
```

```kotlin
// In the activity: register the launcher before the activity is started.
class MainActivity : ComponentActivity() {

    private val updateLauncher = registerForActivityResult(
        ActivityResultContracts.StartIntentSenderForResult(),
    ) { result ->
        if (result.resultCode != RESULT_OK) {
            // User declined or the flow failed. For IMMEDIATE on a critical update, the app
            // may show its own blocking screen based on the minimum supported version.
        }
    }

    private lateinit var updater: InAppUpdater

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updater = InAppUpdater(
            AppUpdateManagerFactory.create(this),
            updateLauncher,
            onReadyToRestart = { /* show "Update ready, restart" UI */ },
        )
        // Not after a rotation, or the prompt would show again.
        if (savedInstanceState == null) lifecycleScope.launch { updater.checkForUpdate() }
    }

    override fun onResume() {
        super.onResume()
        lifecycleScope.launch { updater.resumeIfNeeded() }
    }

    override fun onDestroy() {
        updater.dispose()
        super.onDestroy()
    }
}
```

The priority is set when the release is created, for example `inAppUpdatePriority` on the `TrackRelease` in the API example above, or the matching option in GPP or fastlane. It cannot be changed later, so decide it before promotion.

### Testing the update logic with FakeAppUpdateManager

```kotlin
import com.google.android.play.core.appupdate.testing.FakeAppUpdateManager
import com.google.android.play.core.install.model.AppUpdateType
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class UpdatePolicyTest {

    @Test
    fun `high priority update is immediate`() = runTest {
        val fake = FakeAppUpdateManager(RuntimeEnvironment.getApplication()).apply {
            setUpdateAvailable(51_200_008)
            setUpdatePriority(5)
        }
        val info = fake.appUpdateInfo.await()
        assertEquals(AppUpdateType.IMMEDIATE, chooseUpdateType(info))
    }

    @Test
    fun `medium priority becomes immediate after a week`() = runTest {
        val fake = FakeAppUpdateManager(RuntimeEnvironment.getApplication()).apply {
            setUpdateAvailable(51_200_008)
            setUpdatePriority(3)
            setClientVersionStalenessDays(8)
        }
        assertEquals(AppUpdateType.IMMEDIATE, chooseUpdateType(fake.appUpdateInfo.await()))
    }
}
```

The fake also simulates the user accepting, the download progressing and completing, so the flexible flow's UI states can be tested without Play. End-to-end behaviour still needs a real Play install: upload two version codes through internal app sharing or the internal track and install the lower one first.

### In-app review at the right moment

```kotlin
import android.app.Activity
import com.google.android.play.core.review.ReviewInfo
import com.google.android.play.core.review.ReviewManager
import com.google.android.play.core.review.ReviewManagerFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await

class ReviewPrompter(
    private val manager: ReviewManager,
    private val policy: ReviewPolicy,          // your own rules: completed orders, last prompt date
) {
    private var cached: ReviewInfo? = null

    /** Pre-fetch so the card can appear without delay at the right moment. */
    suspend fun prepare() {
        if (!policy.isEligible()) return
        cached = try {
            manager.requestReviewFlow().await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            null // no card this time; never an error for the user
        }
    }

    /** Call after a positive, completed action, never from a "Rate us" button. */
    suspend fun maybeAsk(activity: Activity) {
        val info = cached ?: return
        cached = null
        try {
            manager.launchReviewFlow(activity, info).await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Ignore: the normal flow continues either way.
        }
        // The result says nothing about whether the user reviewed or saw the card.
        // Record only that we asked, so our own policy can space out attempts.
        policy.recordAsked()
    }

    companion object {
        fun create(activity: Activity, policy: ReviewPolicy) =
            ReviewPrompter(ReviewManagerFactory.create(activity), policy)
    }
}

interface ReviewPolicy {
    fun isEligible(): Boolean   // e.g. third completed ride, no crash this session, 90 days since last ask
    fun recordAsked()
}
```

`FakeReviewManager` exists for unit tests. On a real device, the card only appears for apps installed from Play by an account that has not reviewed the app, and quota still applies, so internal test tracks are the place to check the flow end to end.

### A minimum supported version gate

```kotlin
// For hard requirements that in-app updates cannot enforce (sideloaded installs, declined
// updates, other stores). The minimum comes from your backend or remote config.
sealed interface VersionGate {
    data object Ok : VersionGate
    data class SoftNudge(val latest: Long) : VersionGate
    data class UpdateRequired(val storeUrl: String) : VersionGate
}

class VersionGateChecker(
    private val currentVersionCode: Long,
    private val remote: suspend () -> VersionPolicy,     // e.g. GET /mobile/android/version-policy
) {
    data class VersionPolicy(val minSupported: Long, val latest: Long, val storeUrl: String)

    suspend fun check(): VersionGate {
        val policy = try {
            remote()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return VersionGate.Ok // fail open
        }
        return when {
            currentVersionCode < policy.minSupported -> VersionGate.UpdateRequired(policy.storeUrl)
            currentVersionCode < policy.latest -> VersionGate.SoftNudge(policy.latest)
            else -> VersionGate.Ok
        }
    }
}
```

Failing open is deliberate: if the policy endpoint is down, users should not be locked out. The backend raises `minSupported` only after the new version has reached most users, and only when an old client would otherwise be broken or unsafe.

## Pitfalls and interview traps

> [!TRAP]
> **"If the release is bad, we roll back in Play Console."** Devices never downgrade. Halting stops further distribution, and halting a fully rolled-out release puts the previous release back for users who have not updated, but everyone who already installed the bad version keeps it until a **higher version code** ships. Real mitigation is kill switches and server-side changes first, then a hotfix.

> [!TRAP]
> **"1% looked clean for two hours, go to 100%."** Two hours at 1% is a few auto-update windows on Wi-Fi and charging devices, skewed to new phones and heavy users. Hold each step long enough for a daily cycle, compare with the previous version at the same age, and check device and country breakdowns.

> [!WARNING]
> Starting a hotfix rollout at a higher percentage than the halted release reaches many users who never had the bug, while the users who do have it may not be in the first cohort. Start the fix at the same percentage so the affected cohort gets it first, then accelerate.

> [!TRAP]
> **"We force users to update with an immediate in-app update."** Users can still close the flow, apps installed outside Play cannot use it, and a user outside the staged rollout percentage has no update to install. For a hard requirement, enforce a minimum supported version from your own backend with a blocking screen, and use in-app updates as the convenient path.

> [!TRAP]
> **"Show the review prompt when users tap 'Rate us', or after asking if they like the app."** The card may not appear because of quota, so the button looks broken. Asking for an opinion first is against Play's guidelines. Use the store listing for explicit buttons and the API after positive moments, with no gating question.

> [!WARNING]
> A flag that nobody removes becomes permanent complexity: two code paths, one of them untested, both shipped forever. Give every release toggle an owner and a removal date, and track flag count as a health metric of the codebase.

> [!TRAP]
> **"Update priority can be raised later if the bug turns out to be serious."** Priority is set when the release is created and cannot be changed afterwards. Decide it before promotion, and if a release becomes critical later, ship a new release with a higher priority.

> [!WARNING]
> Updating the store listing (screenshots, description mentioning the new feature) at the same time as a 5% rollout shows the feature to 95% of users who do not have it yet. Change the listing when the rollout completes, or describe features that every version has.

## Interview questions

### Q1. What testing tracks does Google Play offer and how do you use them?

Four kinds. **Internal testing** for up to 100 testers, with builds available quickly after upload: every build from `main` or the release branch goes there for QA and dogfooding. **Closed testing**, with email lists or Google Groups and several tracks if needed: release candidates for all employees and a beta group. **Open testing**, which anyone can join from the store listing, optionally capped: a public beta for apps with an engaged audience. **Production**, normally released as a staged rollout.

The key mechanic is promotion: one version code is uploaded once and promoted from internal to closed to production, so the binary users get is exactly the one testers validated. Closed, open and production releases are reviewed, so the schedule includes review time.

### Q2. How do staged rollouts work on Google Play?

You release a production update to a percentage of users chosen at random from new and existing users, and raise the percentage manually. It applies only to updates, not the first release. You can target countries for production releases. Halting stops new users from getting the release; those who have it keep it. Resuming targets the same users. A new rollout started before the previous one completes goes to the same group first, depending on the percentage. Play can also halt a release that is already at 100%, which makes the previous fully rolled-out release available again to those who have not updated.

What it does not do is roll anyone back: a device with the new version code keeps it until a higher one arrives.

> [!SENIOR]
> I treat the rollout as an experiment with a control group: the previous version at the same age is the baseline, the gates are written down before the release, and the decision to halt does not need a meeting. That turns rollouts from a feeling into a procedure.

### Q3. Halting versus a hotfix: what does each achieve?

Halting stops the damage from spreading: no new users get the release. For a fully rolled-out release, halting also puts the previous release back in place for new installs and for users who have not updated. It does nothing for users who already have the bad build. A hotfix, a new build with a higher version code, is the only way to fix those users' binaries.

So the order is: mitigate with flags or server changes if possible, halt if the binary itself is the problem, then ship a hotfix through the tracks with shorter holds, starting at the same percentage so the affected cohort is first.

### Q4. Which metrics do you watch during a rollout, and what makes you halt?

Crash rate and ANR rate for the new version compared with the previous version at the same age, from the crash reporter and Android vitals; any new crash cluster in a critical flow; key funnels from analytics (login, checkout, core action); backend error rates and latency tagged by app version; and reviews and support tickets. I also check device model and country breakdowns, since a regression on one popular low-memory device can hide in the totals.

Halt criteria are written before the release: a new top crash in a critical flow, crash-free users worse than the previous version by more than an agreed margin, ANR rate clearly up, or a significant funnel drop. Play's bad behaviour thresholds (user-perceived crash rate 1.09%, ANR rate 0.47%, 8% on any single device model) matter for store visibility over a 28-day window, but a rollout decision should react well before you get near them.

### Q5. Explain flexible and immediate in-app updates and how you choose between them.

Both use the Play In-App Updates library for apps installed from Play. **Flexible** downloads in the background while the user keeps working; the app listens for `DOWNLOADED` and asks the user to restart, then calls `completeUpdate()`. **Immediate** shows a full-screen Play flow that blocks the app until the update installs and the app restarts; if the user leaves and comes back, the app must resume the flow in `onResume` when it sees `DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS`.

I choose with two signals. **Update priority** (0 to 5), set per release through the Play Developer API, says how important the release is. **Staleness days** says how long the device has known about the update. High priority means immediate; medium priority starts flexible and escalates to immediate after a week; low priority nudges flexibly after a long time or not at all.

### Q6. Can in-app updates force every user onto a new version?

No. Users can decline or leave the flow, it only works for apps installed from Play, and a user outside the current staged rollout percentage has no update available. When an old version must stop working (an API removed, a security fix), I add a **minimum supported version** policy from our backend or remote config: the app checks it at start and shows a blocking "update required" screen with a link to the store. In-app updates remain the smooth path for users who can take them; the gate is the enforcement. The backend raises the minimum only after the new version has reached most users, and the client fails open if the policy cannot be fetched.

### Q7. How do you integrate in-app review correctly?

Request a `ReviewInfo` ahead of time with `requestReviewFlow`, then call `launchReviewFlow` after a positive, completed moment, such as a finished delivery. Play applies an undisclosed quota, so the card may not appear, and the result never tells you whether the user saw it or left a review, so the app continues the same way regardless. Do not trigger it from a "Rate us" button (use the store listing there), do not ask "do you like the app?" first, and space out attempts with your own policy. Test with `FakeReviewManager` in unit tests and through an internal test track on a real device.

### Q8. How do feature flags change release management?

They separate deploying code from releasing features. Code for an unfinished or risky feature ships dark in every train; turning it on is a separate decision that can be gradual (a percentage, a country, employees first), monitored and reversed in minutes without a new binary. That lets trunk-based development work, because `main` stays releasable, and it gives operations a kill switch when a feature misbehaves or a backend struggles.

The costs: every flag doubles a code path that must be tested both ways, stale flags pile up into complexity, and flag evaluation itself must be reliable (defaults in code, cached values, fetch throttling, activation at safe points). I give each flag a type, an owner and a removal date, and keep the vendor behind an interface.

### Q9. How does remote config evaluation work on the client, and what are the pitfalls?

The app ships default values in code, fetches remote values for its context (app version, country, user segment) at start or on a schedule, activates them at a safe point, and caches them for the next launch and offline use. Firebase Remote Config's default minimum fetch interval is 12 hours; real-time listeners can push urgent changes.

Pitfalls: values that change mid-screen because they were activated immediately; a feature read once at startup that cannot be turned off until restart; targeting rules that accidentally include old app versions that do not have the code path; no defaults, so a failed first fetch breaks the app; and treating remote config as a security control, when any client-side value can be tampered with on a rooted device. Entitlements and security decisions belong on the server.

### Q10. Design a release train for an Android team of 40 engineers in six feature teams.

A two-week train with a fixed calendar: cut the release branch every second Monday, QA on internal and closed tracks Monday to Wednesday, go or no-go on Wednesday, promote to production at 1% with managed publishing timed for Thursday, then step up through 5%, 20% and 50% to 100% by the following week, while the next train is already in QA.

**Trunk-based development** with flags keeps `main` releasable. A rotating **release manager** from the engineering teams owns the train with a checklist and a dashboard; feature teams own their metrics and on-call during rollout. **Cherry-picks** only for release blockers, landed on `main` first, approved by the release manager. **Automation** cuts branches, bumps versions, builds, uploads, promotes and posts status; humans decide "good enough" and "halt". A retrospective of each train feeds the checklist.

> [!SENIOR]
> The point of a train is predictability. Missing a train costs two weeks, not a quarter, so nobody needs to argue a half-finished feature into a release. My job as a lead is to make the train boring: scripted steps, clear ownership, and decisions based on written criteria.

### Q11. A crash spike appears at 20% rollout in the checkout flow. Walk me through your response.

1. **Confirm and scope** in minutes: is it only the new version code, which devices and OS versions, how many users, which part of checkout. Check whether backend errors moved at the same time.
2. **Mitigate**: if the new checkout is behind a flag, turn it off for the new version and watch the crash rate fall. If not, **halt the rollout** in Play Console, which stops it at 20%.
3. **Communicate** in the release channel: what happened, what was done, next update time. Product and support know before users complain.
4. **Fix** on `main` with a test that reproduces the crash, cherry-pick to the release branch, bump the patch version, build a higher version code.
5. **Ship** through internal QA with a short hold, then production starting at 20% so the affected users get it first, then accelerate with gates.
6. **Postmortem**: why tests and earlier stages missed it, and what changes (a test, a flag requirement for checkout changes, a gate).

### Q12. What goes on a release checklist for an Android app?

Before cut: target API and policy deadlines checked, flags for unfinished features off, version bumped. Before promotion: QA sign-off on the internal build (as served by Play, not a local APK), pre-launch report reviewed, no new crash clusters from employees, Data safety and permission declarations still accurate, release notes approved, update priority decided, mapping and symbols uploaded to the crash reporter, backend compatibility confirmed for the new client. During rollout: gates per step, owners on call, store listing changes deferred until 100%. After: tag, release notes published internally, flags scheduled for clean-up, minimum supported version reviewed.

### Q13. How do you avoid Play policy problems blocking a release?

Make policy part of the plan rather than release day. Someone owns the Play Console inbox and policy status page; announced deadlines (target API, new declarations, permission policies) become roadmap items with owners. Each release checklist confirms declarations still match behaviour: Data safety for new SDKs or data, sensitive permission declarations, foreground service types, account deletion. New SDKs go through a review for data collection and permissions before they are added. Pre-review checks in Play Console catch some issues when creating the release, and managed publishing lets review finish before launch day. If a rejection happens, read the specific policy, fix or appeal with evidence, and add the cause to the checklist.

### Q14. How would you automate rollout decisions safely?

Write the gates as code: a job reads health for the candidate and the previous version (crash reporter API, the Play Developer Reporting API, backend metrics), compares at equal age with a minimum sample size, and produces a decision: advance, hold or halt. It calls the Play Developer API to change `userFraction` or set the release status to `halted`.

The asymmetry is deliberate: the bot may **halt** automatically, because halting is cheap and reversible, but **advancing** posts a proposal that a human approves. Every decision is logged in the release channel with the numbers. Thresholds are tuned per app and revisited after each false alarm or miss. A kill switch for the bot itself is included, because automation that cannot be paused becomes the next incident.

### Q15. How do release management and backend compatibility interact?

Every version you ever shipped may still call your API, so the backend must support a range of client versions at once. Rules I use: the client sends its version in a header; API changes are additive and backward compatible; removals happen only after usage of the old clients drops below an agreed level, then the minimum supported version is raised; new client features that need new endpoints ship behind flags that turn on only after the backend is live everywhere. During a rollout, backend dashboards are broken down by app version so a client regression is visible immediately. Contract tests between the app's network layer and the backend catch breaking changes before release.

### Q16. What do you do differently for a hotfix compared with a normal release?

The scope is minimal: only the fix, cherry-picked from `main`, with a regression test. It goes through the same pipeline and tracks, because skipping steps under pressure is how hotfixes break things, but with shorter holds and a focused QA pass on the affected flow. Version name gets a patch bump and the version code is higher than everything live. The production rollout starts at the same percentage as the halted release, so affected users get it first, and accelerates once the fix is confirmed. If it is a security issue, set a high in-app update priority. Afterwards the postmortem looks at why the train's gates missed it.

### Q17. How do you measure whether your release process is healthy?

Track a few numbers over time: release cadence and how often trains leave on schedule; lead time from merge to 100% rollout; number of hotfixes per release and their causes; percentage of releases halted; time from alert to mitigation; crash-free users and ANR rate per release; adoption curve (how fast users reach the new version); flag count and age. A healthy process shows trains leaving on time, rare hotfixes, fast mitigation and a stable or falling flag count. A spike in hotfixes usually points at testing or review gaps, not at the release process itself.

## Problem solving

### Problem 1: Build a rollout policy for a ride-hailing app with 10 million weekly users

The app is critical (riders and drivers depend on it, payments go through it). Product wants weekly releases. Design the rollout policy: steps, holds, gates, who decides.

#### Solution

**Stages and holds**

| Stage | Audience | Hold | Gate |
| --- | --- | --- | --- |
| Internal | QA and engineers | 2 days | Regression suite, manual checks of ride request, payment, driver flows |
| Closed | All employees plus a driver beta group | 2 days | No new crash clusters, driver beta feedback reviewed |
| Production 1% | About 100,000 weekly users | 24 hours | Crash-free users and ANR rate within margin of previous version at same age; ride request success, payment success unchanged |
| 5% | | 24 hours | Same, plus device and country breakdowns |
| 20% | | 48 hours (covers a weekend peak at least every other train) | Same, plus backend error rate by app version |
| 50% then 100% | | 24 hours each | Same |

**Rules**

- Every change to payment, ride request or driver navigation ships behind a flag with a kill switch, turned on separately after the binary is at 100%.
- Country-targeted start for risky releases: one mid-size market first.
- The rollout bot halts automatically on a new top crash in a critical flow or on a drop in ride request success beyond the margin; advancing needs the release manager's approval.
- Rider and driver apps are separate packages, so they have separate trains; driver app releases avoid peak hours and are coordinated with operations.
- Weekly trains overlap: train N is rolling out while N+1 is in QA. The hotfix process works from either branch.

**Trade-off to name**: weekly trains with these holds mean a release reaches 100% after about 10 days, so two trains are often in production at once. That is acceptable because flags, not binaries, carry most launches; the binary rollout mainly guards against crashes and regressions.

### Problem 2: Implement a safe flexible-update prompt in Compose

Users should be offered a flexible update for medium-priority releases, see download progress unobtrusively, and get a "Restart to update" action when ready, without being nagged more than once a day. Design the state and the UI wiring.

#### Solution

```kotlin
sealed interface UpdateUiState {
    data object None : UpdateUiState
    data class Downloading(val percent: Int) : UpdateUiState
    data object ReadyToInstall : UpdateUiState
}

class UpdateViewModel(
    private val manager: AppUpdateManager,
    private val prefs: UpdatePromptStore,      // last prompt time, DataStore-backed
    private val clock: () -> Long = System::currentTimeMillis,
) : ViewModel() {

    private val _state = MutableStateFlow<UpdateUiState>(UpdateUiState.None)
    val state: StateFlow<UpdateUiState> = _state.asStateFlow()

    private val listener = InstallStateUpdatedListener { install ->
        _state.value = when (install.installStatus()) {
            InstallStatus.DOWNLOADING -> {
                val total = install.totalBytesToDownload().coerceAtLeast(1)
                UpdateUiState.Downloading((install.bytesDownloaded() * 100 / total).toInt())
            }
            InstallStatus.DOWNLOADED -> UpdateUiState.ReadyToInstall
            else -> UpdateUiState.None
        }
    }

    init {
        manager.registerListener(listener)
    }

    /** Returns the info to launch the flow with, or null if we should not prompt now. */
    suspend fun shouldPrompt(): AppUpdateInfo? {
        val info = try {
            manager.appUpdateInfo.await()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return null // Play cannot answer: sideloaded or debug install, no Play Store
        }
        if (info.installStatus() == InstallStatus.DOWNLOADED) {
            _state.value = UpdateUiState.ReadyToInstall // finished while we were away
            return null
        }
        val oncePerDay = clock() - prefs.lastPrompt() > 24 * 60 * 60 * 1000L
        return info.takeIf {
            oncePerDay &&
                chooseUpdateType(it) == AppUpdateType.FLEXIBLE
        }?.also { prefs.setLastPrompt(clock()) }
    }

    fun restart() = manager.completeUpdate()

    override fun onCleared() {
        manager.unregisterListener(listener)
    }
}
```

```kotlin
@Composable
fun UpdateBanner(viewModel: UpdateViewModel, snackbarHostState: SnackbarHostState) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartIntentSenderForResult(),
    ) { /* declined or accepted: the listener reports progress */ }
    val manager = LocalUpdateManager.current // a CompositionLocal provided by the activity

    LaunchedEffect(Unit) {
        viewModel.shouldPrompt()?.let { info ->
            manager.startUpdateFlowForResult(
                info, launcher, AppUpdateOptions.newBuilder(AppUpdateType.FLEXIBLE).build(),
            )
        }
    }

    LaunchedEffect(state) {
        if (state == UpdateUiState.ReadyToInstall) {
            val result = snackbarHostState.showSnackbar(
                message = "An update is ready",
                actionLabel = "Restart",
                duration = SnackbarDuration.Indefinite,
            )
            if (result == SnackbarResult.ActionPerformed) viewModel.restart()
        }
    }

    // Capture the value: a cast inside the lambda could run after the state has moved on.
    val downloading = state as? UpdateUiState.Downloading
    if (downloading != null) {
        LinearProgressIndicator(
            progress = { downloading.percent / 100f },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
```

Design points: the policy (`chooseUpdateType` plus once per day) is pure and testable; the listener lives in the ViewModel so progress survives configuration changes; the "downloaded while away" case is handled at start, which is the bug most implementations have; and the restart is always the user's choice for flexible updates. The `AppUpdateManager` comes from the activity (through a CompositionLocal or DI) because `startUpdateFlowForResult` needs a launcher registered in the UI.

### Problem 3: Clean up 300 stale feature flags

An app has 300 flags, many older than a year; nobody knows which are safe to remove, and a recent incident came from an old flag combination nobody tested. Propose a plan.

#### Solution

1. **Inventory automatically**: a script lists every flag key referenced in code (from the central `Flag` enum or by scanning for the flag client's calls) and joins it with the remote config export: current value per audience, last change date, owner if any.
2. **Classify**:
   - Release toggles at 100% for every audience for more than 30 days: remove the flag and the dead branch.
   - Toggles at 0% for more than 90 days: ask the owning team to delete the feature or schedule it.
   - Kill switches and operational config: keep, but give each an owner and document it.
   - Flags in remote config but not in code (or the reverse): delete or add defaults.
3. **Remove in small PRs** per module, each deleting the flag, the losing branch and its tests, reviewed by the owning team. Each removal ships in a normal train; the remote config entry is deleted only after the version without the flag reaches most users.
4. **Prevent recurrence**: a lint rule or test that fails if a flag in the enum lacks an owner and an expiry date; a weekly report of expired flags to team channels; flag count per team on the engineering health dashboard.
5. **Test the combinations that remain**: kill switches get explicit tests in both states for the flows they protect.

Expected outcome: most flags in such inventories are finished release toggles, so the count usually drops sharply in the first pass, and the remaining set is small enough to test deliberately.

## Recap

- Tracks: internal (up to 100 testers, fast), closed, open, production; upload once, promote the same version code; closed, open and production are reviewed.
- Staged rollouts: random percentage of new and existing users, raised manually, halt and resume, country targeting; only for updates.
- Halting a fully rolled-out release restores the previous release for those who have not updated, but devices never downgrade: the cure is a higher version code.
- Monitor against the previous version at the same age: crash and ANR rates, new crash clusters, funnels, backend errors by app version. Play thresholds: crash 1.09%, ANR 0.47%, 8% per device model.
- Feature flags separate deploy from release; kill switches must exist before the incident; every flag has an owner and a removal date.
- In-app updates: flexible versus immediate, priority 0 to 5 set per release via the API, staleness days; enforce hard minimums with your own version gate.
- In-app review: quota, no result, no gating questions, ask after positive moments.
- Release trains with trunk-based development, a rotating release manager, written gates and cherry-picks only for blockers.
- Hotfix order: mitigate, halt, fix on `main`, cherry-pick, ship at the same percentage, postmortem.
- Policy is a calendar: target API, Data safety, permission and foreground service declarations, account deletion, developer verification.
