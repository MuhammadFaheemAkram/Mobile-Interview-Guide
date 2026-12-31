---
title: Senior Engineering Questions
summary: Technical leadership questions for senior and lead Android roles with model answers, from Views to Compose, RxJava to coroutines, kapt to KSP, monolith to modules and AGP 9, to build times, incidents, SDK levels, dependencies, code review, mentoring and cross-platform strategy.
level: senior
tags: [android, kotlin, leadership, architecture, migration, release, mentoring, senior]
checked: 2026-12-23
---

## Overview

Senior and lead Android loops almost always include a conversation that is neither coding nor pure behavioral. A hiring manager or principal engineer asks how you run Android engineering: how you would move a 200-screen View app to Compose without a feature freeze, how you would retire RxJava, what you do when the ANR rate crosses the Play threshold the day after a release, when you raise `minSdk`, how you got eighty modules off kapt, and whether the company should go native, Kotlin Multiplatform, Flutter or React Native.

These questions have no single correct answer, but they have clear wrong ones. "Compose is the future, so we rewrite" is an opinion. "We follow Scrum" is process. "I migrated it all over a weekend" is a hero story and a risk. A strong answer shows a repeatable way of deciding, names the trade-offs, gives a concrete example with numbers, and shows that the team gets better because of you rather than waiting on you.

This page gives you the frameworks behind good answers, the artifacts worth being able to sketch (an ADR, a decision matrix, a convention plugin that enforces a migration, a rollout gate), the traps that cost senior candidates their level, 24 questions with full model answers and three planning exercises. Numbers in example answers are illustrations: replace them with your own.

## How it works under the hood

### What the interviewer is actually scoring

Most companies score these conversations against a rubric with five to seven dimensions. The names vary; the signals are the same.

| Dimension | What they listen for | Weak signal |
| --- | --- | --- |
| Technical judgement | Options, explicit criteria, a decision with reasons, what you gave up | "Compose is the future, so Compose" |
| Platform depth | You know what is underneath: ART, the Gradle task graph, Play mechanics, background limits | Only library names |
| Scope | Impact beyond your own code: team, product, iOS, backend | Only your own tickets |
| Execution | Plans, milestones, flags, staged rollout, measurement | Big-bang changes, no metric |
| Communication | Written proposals, ADRs, explaining cost to product in their terms | Decisions made in a corridor |
| Growing others | Mentoring, delegation, defaults and tooling that scale you | You review every PR yourself |
| Ownership | Incidents, follow-ups, "I got that wrong" | Blaming backend, Google or the previous team |

### The shape of a strong answer

Use the same five-part shape for nearly every question: **context, approach, example, result, lesson**. Keep the context to two sentences. Spend most of the time on how you decide and on one real example. End with a number and what you changed afterwards.

```mermaid
flowchart LR
  A["Context: two sentences"] --> B["Approach: criteria and options"]
  B --> C["Example: one real case"]
  C --> D["Result: a number"]
  D --> E["Lesson: what you changed"]
```

### Reversibility decides how much process a decision needs

The cost of a decision is mostly the cost of reversing it. Interviewers like candidates who match process to reversibility.

| Decision | Reversible? | Who decides | Artifact |
| --- | --- | --- | --- |
| Naming, a small refactor, a helper function | Easily | The author, in the PR | PR description |
| A new library dependency | Moderately | Owner plus one platform reviewer | Dependency scorecard |
| UI toolkit for new screens, architecture pattern, DI framework, module structure | Hard | Proposal, comments, decision owner | ADR |
| `minSdk`, persistence engine, cross-platform strategy | Very hard | Lead with product and leadership sign-off | ADR plus rollout plan |

```mermaid
flowchart TD
  Q["New technical decision"] --> R{"Cheap to reverse?"}
  R -->|"Yes"| PR["Decide in the PR"]
  R -->|"No"| X{"Affects other teams or users?"}
  X -->|"No"| ADR["Short proposal and ADR"]
  X -->|"Yes"| BIG["Proposal, async review, decision owner, ADR, rollout plan"]
```

### Every large Android migration has the same skeleton

Views to Compose, RxJava to coroutines, kapt to KSP, Java to Kotlin, a monolith to modules, Navigation Compose to Navigation 3: they look different but succeed or fail for the same reasons. The pattern is the strangler approach: put a boundary in place, make new code use the new way, move old code when it is touched anyway, measure the remaining amount, and make regression impossible with tooling.

```mermaid
flowchart LR
  M["Measure: count what remains"] --> B["Boundary: interop layer"]
  B --> N["New code only in the new way"]
  N --> T["Migrate on touch, plus focused pushes"]
  T --> L["Lock in: lint, convention plugin, CI check"]
  L --> D["Delete the old path and the interop"]
```

| Migration | Boundary that lets both coexist | Lock-in tool | Done when |
| --- | --- | --- | --- |
| Views to Compose | `ComposeView`, `AndroidView`, a theme bridge | Lint rule or review rule on new layouts | No new XML layouts; old ones only in untouched screens |
| RxJava to coroutines | `kotlinx-coroutines-rx3`: `await()`, `asFlow()`, `rxSingle {}` | Detekt or lint rule banning new Rx imports | The Rx dependency is removed |
| kapt to KSP | Per-module: each module picks one processor path | Convention plugin that fails on kapt | No module applies kapt |
| Monolith to modules | Interfaces in `api` modules, DI wiring in the app | Module graph checks in CI | The `app` module only wires features |
| Java to Kotlin | Nullability annotations on Java APIs | Rule: changed Java files are converted | Remaining Java is stable code nobody changes |

> [!SENIOR]
> The gap between senior and staff answers is usually scope. A senior engineer explains how they made a good decision for their team. A staff engineer explains how several teams now make good decisions without them: a module template, convention plugins, a lint rule, a dependency checklist, a CI gate. When you can, describe the default you created, not only the decision you made.

## Code examples

Leadership answers are more convincing when you can show the artifacts you use. These are worth being able to sketch on a whiteboard or describe precisely.

### An ADR template

An **Architecture Decision Record** records one significant decision: context, options, decision and consequences. ADRs live in the repository, are numbered, and are never edited after acceptance. A changed decision gets a new ADR that supersedes the old one.

| Section | What goes in it |
| --- | --- |
| Title and number | "ADR 017: New screens are built in Compose; Fragments only host existing flows" |
| Status | Proposed, Accepted, or Superseded by ADR NNN |
| Context | The problem and the forces: `minSdk`, team skills, deadlines, libraries that only ship Views |
| Options considered | Two to four realistic options with pros and cons |
| Decision | One or two sentences |
| Consequences | What gets easier, what gets harder, migration cost, who is affected |
| Review date | When to check whether the decision still holds, and with which metric |

### A decision matrix for a contested choice

A weighted matrix turns a debate about taste into a debate about weights, which is a much shorter debate. Score each option 1 to 5, multiply by the weight. Here: which DI framework for a new multi-module app.

| Criterion | Weight | Hilt | Koin | Notes |
| --- | --- | --- | --- | --- |
| Compile-time safety of the graph | 3 | 5 | 3 | Hilt always fails the build; Koin needs its compiler plugin or a `verify()` test |
| Build time cost | 2 | 3 | 5 | Hilt runs KSP in every module that uses it |
| Kotlin Multiplatform support | 2 | 1 | 5 | A shared KMP module is planned next year |
| Team familiarity and hiring | 2 | 5 | 3 | Most candidates know Hilt |
| Jetpack integration | 2 | 5 | 4 | `@HiltViewModel`, WorkManager, navigation |
| **Weighted total** | | **43** | **43** | A tie, so how firm the KMP plan is decides, recorded in the ADR |

The point is not the total. It is that everyone now argues about one number, the weight of KMP support, instead of about frameworks.

### A convention plugin that makes the migration the default

Decisions stick when the easy path is the right path. A convention plugin in `build-logic` sets every feature module up the same way and refuses the old way. With AGP 9, Kotlin is built in, so there is no `org.jetbrains.kotlin.android` plugin to apply.

```kotlin
// build-logic/convention/src/main/kotlin/AndroidFeatureConventionPlugin.kt
import com.android.build.api.dsl.LibraryExtension
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.VersionCatalogsExtension
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.dependencies
import org.gradle.kotlin.dsl.getByType

class AndroidFeatureConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        with(pluginManager) {
            apply("com.android.library")
            apply("org.jetbrains.kotlin.plugin.compose") // Compose compiler plugin
            apply("com.google.devtools.ksp")
            apply("com.google.dagger.hilt.android")
        }

        // ADR 014: KSP only. Fail fast instead of commenting in every review.
        // AGP 9's built-in Kotlin uses com.android.legacy-kapt; the old id covers modules that opted out.
        listOf("com.android.legacy-kapt", "org.jetbrains.kotlin.kapt").forEach { id ->
            pluginManager.withPlugin(id) {
                throw GradleException("$path applies kapt. Use KSP (ADR 014) or ask #android-platform.")
            }
        }

        val libs = extensions.getByType<VersionCatalogsExtension>().named("libs")

        extensions.configure<LibraryExtension> {
            compileSdk = 37
            defaultConfig.minSdk = 26
            buildFeatures.compose = true
        }

        dependencies {
            add("implementation", project(":core:designsystem"))
            add("implementation", project(":core:ui"))
            add("implementation", platform(libs.findLibrary("androidx-compose-bom").get()))
            add("implementation", libs.findLibrary("hilt-android").get())
            add("ksp", libs.findLibrary("hilt-compiler").get())
            add("testImplementation", project(":core:testing"))
        }
    }
}
```

A feature module's build file then shrinks to a plugin id and its own dependencies, so the rule cannot drift module by module.

### An Rx boundary during a coroutine migration

The interop library lets new coroutine code call old Rx code and the reverse, so the migration can go one repository at a time.

```kotlin
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.reactive.asFlow
import kotlinx.coroutines.rx3.await
import kotlinx.coroutines.rx3.rxSingle
import io.reactivex.rxjava3.core.Single

// Old Rx API that several screens still use.
interface LegacyProfileApi {
    fun profile(id: String): Single<ProfileDto>
    fun profileUpdates(id: String): io.reactivex.rxjava3.core.Flowable<ProfileDto>
}

// New coroutine-first repository: new code depends on this.
class ProfileRepository(private val legacy: LegacyProfileApi) {
    suspend fun profile(id: String): Profile = legacy.profile(id).await().toDomain()

    fun updates(id: String): Flow<ProfileDto> = legacy.profileUpdates(id).asFlow()
}

// Old Rx callers keep working through an adapter until they are migrated.
class RxProfileAdapter(private val repository: ProfileRepository) {
    fun profile(id: String): Single<Profile> = rxSingle { repository.profile(id) }
}
```

`await()` is cancellable: cancelling the coroutine disposes the Rx subscription, which is the property that makes the boundary safe.

### A staged rollout gate

A rollout that advances on a calendar is a hope. A gate compares the new release with the previous one and with the Play bad-behaviour thresholds before the percentage goes up. The thresholds below are Google Play's published overall values for user-perceived crash rate (1.09 percent) and ANR rate (0.47 percent); the relative limits are team choices.

```kotlin
data class ReleaseHealth(
    val crashRate: Double,      // user-perceived crash rate, as a fraction
    val anrRate: Double,        // user-perceived ANR rate, as a fraction
    val sessions: Long,
)

sealed interface GateDecision {
    data object Advance : GateDecision
    data class Hold(val reason: String) : GateDecision
    data class Halt(val reason: String) : GateDecision
}

object RolloutGate {
    private const val PLAY_CRASH_THRESHOLD = 0.0109
    private const val PLAY_ANR_THRESHOLD = 0.0047
    private const val MIN_SESSIONS = 50_000L   // team choice: enough data to trust the rate
    private const val MAX_RELATIVE_REGRESSION = 1.2 // team choice: 20 percent worse than baseline

    fun decide(candidate: ReleaseHealth, baseline: ReleaseHealth): GateDecision = when {
        // Too early to trust a rate: do not advance. The release owner still watches for obvious spikes.
        candidate.sessions < MIN_SESSIONS -> GateDecision.Hold("Not enough sessions yet")
        candidate.crashRate >= PLAY_CRASH_THRESHOLD -> GateDecision.Halt("Crash rate at Play threshold")
        candidate.anrRate >= PLAY_ANR_THRESHOLD -> GateDecision.Halt("ANR rate at Play threshold")
        candidate.crashRate > baseline.crashRate * MAX_RELATIVE_REGRESSION ->
            GateDecision.Halt("Crash rate regressed against the previous release")
        candidate.anrRate > baseline.anrRate * MAX_RELATIVE_REGRESSION ->
            GateDecision.Halt("ANR rate regressed against the previous release")
        else -> GateDecision.Advance
    }
}
```

In practice the inputs come from the crash reporter and the Play Developer Reporting API, and "Halt" pages the release owner, who halts the staged rollout in Play Console or through the publishing API.

### A dependency scorecard

| Question | Pass condition |
| --- | --- |
| Do we need it? | Our own code would take more than a few days and carry real maintenance |
| Maintenance | Releases in the last six months, issues answered, more than one maintainer |
| Build | KSP rather than kapt; no Gradle plugin that breaks the configuration cache |
| Runtime cost | No hidden `ContentProvider` initialisation, no wake locks or alarms we did not ask for, measured startup cost |
| Size and native code | Size added to the download measured; native libraries support 16 KB page sizes |
| R8 | Ships consumer keep rules that are narrow, not `-keep class **` |
| Privacy | What data it collects, declared in the Play Data safety form; SDK listed in Play SDK Console if relevant |
| Licence | Compatible with a closed-source commercial app |
| Exit plan | Wrapped behind our own interface in one module so it can be replaced |

## Pitfalls and interview traps

> [!TRAP]
> **Answering with fashion.** "Compose is the future" or "MVI is the best architecture" without criteria sounds junior. Name the constraints (team experience, the screens you are building, the SDKs that only ship Views, the build cost), then decide.

> [!TRAP]
> **The weekend rewrite.** "I migrated the app to coroutines over a weekend" signals a bottleneck and a risk. A lead answer explains how the team delivered it incrementally, behind a boundary and flags, and what changed so nobody needed the weekend next time.

> [!TRAP]
> **Treating Google Play like a backend deploy.** You cannot roll back an Android release. You can halt a staged rollout, but users who already updated keep the bad build until you ship a fix with a higher `versionCode`, and old versions stay installed for years. Any incident or release answer that does not mention staged rollout, halting, remote flags, kill switches and a minimum supported version is missing the mobile part.

> [!TRAP]
> **kapt to KSP by flipping plugins.** Not every processor has a KSP version (Data Binding still runs through kapt, which under AGP 9's built-in Kotlin means the `com.android.legacy-kapt` plugin), and a module that runs both pays for both. Interviewers want to hear an inventory of processors per module first, then module-by-module conversion, with build time measured before and after.

> [!TRAP]
> **Raising `targetSdk` as a version bump.** Each target level changes behaviour: Android 17 no longer restarts activities for keyboard, navigation, touchscreen and colour-mode changes, ignores orientation and resizability restrictions on large screens, and needs `ACCESS_LOCAL_NETWORK` for local network access. A target upgrade is a small project with a checklist and tests, not a one-line PR.

> [!TRAP]
> **Blaming other teams or Google.** "Backend broke the API" and "Play review was slow" both need to turn into what you changed: contract tests, versioned endpoints, a release calendar that plans for review time.

> [!WARNING]
> Never claim a metric you cannot explain. If you say the ANR rate went from 0.6 to 0.3 percent, expect "user-perceived or all ANRs, measured over which window, on which devices, and what moved it?"

## Interview questions

### Q1. Compose or Views for a team in 2026, and what is your migration policy?

For new screens the default is Compose, and I write that down once as an ADR so it is not argued in every PR. Android has been Compose first since Google I/O 2026, the View toolkit (including Fragments and RecyclerView) only gets critical fixes, and new platform work such as adaptive layouts, Material 3 Expressive and predictive back animations lands in Compose.

The policy is the part that matters. Existing View screens move only when they are being substantially changed anyway, or when a focused push has a user-facing reason, such as a screen with known jank or accessibility bugs. Interop is deliberate: `ComposeView` with the right `ViewCompositionStrategy` inside Fragments, `AndroidView` for SDKs that only ship Views (maps, players, ads), one theme bridge so both toolkits read the same tokens, and one navigation system per flow. ViewModels and everything below them do not know which toolkit renders them, so a screen can move later without touching its logic.

> [!SENIOR]
> Track the share of screens in each toolkit per release and review it quarterly. Nobody gets a quarter to "rewrite in Compose" without a user-facing reason, and nobody adds a new XML layout without a reason written in the PR.

### Q2. How would you plan a Views to Compose migration for a 200-screen app with 15 engineers, without a feature freeze?

Incrementally, from the leaves of the UI outwards, with the design system first.

1. **Measure.** Count screens, XML layouts, custom Views and Fragments per module, and record startup and scroll baselines with Macrobenchmark on a low-end reference device, because Compose code needs Baseline Profiles to start fast.
2. **Foundations first.** Build the Compose design system (tokens, typography, core components) with a bridge to the existing View theme, plus Baseline Profiles and compiler reports in CI. Without this, every team invents its own button.
3. **New screens in Compose** from day one, hosted in the existing Fragments with `ComposeView`, so navigation does not change yet.
4. **Leaf screens next**: settings, detail screens, empty and error states. Lists come after the team is comfortable with keys, `contentType` and stability.
5. **Navigation last.** When most screens in a flow are Compose, move that flow to a Compose navigation host. For new apps today that means Navigation 3; for an existing app on Navigation Compose, staying on it is fine while it is in maintenance mode.
6. **Lock in.** A review rule against new XML layouts, the share of screens tracked per release, and deletion of the theme bridge at the end.

> [!SENIOR]
> Name the risks you would watch: startup regression on low-end devices (Baseline Profiles), recomposition storms from unstable parameters (compiler reports and Layout Inspector counts), accessibility regressions (semantics tests), and interop bugs at `ComposeView` boundaries such as disposal and saved state.

### Q3. How would you retire RxJava from a large app?

The same strangler skeleton. First I stop the bleeding: a lint or detekt rule bans new RxJava imports outside the modules being migrated, and an ADR says new code uses coroutines and Flow. Then I add the boundary: `kotlinx-coroutines-rx3` lets coroutine code `await()` a `Single` and turn an `Observable` or `Flowable` into a `Flow`, and lets Rx callers wrap suspend code with `rxSingle {}`. Cancellation crosses the boundary correctly, which is what makes it safe.

Then I migrate from the bottom up: data sources and repositories first, because they have the most callers and the clearest contracts, then ViewModels, then the UI. Rx operators map well to Flow: `switchMap` to `flatMapLatest`, `combineLatest` to `combine`, `BehaviorSubject` to `MutableStateFlow`, `PublishSubject` to `MutableSharedFlow` or a `Channel`, `subscribeOn` to `flowOn` or `withContext`. The places that need care are threading (Rx code often relies on `observeOn(mainThread())` in odd places), error handling (Rx `onError` terminates; a Flow `catch` only sees upstream errors), and tests, which move from `TestScheduler` to `runTest` and Turbine.

Done means the dependency is deleted. Until then I report the count of Rx call sites per release so the work does not stall at 80 percent.

### Q4. How would you move a large build from kapt to KSP?

Start with an inventory, because the processors decide the plan. For each module I list which annotation processors it runs: Room, Hilt or Dagger, Moshi, Glide, Data Binding, in-house processors. Most major processors have KSP versions (Room 3.0 is KSP only), but some do not, and a module that runs both kapt and KSP pays for both.

The order: modules whose processors all support KSP first, because they get the full benefit; then in-house processors, which need rewriting against the KSP API; and last, modules that depend on something kapt-only, which either get restructured (for example moving from Data Binding to ViewBinding with state collected in Kotlin) or stay on kapt with an explicit exception in the ADR. With AGP 9's built-in Kotlin, those remaining modules need the `com.android.legacy-kapt` plugin, which is a useful forcing function: it makes the exceptions visible.

I measure clean and incremental build time before and after on CI, and lock it in with a convention plugin that fails the build if a module applies kapt without being on the exception list.

### Q5. How would you plan the upgrade to AGP 9?

As a project with a checklist, done in a branch that tracks `main`, because AGP 9 changes defaults that touch every module.

| Change in AGP 9 | What I check |
| --- | --- |
| Built-in Kotlin on by default | Remove `org.jetbrains.kotlin.android`; kapt modules move to `com.android.legacy-kapt` |
| New DSL on, legacy variant API removed | Every script and plugin that uses `applicationVariants` moves to `androidComponents` |
| Gradle 9.1+ and JDK 17 minimum | CI images, local toolchains, Gradle plugins that are not compatible |
| `targetSdk` defaults to `compileSdk` if unset | The app module sets `targetSdk` explicitly, so a compile SDK bump does not silently change behaviour |
| R8 optimised resource shrinking and strict full-mode keep rules on | Release build tested end to end, reflection and serialization keep rules reviewed |
| `resValues` off by default, density splits removed | Modules that use `resValue` enable it; distribution uses App Bundles |

Third-party Gradle plugins are usually the long pole, so I check them first. The release build is the risky part, because R8 changes show up only at runtime: I run the full UI test suite and a manual smoke test on the minified build before merging.

> [!SENIOR]
> Convention plugins make this an upgrade of a few files instead of eighty build scripts. If the team has none, building them is the first step of the AGP upgrade, and the upgrade becomes the business case for them.

### Q6. Clean builds take 12 minutes and incremental builds take 2 minutes. How do you bring that down?

Measure first, then fix the biggest item, then stop regressions.

**Measure.** A build scan (or `--profile`) shows configuration time versus execution time, the slowest tasks and cache misses. Configuration time that grows with module count points at eager task creation or cross-project configuration; execution time dominated by `kaptKotlin` or `compileKotlin` in one huge module points at structure.

| Cause | Fix |
| --- | --- |
| One huge `app` module, so every change recompiles a lot | Split into feature and core modules with narrow `api` surfaces |
| `api` dependencies everywhere | Use `implementation` so a change does not recompile every dependant |
| kapt | KSP, and remove processors from modules that do not need them |
| Configuration cache off or broken | Enable it, fix incompatible plugins and build logic |
| No build cache, or a cold cache in CI | Local and remote build cache; CI populates it from `main` |
| Custom tasks without declared inputs and outputs | Declare them so they are cacheable and up to date |
| Too much work in debug | No R8, no crash-reporter mapping upload, one ABI and density for local builds |

**On CI** the levers differ: cache dependencies and the build cache, run only the tests of affected modules on pull requests, and shard instrumented tests with Gradle Managed Devices.

Example target to aim for: incremental builds of a feature module change under 20 seconds, and pull request CI under 15 minutes. Then build time becomes a tracked metric so a new plugin or a giant module cannot silently undo it.

### Q7. When do you modularise, and how would you take a monolith apart?

I modularise when the cost of one module is visible: incremental builds that recompile too much, merge conflicts, features reaching into each other's internals, or more than two squads in one codebase. For a three-person team on a young app, one module with clean packages is often right.

When I split, I use a dependency direction that the build enforces:

```mermaid
flowchart TD
  App["app: composition root and navigation"] --> F1["feature:checkout"]
  App --> F2["feature:profile"]
  F1 --> A1["feature:payments:api"]
  F2 --> A1
  App --> I1["feature:payments:impl"]
  I1 --> A1
  F1 --> Core["core: data, network, database, designsystem"]
  F2 --> Core
  I1 --> Core
```

Feature modules never depend on each other's implementation; they depend on small `api` modules with interfaces and models, and the app module wires implementations through DI. That keeps compilation parallel and lets a feature run in a small sample app.

The extraction order for a monolith: core modules first (design system, networking, database, analytics), because everything needs them and they have few dependencies of their own; then one feature at a time, starting with the one a team is about to change heavily. A CI check on the module graph (for example rejecting `feature` to `feature` edges) keeps the structure honest.

> [!SENIOR]
> Measure success by incremental build time, CI duration per PR, and how many modules a typical feature PR touches. If most PRs still touch `core`, the boundaries are wrong. Dynamic feature modules are a separate decision about delivery, not build speed; most apps do not need them.

### Q8. The user-perceived ANR rate jumped to 0.6 percent the day after a release. Walk me through the first 24 hours.

**Mitigate before diagnosing.** 0.6 percent is above Play's 0.47 percent bad-behaviour threshold. Play judges that on a 28-day average, so one bad day does not cost store visibility, but leaving it will. First I halt the staged rollout in Play Console, which stops new users receiving the build. If the cause is a feature behind a flag, I turn it off remotely. If it is triggered by a server response or config, the backend can stop sending it.

**Diagnose.** ANRs in Play Console and the crash reporter are grouped by main-thread stack. I check that the release has its mapping file uploaded, then look at the shape: one device model or OEM, one Android version, one entry point (an input event, a `BroadcastReceiver`, a `Service` start), cold start or resume. Common causes are disk or network I/O on the main thread (SharedPreferences `commit`, a synchronous database read, a blocking SDK initialisation), lock contention with a background thread, `runBlocking` in a callback, and a receiver doing work in `onReceive` past its time limit. `ApplicationExitInfo` from the field gives traces for ANRs on Android 11 and later.

**Fix and ship.** A minimal fix on the release branch, tested on the device class that showed the problem, released with a higher `versionCode` to a small percentage first.

**Communicate.** A short status to product, support and leadership on a fixed cadence: impact, mitigation, next update time.

**Follow up.** A blameless postmortem with action items: StrictMode in debug builds for the code path, a Macrobenchmark or test that would have caught it, and an automatic rollout gate on ANR rate before the next percentage step.

### Q9. How do you decide when to raise `minSdk`?

As a business decision with technical inputs.

**Inputs:** our own active users and revenue by API level (not global distribution numbers), what a higher minimum unlocks (fewer compatibility branches, platform APIs we back-port today, smaller test matrix), the devices that would be dropped and the markets they are in, and what our dependencies require. Jetpack libraries raise their own minimums over time, so staying low eventually means staying on old library versions.

**Process:** propose it with numbers, for example "1.8 percent of active users, 0.6 percent of revenue, and about one engineer-week a quarter of compatibility work saved". Agree with product, then raise it in a normal release. Users below the new minimum keep the last compatible version from Play and stop receiving updates, so the backend must keep supporting that app version for an agreed period.

> [!SENIOR]
> Separate the three SDK numbers in your answer: `minSdk` is who can install, `targetSdk` is which behaviour changes you have opted into (and Play enforces a recent one: API 36 for new apps and updates since 31 August 2026), and `compileSdk` is which APIs you can call. Interviewers often ask this to see whether you mix them up.

### Q10. How do you run target SDK upgrades so they are not a fire drill every year?

I make it a scheduled project with an owner, started when the new platform version is in beta rather than when Play's deadline is close. The owner reads the behaviour changes page for the new target, turns it into a checklist per module, and the work lands behind the new target in a branch with the test suite running on the new OS version in CI.

For Android 17 that checklist includes: screens that relied on recreation for keyboard, navigation, touchscreen or colour-mode changes (they now get `onConfigurationChanged` unless they opt back in with `android:recreateOnConfigChanges`), layouts that assumed a locked orientation on large screens, local network access (`ACCESS_LOCAL_NETWORK`), background audio, OTP reading (move to SMS Retriever or User Consent), and any reflection into framework internals such as `MessageQueue` fields or static finals.

Raising `compileSdk` early and `targetSdk` later is fine; doing both silently is not. That is also why I set `targetSdk` explicitly under AGP 9, where it otherwise follows `compileSdk`.

### Q11. How do you evaluate a third-party SDK before adding it?

My first question is whether we need it. A dependency saves time now and costs time forever: upgrades, breaking changes, security issues, size, startup cost and data collection we are accountable for.

When it is worth considering, I run the scorecard: maintenance and release history; KSP rather than kapt; whether it initialises itself through a `ContentProvider` at process start (and whether that can be disabled and moved to App Startup or lazy init); wake locks, alarms, foreground services or background work it schedules; size added to the download; native libraries built for 16 KB page sizes, which Google Play requires for apps targeting Android 15 and higher; narrow consumer R8 rules; what data it collects, because we declare it in the Data safety form; and the licence.

Then I wrap it behind our own interface in one module, so replacing it is a one-module change. Analytics, crash reporting, ads, maps and payments SDKs are the usual candidates.

> [!SENIOR]
> Mention measurement after adoption: startup with and without the SDK in Macrobenchmark, and its effect on Android vitals such as excessive partial wake locks, which Play now treats as a core vital. Removing two old SDKs a year matters as much as adding one carefully.

### Q12. How do you prioritise technical debt?

As a product trade-off, by **cost of delay**. Debt in code we change every sprint costs us every sprint; debt in a stable module nobody touches can wait.

First I make it **visible**: a short debt register where each item states its impact in terms the business understands, such as "every checkout change takes two extra days", "this receiver causes most of our ANRs", or "new engineers need a week to understand this module". Then three mechanisms:

1. **Opportunistic**: improve code you are already changing.
2. **Reserved capacity**: a steady share of each cycle (many teams use 15 to 20 percent) for planned debt, agreed with product once instead of every sprint.
3. **Focused projects** for large items, such as moving persistence from hand-written SQLite to Room, with a before and after metric.

I avoid debt sprints that stop all feature work and rewrites unless incremental replacement is impossible.

Example template: "Our persistence layer had three access patterns and caused about [X] percent of our crashes. I framed it in those terms, got [N] engineers for [N] weeks, moved every write behind one repository with Room, and crashes from persistence fell by [Y] percent."

### Q13. What code review standards do you set, and how do you keep reviews fast?

Three layers. **Automate everything mechanical**: ktlint or the formatter of choice, detekt, Android Lint with the checks we care about raised to errors, Compose lint rules, unit tests and a size warning, all in CI. No human should comment on formatting.

**A short written guide** of what reviewers focus on: correctness, coroutine scope and dispatcher choice, cancellation and `CancellationException` handling, lifecycle and leaks (no Activity or View in a ViewModel, collection with `repeatOnLifecycle`), process death, Compose stability and effect keys, error and offline states, accessibility, tests for logic, and fit with the ADRs.

**Norms**: pull requests under about 400 changed lines where possible, a description with screenshots or a short recording for UI, a first review within one working day, and comments labelled by weight (blocking, suggestion, nit).

I also review the reviews. If one person blocks everything, or 800-line PRs are approved in a minute, I deal with it directly. Reviews are the main mentoring channel, so reviewers explain why, not only what.

### Q14. Who owns the design system, and how do you build one that works in Compose and Views?

A design system needs a named owner, otherwise it becomes a folder of half-used components. Usually that is a small platform group, one or two Android engineers plus a designer, with contributions from feature teams through review.

Technically, in layers:

1. **Tokens**: colours, typography, spacing, shapes and motion, generated from the design tool so names match on every platform. Light, dark and dynamic colour handled in one place.
2. **Theme**: a custom `MaterialTheme` wrapper or a fully custom theme with `CompositionLocal`s, plus a bridge that exposes the same tokens to the View theme so mixed screens match.
3. **Components** written in Compose, with Views embedding them through `ComposeView` where needed.
4. **A catalogue app and screenshot tests** for every component in light, dark, large font scale and RTL.

The success metric is adoption: the share of screens built only from design-system components, and the number of raw colours and text styles left in feature code. A lint rule that flags hard-coded `Color(0xFF...)` or raw `sp` values outside the design-system module makes the right path the easy one.

### Q15. How do you use Architecture Decision Records?

I write an ADR for decisions that are expensive to reverse or affect more than one team: the UI toolkit for new screens, the architecture pattern (MVVM or MVI), the DI framework, the navigation library, the persistence engine, the module structure, `minSdk`.

The flow: a one-to-two page proposal with context, two to four real options and a recommendation, shared asynchronously with a deadline for comments. I talk to the strongest dissenters one to one before any meeting. A short meeting resolves only what is still open, and the outcome is recorded in the repository with consequences and a review date.

Two rules make ADRs useful. Accepted ADRs are never edited; a changed decision supersedes the old one, so history stays honest. And each ADR is backed by a default: a convention plugin, a module template or a lint rule, so the decision is followed without anyone policing it.

Example template: "We had [three] ways of exposing UI state: LiveData, several StateFlows, and one state object. I wrote an ADR comparing them on testability, Compose fit and migration cost. We chose one immutable UI state class per screen in a `StateFlow`, plus a module template that set it up. Review comments about state shape stopped within [a month]."

### Q16. How do you onboard a new Android engineer?

The goal is a merged pull request in the first two or three days and independent feature work within three to four weeks.

**Before day one:** hardware, accounts and access to the repository, CI, Play Console (with the right role) and crash reporting are ready. The project builds from a clean clone with one command and documented JDK and Android Studio versions; if it does not, that is a bug we fix.

**First week:** a written guide covering the module map, ADRs, architecture, release process and where to ask questions. A buddy who is not their manager. A small real first task chosen in advance, such as a bug fix in a well-tested module.

**Weeks two to four:** a scoped feature, paired on the design, plus shadowing one release and one on-call rotation.

I measure time to first PR and time to first feature, and I ask each new engineer to fix one thing in the guide that confused them, which keeps it current.

### Q17. How do you work with the backend team on API contracts?

I push for the contract to exist before either side builds. An OpenAPI or GraphQL schema in a shared repository is the source of truth; the Android client is generated from it or checked against it in CI, and contract tests in the backend pipeline fail when a change would break a released app version.

Mobile needs that web teams often forget, raised early:

- **Old clients stay installed for years.** Additive changes only; breaking changes need a new version or a field old apps ignore safely. On Android that also means kotlinx.serialization or Moshi configured to ignore unknown keys and to have defaults.
- **Errors the app can act on**: stable error codes, not only messages.
- **Idempotency keys** for payments and orders, because mobile retries after timeouts and WorkManager retries after process death.
- **Cursor pagination**, payload size limits, compression.
- **A minimum supported app version** the server can enforce, combined with Play in-app updates for a forced upgrade.
- **Server-driven feature flags** and kill switches.

### Q18. How do you measure engineering productivity without it being gamed?

I measure the system, not individuals, and look at trends.

| Area | Metrics |
| --- | --- |
| Delivery | Lead time from merge to users, release cadence, hotfixes per release |
| Stability | User-perceived crash and ANR rates, crash-free users, excessive wake locks |
| Code health | Pull request CI time, flaky test rate, build time, review turnaround |
| Quality of changes | Change failure rate: releases that needed a hotfix, a halt or a flag rollback |
| Team | Onboarding time, a short quarterly developer experience survey |

These are the DORA ideas adapted to mobile, where "deployment" is a staged rollout. I avoid metrics that become targets: lines of code, PRs per person, story points, raw coverage percentage.

The purpose is to find bottlenecks and justify investment. "Pull request CI takes 30 minutes, which costs about [N] engineer-hours a week" gets a build project approved. Ranking engineers by commits destroys trust.

### Q19. How do you set and enforce performance budgets for an Android app?

A performance budget is a limit on something users feel, measured automatically and owned by someone. I pick four or five:

- **Cold startup** to first frame (TTID) and to fully drawn (TTFD, through `reportFullyDrawn`) on a low-end reference device.
- **Jank** on key lists and transitions, as frame overrun percentiles from Macrobenchmark's `FrameTimingMetric` in the lab, and as the share of janky frames from JankStats in production.
- **ANR rate** and **crash rate** from Android vitals, against Play's thresholds and our own baseline.
- **Memory** on heavy screens, including low-memory kills seen through `ApplicationExitInfo`, which never appear as crashes.
- **App size**, download size from the App Bundle.

**Enforcement:** Macrobenchmark runs on a dedicated device or Firebase Test Lab nightly, with Baseline Profiles regenerated by the Baseline Profile Gradle plugin; a size check runs on every PR and needs an approval above a threshold; production numbers feed a dashboard with alerts. When a budget breaks, the change that broke it is investigated before more work lands in that area.

> [!SENIOR]
> Budgets also need a negotiation path. A feature that legitimately adds 2 MB is fine if product agrees and something else gets cheaper. The point is that the cost is a decision, not an accident.

### Q20. How do you make accessibility a requirement rather than a late fix?

Put it in the definition of done and in the tools, so it does not depend on one passionate engineer.

- **Design**: every new design is reviewed for TalkBack order, font scaling up to 200 percent, contrast and touch targets of at least 48 by 48 dp before implementation.
- **Components**: design-system components are accessible by default (semantics, roles, merged descendants, content descriptions), so feature code inherits it.
- **Automation**: Compose UI tests assert semantics, Espresso accessibility checks or Compose's accessibility checks run in instrumented tests, screenshot tests render key screens at large font scale, and lint flags images without content descriptions.
- **Manual checks**: one TalkBack and Switch Access pass per release on critical journeys such as sign-up and checkout.

The business case is real: laws such as the European Accessibility Act apply to many consumer apps, and accessible apps are better for everyone using large text, in sunlight or one-handed.

### Q21. How do you run a security review for an Android app?

I use OWASP MASVS as the structure and focus on what the client controls.

- **Data at rest**: tokens encrypted with keys in the Android Keystore (hardware-backed where available), not plain SharedPreferences; EncryptedSharedPreferences is deprecated, so new code uses Tink or DataStore with Keystore-backed encryption. Nothing sensitive in logs, backups (`dataExtractionRules`) or recent-apps screenshots (`FLAG_SECURE` where needed).
- **Data in transit**: a network security config with cleartext disabled; Certificate Transparency is on by default for apps targeting Android 17; no pinning by default, and where a contract or regulator demands it, your own keys with a backup pin, an expiry and a way to rotate.
- **Components**: every exported Activity, Service, Receiver and Provider reviewed, `PendingIntent` mutability explicit, intents from outside treated as untrusted, deep links never trigger sensitive actions directly.
- **Authentication**: Credential Manager and passkeys where possible, `BiometricPrompt` bound to a Keystore key with a `CryptoObject` rather than a boolean.
- **Integrity**: Play Integrity verdicts checked on the server for high-value actions. Root detection is a weak signal, not a defence.
- **Secrets and supply chain**: no API secrets in the APK, signing keys only in Play App Signing and the CI secret store, dependencies reviewed.

I run it as a checklist on every major feature and as a deeper review yearly or before a big launch, often with an external penetration test.

### Q22. How do you mentor Android engineers at different levels?

I tailor it to the person's next step. With juniors I give well-scoped tasks with a clear definition of done, pair on the first one in a new area, and use review comments to teach principles, such as why a coroutine should be launched in `viewModelScope` and not `lifecycleScope`, not only the fix.

With mid-level engineers I give ownership of a feature end to end, including the technical design and the rollout, and I coach rather than direct: I ask questions that lead them to the issue.

With seniors I mostly create opportunities: leading an ADR, running an incident review, owning a platform area such as the design system, Baseline Profiles or the release process.

I agree two or three growth goals with each person, look for work that serves them, and make their work visible: they present the design, write the ADR, demo the result. Example template: "I paired [a mid-level engineer] on our kapt to KSP plan, then had them lead the migration of [N] modules and present the build-time results to the mobile group. It became the core of their promotion case."

### Q23. As an Android lead, how would you advise on native vs Kotlin Multiplatform vs Flutter vs React Native?

Start from the business constraints, not the technology: team size and skills on both platforms, how much logic is shared versus platform UI, how platform-specific the product is (widgets, foreground services, Wear OS, Android Auto, deep OS integration), performance and size requirements, and the hiring market.

| Option | Shares | Best when | Costs from the Android side |
| --- | --- | --- | --- |
| Native Kotlin and Swift | Contracts and design only | Platform-heavy product, large teams, highest polish | Two implementations of every feature |
| Kotlin Multiplatform | Business logic, optionally UI with Compose Multiplatform | Strong Android team, native UI wanted on iOS | iOS interop boundary, Kotlin build in the iOS pipeline, iOS engineers learning Kotlin |
| Flutter | UI and logic | One team, brand-driven UI, many screens | Own rendering, platform features through plugins and channels, Dart skills |
| React Native | UI and logic in TypeScript | Strong web and React team | Native modules for platform features, New Architecture for older apps |

For an existing native app my usual recommendation is not a rewrite. Either share complex, duplicated business logic with KMP (validation, pricing, sync rules), or add a cross-platform framework for a contained area behind a flag, measure size, memory and startup, and expand only if the numbers hold. Android-specific surfaces such as widgets, foreground services and system integrations stay native whatever is chosen.

> [!SENIOR]
> Name the organisational cost: a shared layer needs an owner, both platforms review its API, and debugging crosses language boundaries. Say what you would measure after six months to know it worked.

### Q24. How do you run Android releases predictably?

A **release train**: a fixed cadence, usually weekly or every two weeks, a branch cut on a fixed day, a short stabilisation window with builds on Play's internal testing track for employees, then production. Features that are not ready ship dark behind remote flags instead of holding the train.

Play adds its own mechanics that I plan around. Review time varies, so the calendar includes it. Production releases go out as **staged rollouts** (for example 1, 5, 20, 50 and 100 percent), and each step passes a gate on crash rate, ANR rate and key business metrics against the previous release. Halting stops the rollout for new users but cannot pull the build back, so the hotfix path (a higher `versionCode`, the same pipeline with a shorter test path) is rehearsed, and severe issues can force an upgrade through a minimum-version check and in-app updates.

The pipeline is automated end to end: Gradle builds the App Bundle, signing uses the upload key from the CI secret store with Play App Signing, upload goes through the Play Developer API (for example with Gradle Play Publisher or fastlane), release notes come from merged PR titles, and mapping files and native symbols are uploaded to the crash reporter. Every release has an owner with a checklist and dashboards.

## Problem solving

### Problem 1: Write the Compose migration plan

You join as Android lead. The app has 180 screens, almost all Fragments with XML layouts, 14 engineers in four squads, a monthly feature roadmap that cannot pause, and a startup time that product already complains about. Leadership asks for "a plan to move to Compose". Write the one-page plan: phases, what each squad does, what you measure, and how you know you are done.

#### Solution

**Goal stated in user terms:** faster feature delivery on new screens and better accessibility and polish, without regressing startup or scroll performance. "Move to Compose" is the means, not the goal.

**Phase 0, two to three weeks, platform pair:** baselines first (cold startup TTID and TTFD, frame timing on the three busiest lists, measured with Macrobenchmark on a low-end reference device), then the foundations: Compose BOM and compiler plugin in the convention plugins, the design system tokens and ten core components with screenshot tests, a theme bridge so Compose and View screens match, Baseline Profile generation in CI, and an ADR: "new screens in Compose, existing screens migrate when substantially changed".

**Phase 1, one quarter, all squads:** every new screen is Compose hosted in a Fragment through `ComposeView`. Each squad also migrates one leaf screen it is already changing, paired with the platform pair. A weekly review of recomposition counts and compiler reports for the first few screens catches stability mistakes early.

**Phase 2, ongoing:** migrate on touch, plus one focused push per quarter where a screen has a measured problem (jank, accessibility bugs). Lists move once the team is comfortable with keys and `contentType`.

**Phase 3, per flow:** when a flow is fully Compose, move its navigation into a Compose navigation host and delete its Fragments.

**Measures, reviewed per release:** share of screens in Compose, startup and frame metrics against baseline (any regression blocks the train until explained), accessibility issues found in testing, and squad feedback on delivery time.

**Done:** no new XML layouts for two quarters, the remaining Views are either untouched stable screens or deliberate `AndroidView` wrappers for SDKs, and the theme bridge is deleted.

The trade-off to state: this takes longer than a rewrite on paper, but it never stops the roadmap and every step is reversible.

### Problem 2: Decide whether to advance a staged rollout

Your release is at 5 percent. After 24 hours: 80,000 sessions, user-perceived crash rate 0.42 percent, ANR rate 0.31 percent. The previous release, over the same window, had 0.30 percent crashes and 0.29 percent ANRs. Using the `RolloutGate` from the code examples, what is the decision, and what do you do next?

#### Solution

Walk the rules in order:

1. Sessions: 80,000 is at least 50,000, so there is enough data.
2. Play thresholds: crash 0.42 percent is below 1.09 percent, ANR 0.31 percent is below 0.47 percent. No halt on absolute values.
3. Relative crash regression: the limit is 0.30 times 1.2, which is 0.36 percent. 0.42 percent is above it, so the gate returns `Halt("Crash rate regressed against the previous release")`.

So the decision is to halt, even though the app is far from Play's threshold. That is the point of a relative gate: a 40 percent jump in crashes is a real regression that will become a big number at 100 percent.

Next steps: halt the rollout so no new users get it; look at new crash clusters that exist only in this version (sort by "new in this release"), check whether one cluster explains the difference; if it sits behind a flag, turn the flag off and watch the rate for a few hours, then resume; if not, fix on the release branch and ship a new build with a higher `versionCode` to 1 percent.

Trade-off to mention: a relative gate on small numbers can be noisy, which is why the sessions minimum exists and why a human release owner confirms a halt rather than a script deciding alone.

### Problem 3: Make the business case for faster CI

Pull request CI takes 32 minutes. Your team has 20 engineers; on average each pushes 6 times a day to open PRs and waits for about half of those runs before continuing. You believe two weeks of work for two engineers would bring CI to 12 minutes. Make the case in numbers product and leadership understand.

#### Solution

Estimate the waiting time that disappears, then compare it to the cost.

- Runs waited on per day: 20 engineers times 6 pushes times 0.5 = 60 waited runs a day.
- Minutes saved per waited run: 32 minus 12 = 20 minutes.
- Time saved: 60 times 20 = 1,200 minutes a day, which is 20 engineer-hours a day, roughly 100 engineer-hours a week.
- Cost: 2 engineers times 2 weeks, about 160 engineer-hours once.

Payback is under two weeks, before counting the harder-to-measure gains: fewer context switches, smaller PRs because pushing is cheap, and faster hotfixes during incidents.

How to present it: lead with the outcome ("about 100 engineer-hours a week back, paid back in under two weeks"), show the assumptions openly so they can be challenged (the 0.5 waiting factor is the weakest number, so say how you would measure it from CI logs), and commit to a check after a month with the real CI duration. The concrete work behind it: remote build cache populated from `main`, configuration cache, tests only for affected modules on PRs, instrumented tests sharded with Gradle Managed Devices, and removing kapt from the slowest modules.

## Recap

- Answer with context, approach, example, result, lesson; most of the time goes to approach and one real example.
- Match process to reversibility: decide in the PR when cheap to reverse, write an ADR when not, and back each ADR with a default such as a convention plugin or lint rule.
- Every migration (Views to Compose, Rx to coroutines, kapt to KSP, monolith to modules) uses the same skeleton: measure, boundary, new code in the new way, migrate on touch, lock in, delete.
- AGP 9 and target SDK upgrades are small projects with checklists, not version bumps; set `targetSdk` explicitly.
- Build speed comes from structure (modules, `implementation`), KSP, the configuration and build caches, and CI that runs only what changed.
- Android incidents need mitigations prepared in advance: halted staged rollouts, remote flags, kill switches, forced upgrades; Play cannot roll back a release.
- Gate rollouts on crash and ANR rates against both Play's thresholds (1.09 and 0.47 percent) and the previous release.
- Raise `minSdk` with your own user and revenue data; keep `minSdk`, `targetSdk` and `compileSdk` distinct.
- Every SDK gets a scorecard (startup cost, wake locks, size, 16 KB pages, R8 rules, data collection), a wrapper and an exit plan.
- On cross-platform, start from business constraints, avoid rewrites, and keep Android-specific surfaces native.
