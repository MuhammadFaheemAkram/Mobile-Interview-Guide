---
title: Modularization Strategies
summary: "Why and how to split an Android app into Gradle modules: build speed mechanics, feature versus layer slicing, api and impl modules, dependency graph rules, navigation and DI across modules, dynamic feature modules, measuring build time and migrating a monolith."
level: senior
tags: [android, gradle, modularization, architecture, feature-modules, dynamic-features, build-performance, navigation]
checked: 2026-12-23
---

## Overview

The team spent three months turning one Gradle module into 41. Then a developer adds one flag to `FeatureFlags`, a data class in `:core:common`, and presses Run:

```text
> Task :core:common:compileDebugKotlin
> Task :feature:cart:compileDebugKotlin
> Task :feature:search:compileDebugKotlin
  (35 more compile tasks)
BUILD SUCCESSFUL in 2m 06s
```

Before the split, the same edit took just as long. Every feature reads its flags from this class, so one new property changes a public signature that they all use. Kotlin recompiles only the files that use it, but the tasks of 38 modules still have to run. A change to a private function in `:feature:cart` compiles one module. Which changes stop at a module's border, and which cross it, decides whether the work pays off.

Modularization means splitting one Gradle module (`:app` with everything in it) into many: feature modules, core modules, API modules, test helpers. Done well it gives a large team **faster builds** (smaller compilation units, parallelism, cache hits, compile avoidance), **ownership** (a team owns `:feature:checkout` and its reviewers), and **encapsulation** enforced by the compiler (`internal` and module dependencies, not code review alone).

Done badly it gives hundreds of tiny modules with configuration overhead, and features that depend on each other in a web.

Interviewers ask about it in senior and lead rounds and in "design a super-app". They want the mechanism behind the build speed claim, clear rules for the dependency graph, a concrete answer for navigation and DI across modules, an honest view of dynamic feature modules, and a migration plan that does not stop feature work.

Gradle basics (`implementation` versus `api`, configuration cache) belong to "Gradle, KTS & Version Catalogs"; convention plugins to "Build Variants, Flavors & Convention Plugins"; signing and Play delivery mechanics to the Release section.

## How it works under the hood

### Where the build speed actually comes from

"Modules make builds faster" is only true for specific reasons. Knowing them lets you design modules that actually help.

1. **Compile avoidance.** When a module changes, Gradle checks whether its **ABI** (public and protected signatures, inline function bodies, constants) changed. If only a private implementation changed, dependents do not recompile. Kotlin's incremental compilation uses classpath snapshots for the same purpose. So a change inside `:feature:search:impl` recompiles one module; the same change in a monolith recompiles one large unit, with more files affected.
2. **Fan-out.** The cost of a change is the module plus everything that depends on it and must recompile. A leaf feature module has a fan-out near zero. A `:core:model` used by 80 modules, edited in a way that changes its ABI, runs the compile tasks of 80 modules again. Inside each module, Kotlin's incremental compilation recompiles only the files that the change affects.
3. **Parallelism.** Gradle runs tasks of independent modules in parallel (`org.gradle.parallel=true`). A monolith's `compileDebugKotlin` is one task on one worker; 40 independent modules can use every core. A long dependency **chain** limits this: the critical path through the graph sets the minimum build time.
4. **Build cache.** Task outputs are cached by inputs. With many modules, most are unchanged after a pull and come from the local or remote cache. In a monolith one changed file invalidates the single big compile task.
5. **Non-transitive R classes.** Since AGP 8.0, `android.nonTransitiveRClass` is on by default: each module's `R` contains only its own resources. A resource change no longer regenerates and recompiles every downstream `R`.

```mermaid
flowchart TD
  M["core:model, ABI change"] --> D["core:data"]
  M --> DO["core:domain"]
  M --> UI["core:ui"]
  D --> F1["feature:search:impl"]
  D --> F2["feature:cart:impl"]
  DO --> F1
  DO --> F2
  UI --> F1
  UI --> F2
  F1 --> APP["app"]
  F2 --> APP
  X["feature:search:impl, private change"] -.->|"only itself and app packaging"| APP
```

The diagram is the whole design argument: put code that changes often in **leaves** (feature impl modules), and keep the widely depended-on modules (models, design system, interfaces) **small and stable**.

| Change | Recompiles in a good modular graph | Recompiles in a monolith |
| --- | --- | --- |
| Private function body in a feature impl | That module, then dex and package | The whole app module's Kotlin compilation, incrementally |
| Public signature in a feature API module | API module plus its direct users | Same as above |
| Inline function or `const val` in a core module | Every module that uses it | Same as above |
| A string resource in a feature | That module's resources | App resources and `R` |

> [!NOTE]
> Modularization has a cost too: each module adds configuration time, extra tasks (manifest merge, resource processing, lint) and some overhead per task. Hundreds of very small modules can make configuration dominate. Configuration cache removes most of that cost on repeated builds, which is why large modular builds treat it as mandatory.

### Ways to slice an app

| Strategy | Example modules | Strengths | Weaknesses |
| --- | --- | --- | --- |
| By layer | `:data`, `:domain`, `:presentation` | Easy first step, mirrors Clean Architecture | Every feature change touches every module; no ownership; poor parallelism and fan-out |
| By feature | `:feature:search`, `:feature:cart` | Ownership, leaves change, parallel builds, matches teams | Needs rules for sharing and navigation; duplication risk |
| Hybrid (the usual answer) | `:feature:*` (api, impl) plus `:core:*` (data, network, database, ui, model, testing) | Features as leaves, shared infrastructure in stable core modules | Core modules must be kept small and cohesive |
| By team or product area | `:checkout:*` grouping several features | Matches large organisations | Boundaries follow the org chart, which changes |

Google's guidance and Now in Android use the hybrid: feature modules for UI and screen logic, core modules for data, domain, design system and shared models, with features depending on core and never on each other.

### Module types in a mature project

| Module type | Contains | Depends on | Who depends on it |
| --- | --- | --- | --- |
| `:app` | Application class, DI root, navigation host, wiring | Everything it assembles | Nobody |
| `:feature:x:api` | Navigation keys, public interfaces, small models | `:core:model` at most | Other features' impl modules, `:app` |
| `:feature:x:impl` | Screens, ViewModels, feature DI module | Its own api, other features' api, core modules | Only `:app` |
| `:core:data` | Repositories, sync | `:core:network`, `:core:database`, `:core:model` | Features |
| `:core:ui` / `:core:designsystem` | Theme, components | Compose | Features |
| `:core:model` | Plain Kotlin domain types | Nothing Android | Almost everyone, so keep it tiny |
| `:core:testing` | Fakes, rules, test data builders | Core interfaces | Test source sets only |
| `:sample:x` | A small app that runs one feature | That feature impl | Nobody |

Pure Kotlin modules (`kotlin("jvm")` or KMP) where possible: they build faster than Android library modules (no resources, manifest or dexing steps), run unit tests on the JVM without Android plumbing and are ready for KMP if the team goes there.

### The api and impl split

When feature A needs something from feature B (navigate to it, ask it a question), depending on B's implementation creates coupling and a fan-out problem: every change in B recompiles A. The split solves it:

```mermaid
flowchart LR
  CA["feature:cart:api, CartKey, CartCountProvider"] --> CI["feature:cart:impl"]
  CA --> KI["feature:checkout:impl"]
  KA["feature:checkout:api, CheckoutKey"] --> KI
  KA --> CI
  CI --> APP["app"]
  KI --> APP
```

- The **api** module is small, stable and changes rarely: keys, interfaces, tiny value types.
- The **impl** module implements the interfaces and contains the screens; it is `internal` by default.
- An impl may depend on **other features' api modules**, never on their impl.
- Only `:app` depends on impl modules, and it binds interfaces to implementations through DI.

This is dependency inversion at module level. The same trick breaks would-be cycles: cart and checkout each need the other, but each impl depends only on the other's api, so the graph stays acyclic.

Not every feature needs the split. A feature nobody else references needs only one module. Add the api module when the first cross-feature dependency appears.

### Dependency graph rules and how to enforce them

The rules most large Android codebases converge on:

1. The graph is acyclic (Gradle fails on project cycles anyway, but people work around it with reflection or service locators; do not).
2. `:feature:*:impl` never depends on another `:feature:*:impl`.
3. Only `:app` (and test or sample apps) depends on impl modules.
4. `:core:*` never depends on `:feature:*`.
5. `:core:model` and other widely used modules depend on nothing Android-specific and nothing heavy.
6. Prefer `implementation` to `api`; `api` re-exports a dependency's ABI and widens fan-out.
7. Keep the graph shallow: the longest path from `:core:model` to `:app` is the critical path of a clean build.

Rules that live only in a wiki get broken. Enforce them in the build:

| Tool | What it does |
| --- | --- |
| A check task in a convention plugin | Fails if a module's project dependencies violate the naming rules above |
| Module Graph Assert plugin (`com.jraska.module.graph.assertion`) | Declarative rules (`restricted`, `allowed`, `maxHeight`) checked in CI |
| Dependency Analysis Gradle Plugin (`com.autonomousapps.dependency-analysis`) | Finds unused dependencies, `api` that should be `implementation`, and used transitive dependencies that should be declared |
| Kotlin `internal` and `explicitApi()` | Keeps implementation types out of a module's public API |
| Lint and detekt custom rules | Catches forbidden imports in code |

### Navigation between feature modules

A feature cannot import another feature's screen, so navigation needs a contract that lives in api modules.

**Navigation 3** (stable since November 2025) fits modularization well because the back stack is just a list of keys you own:

- Each feature's api module declares its keys: `@Serializable data object CartKey : NavKey`.
- Each impl module contributes a piece of the entry provider (key to composable) into a DI multibinding set.
- `:app` collects all contributions and builds one `NavDisplay`.
- A feature navigates by adding another feature's **key** to the back stack through a small `Navigator` interface from a core module. It never sees the other feature's composables.

**Navigation Compose (Nav2)** works similarly: type-safe route classes in api modules, and each impl module exposes a `NavGraphBuilder.cartGraph()` extension that only `:app` calls. Feature A navigates through a callback or a navigator interface to a route type from B's api module.

**Deep links** are a second contract: a URI scheme handled in `:app` or a routing module that maps URIs to keys, so external entry points do not depend on feature internals.

### Dependency injection across modules

Hilt aggregates `@Module` and `@InstallIn` declarations from every module on the app's classpath at compile time, so an impl module can declare its own bindings and contributions (`@Binds`, `@IntoSet`) without `:app` listing them. That is what makes the api/impl pattern cheap with Hilt: `:app` depends on the impl and Hilt discovers its modules.

Koin does the same at runtime by loading modules in `:app`; manual DI has `:app` construct implementations and pass them down.

Two constraints: Hilt does not support dynamic feature modules directly (the base module cannot see the feature's classes at compile time), so dynamic features use Dagger components that depend on an `@EntryPoint` interface from the base. And DI aggregation has a build cost: Hilt's aggregation runs in the app module, so very large graphs show up there in build scans.

### Dynamic feature modules and Play Feature Delivery

A dynamic feature module (`com.android.dynamic-feature`) is a module delivered as separate split APKs from an Android App Bundle. Play Feature Delivery supports these modes:

| Mode | Delivered | Typical use |
| --- | --- | --- |
| Install-time | With the base install (can be uninstalled later if the manifest marks it `removable`) | Large but always needed parts you still want to remove later |
| On-demand | When the app requests it with `SplitInstallManager` | Rarely used features: a document scanner, an AR try-on, a support centre |
| Conditional | At install time if the device matches conditions (features such as camera or AR, country, minimum API level) | Device-specific capabilities |
| Instant | For Google Play Instant experiences | None: Google Play stopped serving instant apps in December 2025 |

The mechanics that interviewers probe:

- **The dependency is inverted.** A dynamic feature depends on `:app`, and `:app` lists it in `dynamicFeatures`. The base cannot reference the feature's classes at compile time; it reaches them by reflection, `ServiceLoader`, or by navigating to an Activity by class name. That needs keep rules for the entry classes.
- **SplitCompat.** After an on-demand install, an already running app must call `SplitCompat.install(context)` (or extend `SplitCompatApplication`) and `SplitCompat.installActivity` in feature Activities so the new code and resources are visible without a restart.
- **States and failures.** The install goes through pending, downloading, installing, installed, or failed, and can require user confirmation for large downloads. Network, storage and "app not installed from Play" are real failure modes, so the UI needs progress, retry and cancel.
- **Testing.** Locally with `bundletool build-apks --local-testing` and `bundletool install-apks`, and end to end with internal app sharing or the internal testing track.
- **Costs.** Navigation, DI, resources (the feature's title must be in the base), testing and release complexity all go up. Hilt does not work in dynamic features.

```mermaid
sequenceDiagram
  participant UI as ViewModel
  participant SIM as SplitInstallManager
  participant Play as PlayStore
  participant App as RunningApp
  UI->>SIM: startInstall, module scanner
  SIM->>Play: request split APKs
  Play-->>SIM: PENDING then DOWNLOADING with bytes
  SIM-->>UI: progress updates
  Play-->>SIM: INSTALLED
  SIM-->>UI: INSTALLED
  UI->>App: SplitCompat makes code and resources visible
  UI->>App: navigate to scanner entry by class name
```

The senior judgement: on-demand delivery is worth it when a feature is **large** (native libraries, ML models, big assets) **and used by a minority** of users. For ordinary screens, the gain is small and the complexity is permanent. Size wins from App Bundles (per-ABI, per-density and per-language splits) come for free without dynamic features. Large assets alone are better served by Play Asset Delivery.

### Measuring build time

Opinions about build speed are cheap; measurements decide. The tools:

| Tool | Answers | Notes |
| --- | --- | --- |
| Build scans (`--scan`, Develocity) | Timeline, critical path, configuration time, cache hits and misses with reasons, dependency resolution | `--scan` publishes to Gradle's public server; companies use a self-hosted Develocity instance for private code |
| Gradle Profiler | Reproducible benchmarks of scenarios: clean build, ABI change in a core module, non-ABI change in a feature, resource change | Scenario options such as `apply-abi-change-to` and `apply-non-abi-change-to` |
| Android Studio Build Analyzer | Plugins and tasks that dominate, tasks that always run, configuration cache issues | Good first look on a laptop |
| `--profile` | HTML report of task times for one build | Quick and local |
| CI metrics | Trend of p50 and p90 build times, cache hit rate | Catches regressions over weeks |

What to measure for a modularization decision: **incremental build time after a typical change** (that is what engineers feel dozens of times a day), configuration time, remote cache hit rate on CI, and fan-out of the most frequently changed modules. Clean build time matters less.

### Migrating a monolith

The workable approach is incremental, bottom-up, and mechanical:

```mermaid
stateDiagram-v2
  state "Measure and set rules" as S1
  state "Conventions and build-logic" as S2
  state "Extract core leaves: model, network, database, designsystem" as S3
  state "Extract first feature as pilot" as S4
  state "Extract features by team, api only when needed" as S5
  state "Shrink app to wiring" as S6
  [*] --> S1
  S1 --> S2
  S2 --> S3
  S3 --> S4
  S4 --> S5
  S5 --> S6
  S6 --> [*]
```

1. **Measure** the baseline (build scans, Gradle Profiler scenarios), agree on target rules and module naming.
2. **Build infrastructure first**: convention plugins, version catalog, configuration cache, graph checks. Without them, 30 new modules mean 30 drifting scripts.
3. **Extract from the bottom**: code with no dependencies on the rest of the app (models, utilities, network client, design system). This is also where untangling happens: break cycles with interfaces before moving code.
4. **Pilot one feature** end to end, including navigation and DI patterns, and write them down as the template.
5. **Extract features team by team**, in mechanical PRs (move code, change visibility, no behaviour changes), each verified by tests and an APK comparison.
6. **Shrink `:app`** to the Application class, DI root, navigation host and wiring.

The most common blocker is a "god" object (a `Utils`, a base Activity, a giant `AppComponent` or a session singleton) that everything touches. It has to be split behind interfaces before features can move. Budget for it.

## Code examples

### Module layout in `settings.gradle.kts`

```kotlin
// settings.gradle.kts
pluginManagement { includeBuild("build-logic") }
enableFeaturePreview("TYPESAFE_PROJECT_ACCESSORS")

rootProject.name = "shop"

include(":app")

// Core: small, stable, widely used
include(
    ":core:model",        // pure Kotlin
    ":core:common",       // dispatchers, result types; kept deliberately tiny
    ":core:network",
    ":core:database",
    ":core:data",
    ":core:designsystem",
    ":core:navigation",   // Navigator interface only
    ":core:testing",
)

// Features: api modules only where another feature needs them
include(
    ":feature:search:impl",
    ":feature:cart:api", ":feature:cart:impl",
    ":feature:checkout:api", ":feature:checkout:impl",
    ":feature:profile:impl",
)

// Sample app to run the checkout feature in isolation
include(":sample:checkout")
```

### A feature api module

```kotlin
// feature/cart/api/build.gradle.kts
plugins {
    alias(libs.plugins.myapp.jvm.library)          // pure Kotlin: faster, no Android tasks
    alias(libs.plugins.kotlin.serialization)
}

dependencies {
    api(libs.androidx.navigation3.runtime)         // NavKey is part of this module's ABI
    implementation(libs.kotlinx.serialization.core)
}
```

```kotlin
// feature/cart/api/src/main/kotlin/com/example/feature/cart/api/CartApi.kt
package com.example.feature.cart.api

import androidx.navigation3.runtime.NavKey
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.Serializable

// Navigation contract: other features add this key to the back stack
@Serializable
data object CartKey : NavKey

// Query contract: other features can show the cart badge without depending on cart impl
interface CartCountProvider {
    val itemCount: Flow<Int>
}
```

If `navigation3-runtime` is an Android library in your version, make the api module an Android library instead; the point is that it stays small and has no UI.

### A feature impl module contributing navigation entries through Hilt

```kotlin
// core/navigation/src/main/kotlin/com/example/core/navigation/Navigation.kt
package com.example.core.navigation

import androidx.navigation3.runtime.EntryProviderScope
import androidx.navigation3.runtime.NavKey

// Each feature contributes a lambda that registers its entries
typealias EntryProviderInstaller = EntryProviderScope<NavKey>.() -> Unit

interface Navigator {
    fun goTo(key: NavKey)
    fun goBack()
}
```

```kotlin
// feature/cart/impl/src/main/kotlin/com/example/feature/cart/impl/di/CartModule.kt
package com.example.feature.cart.impl.di

import com.example.core.navigation.EntryProviderInstaller
import com.example.core.navigation.Navigator
import com.example.feature.cart.api.CartCountProvider
import com.example.feature.cart.api.CartKey
import com.example.feature.cart.impl.CartScreen
import com.example.feature.cart.impl.RoomCartCountProvider
import com.example.feature.checkout.api.CheckoutKey
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.components.ActivityRetainedComponent
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet

@Module
@InstallIn(SingletonComponent::class)
internal interface CartBindings {
    @Binds
    fun bindCartCount(impl: RoomCartCountProvider): CartCountProvider
}

@Module
@InstallIn(ActivityRetainedComponent::class)
internal object CartNavigationModule {
    @Provides
    @IntoSet
    fun provideCartEntries(navigator: Navigator): EntryProviderInstaller = {
        entry<CartKey> {
            CartScreen(
                // Cart knows only checkout's key, from :feature:checkout:api
                onCheckout = { navigator.goTo(CheckoutKey) },
            )
        }
    }
}
```

`CartScreen`, `RoomCartCountProvider` and the DI modules are `internal`; nothing in `:feature:cart:impl` is visible to other features even if someone adds a dependency by mistake.

### The app module assembling the graph

```kotlin
// app/src/main/kotlin/com/example/shop/MainActivity.kt
package com.example.shop

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.ui.NavDisplay
import com.example.core.navigation.EntryProviderInstaller
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    // Every impl module on the classpath contributed one installer
    @Inject lateinit var entryInstallers: Set<@JvmSuppressWildcards EntryProviderInstaller>
    @Inject lateinit var navigator: AppNavigator   // owns the back stack, implements Navigator

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            AppNavHost(navigator, entryInstallers)
        }
    }
}

@Composable
private fun AppNavHost(
    navigator: AppNavigator,
    installers: Set<EntryProviderInstaller>,
) {
    NavDisplay(
        backStack = navigator.backStack,
        onBack = { navigator.goBack() },
        entryProvider = entryProvider<NavKey> {
            installers.forEach { install -> install() }
        },
    )
}
```

```kotlin
// app/build.gradle.kts
dependencies {
    // Only the app sees impl modules
    implementation(projects.feature.search.impl)
    implementation(projects.feature.cart.impl)
    implementation(projects.feature.checkout.impl)
    implementation(projects.feature.profile.impl)
}
```

Adding a feature is now: create the modules, add one line here, and the entries appear. Removing a feature is the reverse, and the compiler tells you who still uses its api.

### Enforcing graph rules in a convention plugin

```kotlin
// build-logic/convention/src/main/kotlin/ModuleGraphRulesPlugin.kt
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.ProjectDependency

class ModuleGraphRulesPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        val self = path
        val checkTask = tasks.register("checkModuleGraph") {
            group = "verification"
            // Capture plain strings at configuration time: configuration-cache friendly
            val deps: List<String> = configurations
                .filter { it.name.endsWith("implementation", ignoreCase = true) || it.name == "api" }
                .flatMap { conf -> conf.dependencies.withType(ProjectDependency::class.java).map { it.path } }
                .distinct()

            doLast {
                val violations = deps.mapNotNull { dep -> violation(self, dep) }
                if (violations.isNotEmpty()) {
                    throw GradleException("Module graph rules broken in $self:\n" + violations.joinToString("\n"))
                }
            }
        }
        tasks.matching { it.name == "check" }.configureEach { dependsOn(checkTask) }
    }
}

// Top-level, so the doLast action does not capture the plugin instance
// (the configuration cache cannot serialize it)
private fun violation(from: String, to: String): String? = when {
    from.startsWith(":feature:") && from.endsWith(":impl") &&
        to.startsWith(":feature:") && to.endsWith(":impl") ->
        "$from -> $to: features may depend only on other features' :api modules"
    from.startsWith(":core:") && to.startsWith(":feature:") ->
        "$from -> $to: core modules must not depend on features"
    to.endsWith(":impl") && from != ":app" && !from.startsWith(":sample:") ->
        "$from -> $to: only :app and sample apps may depend on :impl modules"
    else -> null
}
```

`ProjectDependency.path` exists in recent Gradle versions (8.11 and later; older ones used `dependencyProject.path`, which reached into another project and is gone in Gradle 9). Reading configurations inside the `register` block is a simplification; a production version declares the dependency list as a task input, as a provider, so it also sees dependencies added later. The Module Graph Assert plugin gives the same result declaratively if you prefer a maintained tool.

### Dynamic feature module and on-demand install

```kotlin
// app/build.gradle.kts
android {
    dynamicFeatures += setOf(":feature:scanner")
}
dependencies {
    implementation(libs.play.feature.delivery)     // com.google.android.play:feature-delivery
}
```

```kotlin
// feature/scanner/build.gradle.kts
plugins {
    id("com.android.dynamic-feature")
}
android {
    namespace = "com.example.feature.scanner"
}
dependencies {
    implementation(project(":app"))                // inverted: the feature depends on the base
    implementation(libs.opencv)                    // the large native dependency we want off the base APK
}
```

```xml
<!-- feature/scanner/src/main/AndroidManifest.xml -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:dist="http://schemas.android.com/apk/distribution">

    <!-- The title string must live in the base module -->
    <dist:module dist:title="@string/feature_scanner_title">
        <dist:delivery>
            <dist:on-demand />
        </dist:delivery>
        <dist:fusing dist:include="false" />
    </dist:module>

    <application>
        <activity android:name=".ScannerActivity" android:exported="false" />
    </application>
</manifest>
```

```kotlin
// app/src/main/kotlin/com/example/shop/scanner/ScannerInstaller.kt
package com.example.shop.scanner

import com.google.android.play.core.splitinstall.SplitInstallException
import com.google.android.play.core.splitinstall.SplitInstallManager
import com.google.android.play.core.splitinstall.SplitInstallRequest
import com.google.android.play.core.splitinstall.SplitInstallSessionState
import com.google.android.play.core.splitinstall.SplitInstallStateUpdatedListener
import com.google.android.play.core.splitinstall.model.SplitInstallErrorCode
import com.google.android.play.core.splitinstall.model.SplitInstallSessionStatus
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import javax.inject.Inject

sealed interface ModuleInstallState {
    data object Installed : ModuleInstallState
    data class Downloading(val downloaded: Long, val total: Long) : ModuleInstallState
    data class NeedsConfirmation(val state: SplitInstallSessionState) : ModuleInstallState
    data class Failed(val errorCode: Int) : ModuleInstallState
    data object Canceled : ModuleInstallState
    data object Pending : ModuleInstallState
}

class ScannerInstaller @Inject constructor(
    private val manager: SplitInstallManager,
) {
    fun install(module: String = "scanner"): Flow<ModuleInstallState> = callbackFlow {
        if (module in manager.installedModules) {
            trySend(ModuleInstallState.Installed)
            close()
            return@callbackFlow
        }

        val listener = SplitInstallStateUpdatedListener { state ->
            // Match by module, not session id: updates can arrive before startInstall returns the id
            if (module !in state.moduleNames()) return@SplitInstallStateUpdatedListener
            val mapped = when (state.status()) {
                SplitInstallSessionStatus.DOWNLOADING ->
                    ModuleInstallState.Downloading(state.bytesDownloaded(), state.totalBytesToDownload())
                SplitInstallSessionStatus.REQUIRES_USER_CONFIRMATION ->
                    ModuleInstallState.NeedsConfirmation(state)
                SplitInstallSessionStatus.INSTALLED -> ModuleInstallState.Installed
                SplitInstallSessionStatus.FAILED -> ModuleInstallState.Failed(state.errorCode())
                SplitInstallSessionStatus.CANCELED -> ModuleInstallState.Canceled
                else -> ModuleInstallState.Pending
            }
            trySend(mapped)
            when (mapped) {
                is ModuleInstallState.Installed, is ModuleInstallState.Failed, is ModuleInstallState.Canceled -> close()
                else -> Unit
            }
        }

        manager.registerListener(listener)
        val request = SplitInstallRequest.newBuilder().addModule(module).build()
        manager.startInstall(request)
            .addOnFailureListener { e ->
                val code = (e as? SplitInstallException)?.errorCode ?: SplitInstallErrorCode.INTERNAL_ERROR
                trySend(ModuleInstallState.Failed(code))
                close()
            }

        // Unregister when the collector goes away, for example the screen closes
        awaitClose { manager.unregisterListener(listener) }
    }
}
```

The base launches the feature by class name, since it cannot import it:

```kotlin
// After INSTALLED. SplitCompat must have been installed in the Application or base Activity.
val intent = Intent().setClassName(context.packageName, "com.example.feature.scanner.ScannerActivity")
context.startActivity(intent)
```

Things this example leaves for production: showing the confirmation dialog, cancelling with `cancelInstall(sessionId)` (the id comes from `startInstall`), deferred uninstall, and showing a fallback when the app was not installed from Play.

### Test fixtures and a shared testing module

```kotlin
// core/data/build.gradle.kts
plugins {
    alias(libs.plugins.myapp.android.library)
}
android {
    namespace = "com.example.core.data"
    testFixtures { enable = true }   // src/testFixtures: fakes published alongside the module
}
```

```kotlin
// core/data/src/testFixtures/kotlin/com/example/core/data/FakeCartRepository.kt
package com.example.core.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

// Lives next to the interface it fakes, so it changes in the same pull request
class FakeCartRepository : CartRepository {
    private val items = MutableStateFlow<List<CartItem>>(emptyList())
    override fun observeItems(): Flow<List<CartItem>> = items
    override suspend fun add(item: CartItem) { items.update { it + item } }
}
```

```kotlin
// feature/cart/impl/build.gradle.kts
dependencies {
    testImplementation(testFixtures(projects.core.data))
}
```

Test fixtures keep fakes next to the interfaces they implement, so a modular codebase does not end up with five slightly different `FakeCartRepository` copies in five feature modules.

## Pitfalls and interview traps

> [!TRAP]
> **"Modularization always makes builds faster."** It makes **incremental** builds faster when changes land in modules with small fan-out and the graph allows parallelism. A layered split (`:data`, `:domain`, `:ui`) where every change touches all three, or a deep chain of modules, can make builds slower than the monolith because of extra configuration and per-module tasks. Measure with Gradle Profiler scenarios before and after.

> [!TRAP]
> **"Put shared things in `:core:common`."** A grab-bag module that everything depends on becomes the module that changes most and recompiles everything. Split core by reason to change (`:core:model`, `:core:network`, `:core:designsystem`) and keep each small. A widely used module should be stable, not convenient.

> [!TRAP]
> **"Feature A needs feature B's screen, so A depends on B."** Feature impl modules never depend on each other. Navigation goes through keys or routes in B's api module, and B's implementation is bound by `:app`. Otherwise you get cycles, fan-out and teams that cannot change their code without breaking others.

> [!TRAP]
> **"Use `api` so consumers get everything they need."** `api` puts a dependency's ABI on every consumer's compile classpath, so a change there recompiles all of them. Use `implementation` by default and `api` only when the dependency's types appear in your public signatures. The Dependency Analysis Gradle Plugin finds the wrong ones.

> [!TRAP]
> **"Dynamic feature modules for every feature, to make the app smaller."** Most of the size win comes from App Bundle configuration splits, R8 and resource shrinking, available without dynamic features. On-demand modules add install states, failure handling, reflection-based entry points, keep rules, Hilt incompatibility and testing complexity. Use them for large features used by a minority of users.

> [!WARNING]
> **An on-demand feature that works in debug and crashes in release.** The base reaches the feature's entry class by name, so R8 in the feature module can rename or remove it unless a keep rule protects it. And without `SplitCompat`, code and resources installed after launch are not visible until restart. Test on-demand installs from a release-like bundle with `bundletool --local-testing` or internal app sharing before every release.

> [!WARNING]
> **Hidden coupling survives the split.** Moving files into modules without changing visibility leaves everything `public`, and a shared `BaseActivity`, event bus or singleton session object reconnects all modules at runtime. Make impl modules `internal` by default (consider `explicitApi()` for api modules) and remove global mutable state during the migration, or the modules exist only on paper.

## Interview questions

### Q1. Why modularize an Android app? What do you actually gain?

Three things. **Build speed**: smaller compilation units, compile avoidance when a module's ABI does not change, parallel task execution across independent modules and better build cache reuse, so the incremental build after a typical change is faster. **Ownership**: a team owns a set of modules, their reviewers and their code style, and can change internals freely. **Encapsulation**: `internal` visibility and explicit module dependencies let the compiler enforce architecture instead of code review.

Secondary gains: sample apps that run one feature in isolation, clearer test boundaries, the option of on-demand delivery, and a path to sharing pure Kotlin modules with KMP.

The costs are real: build configuration overhead per module, navigation and DI plumbing, and up-front migration work. For a three-person team with a small app, a single module with packages may be the right answer.

### Q2. Explain the mechanism by which modules speed up builds.

When a module changes, Gradle computes whether its **ABI** changed: public signatures, inline function bodies, constants. If not, dependents skip recompilation (compile avoidance), and Kotlin's classpath snapshot based incremental compilation does the same. So the cost of a change is the changed module plus its recompiled dependents (its fan-out).

Independent modules also compile in parallel, and unchanged modules come from the build cache. Since AGP 8.0, non-transitive R classes mean a resource change only affects the module that owns it.

The design consequence: code that changes often belongs in leaves with no dependents (feature impl modules); modules everyone depends on must be small and stable. The critical path (the longest chain in the graph) sets the floor for a clean build, so keep the graph wide and shallow.

### Q3. By feature or by layer?

By feature, with shared core modules. Layer modules (`:data`, `:domain`, `:presentation`) look clean but every feature change touches all three, there is no ownership boundary, parallelism is limited to three modules, and every module changes all the time.

Feature modules make features leaves that change independently and map to teams. Inside a feature you can still keep layers as packages, or split a big feature into `:feature:x:data` and `:feature:x:ui` if its build time justifies it. Shared infrastructure (network, database, design system, models) lives in `:core:*` modules that features depend on. That hybrid is what Now in Android and Google's modularization guide describe.

### Q4. What is the api/impl split and when do you need it?

An api module holds a feature's public contract: navigation keys or routes, interfaces other features may call, small value types. The impl module holds screens, ViewModels and implementations, all `internal`. Other features depend on the api module only; `:app` depends on the impl and binds implementations in DI.

You need it when another feature has to reference this one: to navigate to it, or to ask it something ("cart item count"). Without it, feature A depends on feature B's impl, every change in B recompiles A, and two features that reference each other create a cycle.

You do not need it for features nobody references. Adding api modules everywhere doubles the module count for no gain; add one when the first cross-feature dependency appears.

> [!SENIOR]
> Frame it as dependency inversion at the module level: high-level features depend on abstractions owned by the feature that provides them, and the composition root (`:app`) chooses implementations. It is also what enables sample apps and fake implementations in tests.

### Q5. What rules would you enforce on the module graph, and how?

Acyclic. Feature impl modules never depend on other impl modules, only on api and core modules. Only `:app` and sample apps depend on impl. Core never depends on features. Widely used modules stay pure Kotlin and small. `implementation` by default, `api` only for types in public signatures. A maximum graph height so the critical path stays short.

Enforcement is in the build, not the wiki: a check task in a convention plugin or the Module Graph Assert plugin fails CI on forbidden edges; the Dependency Analysis Gradle Plugin flags unused and wrongly scoped dependencies; `internal` visibility and `explicitApi()` keep implementation types out of public APIs; a lint or detekt rule catches forbidden imports. Rules that are not checked erode within a few months on a large team.

### Q6. How do feature modules navigate to each other?

Through a contract in api modules, never by importing screens. With Navigation 3, each feature's api module declares `@Serializable` keys implementing `NavKey`; each impl module contributes entries (key to composable) into a DI multibinding set; `:app` builds the `NavDisplay` from the set. A feature navigates by adding another feature's key to the back stack through a `Navigator` interface from a core module.

With Navigation Compose (Nav2), the pattern is type-safe route classes in api modules and a `NavGraphBuilder.featureGraph()` extension per impl module, called only from `:app`. Features receive navigation callbacks or a navigator, so they stay unaware of the destination's implementation.

Deep links get their own mapping from URI to key in `:app` or a routing module, so external links do not depend on feature internals either.

### Q7. How does dependency injection work across modules?

With Hilt, each impl module declares its own `@Module` with `@InstallIn`, and Hilt aggregates every module on the app's compile classpath when it generates components in `:app`. So an impl module binds `CartCountProvider` to its implementation and contributes navigation entries with `@IntoSet`, and `:app` only needs the Gradle dependency. Interfaces live in api or core modules; implementations stay `internal` in impl modules.

Two caveats. Hilt does not support dynamic feature modules; those use plain Dagger components that depend on an `@EntryPoint` interface exposed by the base. And Hilt's aggregation and component generation happen in `:app`, so the app module's KSP step grows with the graph and should be watched in build scans. With Koin, `:app` lists modules at startup; with manual DI, `:app` constructs everything, which is explicit but verbose.

### Q8. What should go into `:core` modules, and what are the risks?

Things several features genuinely share and that change slowly: domain models, the network client and its interceptors, the database, repositories that several features use, the design system, analytics interfaces, test utilities. Split them by reason to change rather than one `:core`.

The risk is gravity: everything shared lands in core, core becomes the biggest and most frequently changed module, and its fan-out makes every change expensive. Rules that help: a core module must have at least two real consumers; feature-specific code stays in the feature even if "it might be reused"; core modules are pure Kotlin where possible; and their ABI changes are reviewed with fan-out in mind.

### Q9. What is a dynamic feature module and how does on-demand delivery work?

A module built with the `com.android.dynamic-feature` plugin that Play delivers as split APKs from the App Bundle, separately from the base. Its manifest declares the delivery mode: install-time, on-demand or conditional. The base app lists it in `dynamicFeatures`, and the feature depends on the base, which is inverted from normal modules.

For on-demand, the app calls `SplitInstallManager.startInstall` with the module name, observes session states (pending, downloading with byte counts, requires user confirmation for large downloads, installing, installed, failed), and once installed uses `SplitCompat` so the running process sees the new code and resources. The base reaches feature code by class name or `ServiceLoader`, which needs keep rules. Testing uses `bundletool --local-testing` and internal app sharing.

### Q10. When are dynamic features worth it, and when not?

Worth it when a feature is large (native libraries, ML models, large dependencies or assets) and used by a minority of users, so moving it out of the base reduces install size for most people. Examples: a document scanner, AR try-on, a rarely used admin tool. Conditional delivery is useful when a feature only works on devices with specific hardware.

Not worth it for ordinary screens. The base App Bundle already gets per-ABI, per-density and per-language splits, and R8 plus resource shrinking remove dead code. Dynamic features add install states and failure UI, reflection-based entry points with keep rules, no Hilt, harder navigation, harder testing (on-demand only works properly through Play or bundletool), and release complexity. For big assets without code, Play Asset Delivery is simpler.

> [!SENIOR]
> Ask for the data first: what fraction of users open the feature, and how many megabytes it adds to the download. If the answer is "most users" or "a few hundred kilobytes", the complexity is permanent and the saving is not.

### Q11. How do you measure whether modularization helped?

Before and after measurements of the builds engineers actually run, not just clean builds. Gradle Profiler scenarios: a non-ABI change in a feature, an ABI change in a core module, a resource change, each measured incrementally with several warm-up and measured iterations. Build scans for the critical path, configuration time and cache hit rates. CI trends for p50 and p90 build durations and remote cache hit rate.

Also measure the graph itself: fan-out of each module weighted by how often it changes (from git history), the longest path, and how many modules a typical pull request touches. A module that changes in most PRs and has 60 dependents is the next thing to split.

### Q12. How would you migrate a large monolith to modules without stopping feature work?

Incrementally and bottom-up, in mechanical steps. Measure the baseline and agree on the target structure and rules. Build infrastructure first: version catalog, convention plugins, configuration cache, graph checks. Extract leaf code with no dependencies on the app (models, network, database, design system), breaking cycles with interfaces as you go. Pilot one feature end to end, including navigation and DI patterns, and document it as the template. Then teams extract their own features in small PRs that move code and change visibility but never change behaviour, verified by tests and an APK comparison. Finally shrink `:app` to wiring.

The main blockers are god objects (a base Activity, a `Utils`, a session singleton, a single giant DI component) that need splitting behind interfaces first, and merge conflicts with ongoing work, managed by migrating area by area with the owning team.

> [!SENIOR]
> A lead sets this up as a programme: a written target architecture, a tracked list of modules with owners, a dashboard of build times and graph metrics, and a rule that new code goes into new modules from day one so the monolith only shrinks. Progress is reported in build-time terms the business understands: minutes saved per engineer per day.

### Q13. What is `internal` worth in a modular codebase?

`internal` makes a declaration visible within one Kotlin module (one Gradle module's compilation) and invisible to others. In a feature impl module, making screens, ViewModels, repositories and DI modules `internal` means another module cannot use them even if someone adds a dependency, so the boundary is enforced by the compiler.

It also keeps the API that other modules can call small, so there is less to break. Don't promise that it always avoids recompilation: `internal` declarations are still public in bytecode, and build tools may count a change to them as an ABI change; `private` and few dependents are what help for sure. For api modules, `explicitApi()` forces every public declaration to state its visibility and return type, so nothing becomes public by accident. Because the names are only mangled, Java code and reflection can still reach them; `internal` is a design boundary, not a security one.

### Q14. How do you share test code between modules?

Three tools. **Test fixtures** (`testFixtures { enable = true }` on an Android or JVM module): fakes live next to the interfaces they implement in `src/testFixtures`, and consumers use `testImplementation(testFixtures(project(":core:data")))`. **A `:core:testing` module** for cross-cutting helpers: a `MainDispatcherRule`, test data builders, Hilt test modules. **Fakes over mocks**: a fake `CartRepository` maintained once is cheaper than mocking it in 20 feature tests, and it breaks loudly when the interface changes.

The trap is each team writing its own slightly different fake, which then drift from the real behaviour. Owning fakes next to the real implementation solves that.

### Q15. A change to `:core:model` recompiles 80 modules. What do you do?

First confirm with a build scan which changes cause it: ABI changes (new fields, changed signatures, inline functions, `const val` values) or non-ABI changes that should not propagate (which would point at a misconfiguration, such as `api` dependencies or a generated file with a timestamp).

Then reduce fan-out. Split `:core:model` by domain (`:core:model:catalog`, `:core:model:user`) so a change touches only the modules that use that domain. Move feature-specific models into their features. Replace `api` with `implementation` where models are not in public signatures. Avoid `const val` and inline functions in widely used modules when values change often. And check whether the models change often because they are the wrong abstraction, for example network DTOs leaking into the domain; keeping DTOs in `:core:network` stops API changes from rippling into every feature.

### Q16. How do you design a module structure for 10 teams and 200 engineers?

Modules follow product areas that match teams: each team owns a set of feature modules (api and impl) plus their tests and sample app, with CODEOWNERS to make ownership enforceable. A platform team owns `:core:*`, `build-logic` and the app shell, and treats them as products with versioned changes and documentation.

Rules are checked in CI (graph assertions, dependency analysis, API compatibility checks on api modules). Shared UI goes through a design system module with its own review. Cross-team contracts live in api modules and are changed like public APIs: additive changes first, deprecations with a migration window.

Build infrastructure is critical at this size: remote build cache, configuration cache, build scans with dashboards, and CI that builds and tests only affected modules (computed from the module graph and changed files). Release is a train with feature flags rather than team-by-team releases. Dynamic features are used only where size data justifies them.

> [!SENIOR]
> The point to land: at this scale, modularization is as much about Conway's law and review load as about build speed. Boundaries that match team boundaries reduce coordination; boundaries that cut across teams create a permanent negotiation.

### Q17. How do you run only the tests affected by a change in CI?

Map changed files to modules, then walk the module graph upwards to find every module that depends on them, and run those modules' test tasks only. Tools exist (affected-module plugins, or Develocity predictive test selection), or a small script reading `git diff` and the project dependency graph.

Two safety valves: changes to `build-logic`, the version catalog or root Gradle files run everything; and a full run still happens on main after merge or nightly, so an incorrect mapping cannot hide failures for long. Combined with a remote build cache, unchanged modules' test tasks are cache hits anyway, which is the simpler first step.

### Q18. What are the downsides of having too many modules?

Configuration time grows with module count, and so does memory for the Gradle daemon and IDE sync time. Each Android module adds fixed-cost tasks (manifest merge, resource processing, lint, R generation) even when it holds a few files. Navigation and DI plumbing multiplies, and engineers spend time finding where code lives.

Signs you overdid it: modules with one or two classes, api modules nobody references, Gradle sync measured in minutes, configuration time dominating incremental builds. Remedies: merge tiny modules, use pure Kotlin modules where possible (cheaper than Android library modules), enable configuration cache, and set a guideline such as "a module should have a reason to exist: an owner, a fan-out problem, or a boundary to enforce".

## Problem solving

### Problem 1: Break a cycle between cart and checkout

The team extracted `:feature:cart` and `:feature:checkout`. Cart has a "Checkout" button that opens checkout; checkout shows "Edit cart", which opens cart, and reads the cart total. The second dependency creates a cycle and Gradle fails. Fix the structure and show the code that replaces the direct dependency.

#### Solution

Introduce api modules and invert the dependencies:

```text
:feature:cart:api       CartKey, CartSummaryProvider (interface)
:feature:cart:impl      CartScreen, RealCartSummaryProvider        -> cart:api, checkout:api, core
:feature:checkout:api   CheckoutKey
:feature:checkout:impl  CheckoutScreen                             -> checkout:api, cart:api, core
:app                    -> cart:impl, checkout:impl
```

```kotlin
// :feature:cart:api
interface CartSummaryProvider {
    val total: kotlinx.coroutines.flow.Flow<Money>
}

// :feature:checkout:impl
@HiltViewModel
internal class CheckoutViewModel @Inject constructor(
    cartSummary: CartSummaryProvider,          // bound by cart:impl's Hilt module
    private val navigator: Navigator,
) : ViewModel() {
    val total: StateFlow<Money?> = cartSummary.total
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    fun onEditCart() = navigator.goTo(CartKey)  // a key from cart:api, not cart's screen
}
```

Now each impl depends on the other's api only. The graph is acyclic, a change inside cart's implementation does not recompile checkout, and checkout can be tested with a fake `CartSummaryProvider`. The cost is two extra small modules and the discipline to keep the api modules tiny. If cart and checkout always change together and belong to one team, merging them into one `:feature:purchase` module is an equally valid answer: boundaries should follow change patterns.

### Problem 2: Plan the modularization of a 400k-line monolith with 30 engineers

The app has one module, 400k lines of Kotlin and Java, a 6-minute incremental build after a typical change (say), kapt for Dagger and Room, and one shared `AppComponent`. Leadership wants faster builds without a feature freeze. Write the plan, the order of work and how you will show progress.

#### Solution

**Phase 0, baseline (1 to 2 weeks).** Enable build scans (self-hosted if code is private) and write Gradle Profiler scenarios: non-ABI change in a typical screen, ABI change in a shared model, resource change. Record p50 and p90 local and CI times. Turn on configuration cache and parallel execution, migrate kapt to KSP where libraries support it, enable the remote build cache for CI. These often give a large win before any module is created, and they are prerequisites anyway.

**Phase 1, infrastructure.** Version catalog, `build-logic` with conventions (`jvm.library`, `android.library`, `android.feature`, `hilt`, `room`), graph rule checks and dependency analysis in CI. A module template and a short guide.

**Phase 2, core leaves.** Extract code that depends on nothing else: `:core:model` (split by domain), `:core:network`, `:core:database`, `:core:designsystem`, `:core:analytics` interfaces. Break the `AppComponent` into Hilt modules installed per module (or move to Hilt if still on plain Dagger, which makes per-module bindings natural).

**Phase 3, pilot feature.** One team extracts one feature with api and impl, navigation via keys, DI contributions, a sample app and tests. Fix the template from what they learn.

**Phase 4, team-by-team extraction.** Each team extracts its features in mechanical PRs (move, make `internal`, no logic changes), verified by tests and APK comparison. New features must start as modules from now on, so the monolith only shrinks.

**Phase 5, shrink `:app`** to Application, DI root, navigation host and wiring.

**Progress reporting**: monthly chart of incremental build p50 for the three scenarios, percentage of code outside `:app`, and number of graph violations (target zero). Translate saved minutes into engineer hours per week. Risks: merge conflicts (migrate by area with the owning team), god classes (split first, budgeted explicitly) and motivation fading after the easy wins (keep the dashboard visible).

### Problem 3: Decide whether to make a feature on-demand

Product wants the app smaller. The biggest candidate is an in-app document scanner using an on-device ML model, about 12 MB of native libraries and model files (an example figure). Analytics shows 6 percent of monthly users open it. Another candidate is the settings screens, about 400 KB, used by 40 percent. Decide, and outline the implementation for the one you choose.

#### Solution

Make the scanner on-demand; leave settings in the base. The scanner is large and used by a small minority, so 94 percent of users stop downloading 12 MB. Settings save almost nothing and would add install states to a screen many users open.

Before building, check two cheaper wins: whether the ML model can be downloaded by the library or delivered with Play Asset Delivery or a Play-delivered model, and whether ABI splits already remove most native weight per device (an App Bundle ships only the device's ABI).

Implementation outline:

1. Create `:feature:scanner` with `com.android.dynamic-feature`, on-demand delivery, depending on `:app`; move the ML dependency there.
2. In the base, a `ScannerLauncher` checks `installedModules`, otherwise runs the install flow (progress, confirmation for large downloads, failure with retry) as a state flow in a ViewModel.
3. Install `SplitCompat` in the Application, and in the feature's Activity.
4. Reach the feature through a single entry point class (an Activity or a class loaded with `ServiceLoader`), with a keep rule in the feature's rules file.
5. DI: a Dagger component in the feature that depends on an `@EntryPoint` from the base for shared services (Hilt cannot be used inside the dynamic feature).
6. Test with `bundletool build-apks --local-testing`, internal app sharing in QA, and add a release checklist item for the on-demand flow. Monitor install failures through analytics.

Trade-off accepted: more complex navigation and testing for one feature, in exchange for a measurable reduction in download size for most users. Re-check the usage numbers after launch; if the scanner becomes popular, an install-time module or moving it back into the base is simpler.

## Recap

- Build gains come from compile avoidance on ABI, small fan-out, parallel independent modules, cache hits and non-transitive R classes; design for leaves that change and stable, small shared modules.
- Slice by feature with shared core modules; pure layer modules give little build benefit and no ownership.
- Use api and impl modules when features reference each other; only `:app` depends on impl; impl modules depend only on other features' api.
- Enforce graph rules in CI (graph assertions, dependency analysis, `internal`, `explicitApi()`); unchecked rules erode.
- Navigation across modules goes through keys or routes in api modules; Navigation 3 entries are contributed per module and assembled in `:app`.
- Hilt aggregates per-module bindings automatically but does not support dynamic features; those use Dagger with an `@EntryPoint` from the base.
- Dynamic features pay off for large features used by few users; they cost install states, reflection entry points, keep rules and testing complexity.
- Measure with build scans, Gradle Profiler scenarios and CI trends; judge by incremental build times, not clean builds.
- Migrate bottom-up and mechanically, infrastructure first, one pilot feature, then team by team, with a dashboard that shows progress.
