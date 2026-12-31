---
title: Gradle, KTS & Version Catalogs
summary: The Gradle lifecycle and task graph, lazy configuration, the Kotlin DSL, version catalogs, dependency configurations and resolution, BOMs, the build cache and configuration cache, what AGP 9 changed, and why KSP replaced kapt.
level: advanced
tags: [android, gradle, kotlin-dsl, version-catalogs, agp, build-performance, ksp, dependencies]
checked: 2026-12-23
---

## Overview

Gradle is the build system for every Android app, and the Android Gradle Plugin (AGP) teaches it how to compile Kotlin, merge resources, run D8 and R8, and package APKs and bundles. Most engineers can add a dependency; fewer can explain why the build spends 40 seconds before running a single task, why changing one `api` dependency recompiles half the project, or why a library that works in debug crashes in release with `NoSuchMethodError`.

Senior interviews ask about the build because it is shared infrastructure with a direct cost: a 2-minute incremental build multiplied by 50 engineers and 30 builds a day is a significant amount of lost time. Expect questions on the three build phases, lazy configuration, the Kotlin DSL, version catalogs, `implementation` versus `api`, dependency conflict resolution, BOMs, caching, and what changed in AGP 9 (built-in Kotlin, the new DSL by default, the legacy variant API removed, Gradle 9.1+ and JDK 17).

> [!NOTE]
> Build types, flavors, the variant API and convention plugins in depth are in **Build Variants, Flavors & Convention Plugins**. Module structure is in **Modularization Strategies**, and R8 in **R8, Shrinking & App Size**. Versions here are as of December 2026: AGP 9.5 (with patch releases up to 9.5.3) and Gradle 9.9. Check the AGP release notes before quoting a minimum Gradle version for a specific AGP release.

## How it works under the hood

### The three phases

```mermaid
flowchart LR
  I["Initialization: settings.gradle.kts, which projects and included builds exist"] --> C["Configuration: run build scripts, create and configure tasks, build the task graph"]
  C --> E["Execution: run the requested tasks and their dependencies in graph order"]
```

| Phase | What runs | What it produces | Typical cost driver |
| --- | --- | --- | --- |
| Initialization | `settings.gradle.kts`, `pluginManagement`, `dependencyResolutionManagement`, `include(...)`, `includeBuild(...)` | The project hierarchy and included builds | Number of included builds, settings plugins |
| Configuration | Every applicable `build.gradle.kts`, plugins' `apply` methods, configuration blocks | Configured tasks and a directed acyclic graph of tasks to run | Eager task creation, dependency resolution at configuration time, expensive scripts, number of modules |
| Execution | Task actions for the tasks in the graph | Outputs: class files, dex, APKs, reports | Compilation, dexing, R8, tests; reduced by up-to-date checks and caching |

Two consequences matter in interviews:

1. **Configuration runs for every build**, even `./gradlew help`, unless the configuration cache can reuse a previous result. Code in a build script outside a task action runs on every invocation.
2. **Only the tasks needed for the requested target execute**, but in a classic build every project's build script is still configured. That is why configuration time grows with module count, and why lazy APIs and the configuration cache matter.

### Tasks, inputs, outputs and the task graph

A task is a unit of work with declared **inputs** (files, properties) and **outputs** (files, directories). Gradle uses them for three things:

- **Ordering**: if task B consumes A's output (wired through providers), B depends on A automatically.
- **Up-to-date checks**: if inputs and outputs are unchanged since the last run in this workspace, the task is skipped (`UP-TO-DATE`).
- **Build cache**: for `@CacheableTask` tasks, Gradle hashes the inputs into a cache key and can restore outputs from a local or remote cache (`FROM-CACHE`), even in a fresh checkout or on another machine.

```mermaid
flowchart TD
  A["compileDebugKotlin"] --> J["compileDebugJavaWithJavac"]
  K["kspDebugKotlin"] --> A
  R["processDebugResources"] --> A
  J --> D["dexBuilderDebug"]
  D --> M["mergeDexDebug"]
  M --> P["packageDebug"]
  MR["mergeDebugResources"] --> R
  P --> AS["assembleDebug"]
```

The graph above is simplified; a real `assembleDebug` executes dozens of AGP tasks. `./gradlew :app:assembleDebug --dry-run` prints the selected tasks without running them.

### Lazy configuration: providers, properties and task registration

Modern Gradle APIs are lazy. A `Property<T>` or `Provider<T>` describes a value that is computed when needed, and carries the task dependency of whoever produces it.

| Eager (avoid) | Lazy (use) | Why |
| --- | --- | --- |
| `tasks.create("x")` | `tasks.register("x")` | `register` creates and configures the task only if it is part of the graph |
| `tasks.getByName("x")` | `tasks.named("x")` | Returns a provider without forcing creation |
| `tasks.all { }` / `withType<T>().all { }` | `tasks.withType<T>().configureEach { }` | `all` realises every task |
| `val v = project.version.toString()` in a task action | `providers.gradleProperty("v")`, `Property<String>` inputs | Values resolved at execution time and tracked as inputs |
| `File` outputs set by path strings | `DirectoryProperty` from `layout.buildDirectory.dir(...)` | Wiring creates task dependencies automatically |

In a large build, eager APIs force every task in every module to be created and configured on every invocation, which shows up as seconds of configuration time.

### Configuration cache

The configuration cache serialises the result of the configuration phase (the task graph with each task's configured state). On the next run with the same inputs (build scripts, `gradle.properties`, environment variables and system properties read at configuration time), Gradle skips configuration entirely and starts executing. It also lets tasks from the same project run in parallel.

To be compatible, tasks must not touch the `Project` object or other mutable global state at execution time, because those are not serialised. Shared mutable state goes into a `BuildService`, and values come from providers.

Status in Gradle 9: the configuration cache is the **preferred** execution mode, but it is not enabled by default. Gradle suggests enabling it when no incompatibilities are detected. You enable it in `gradle.properties`:

```text
org.gradle.configuration-cache=true
org.gradle.configuration-cache.problems=warn
```

`problems=warn` lets a team adopt it while fixing plugins one by one; the report lists each offending line. **Isolated Projects**, which configures projects in parallel and forbids cross-project access, is still incubating in Gradle 9.9; avoid `allprojects {}` and `subprojects {}` now so you can adopt it later.

### Build cache, daemon and parallelism

| Mechanism | Property | What it does |
| --- | --- | --- |
| Gradle daemon | on by default | Keeps a warm JVM with loaded classes and JIT-compiled code between builds |
| Parallel execution | `org.gradle.parallel=true` | Runs tasks from different projects concurrently |
| Build cache | `org.gradle.caching=true` | Reuses task outputs by input hash, locally and from a remote cache node |
| Configuration cache | `org.gradle.configuration-cache=true` | Skips configuration when inputs are unchanged |
| Kotlin incremental compilation | on by default | Recompiles only affected Kotlin files, using ABI snapshots of the classpath |
| Daemon heap | `org.gradle.jvmargs=-Xmx4g ...` | Too small causes GC thrashing and daemon restarts in large builds |

The remote build cache is where CI and developers share work: CI populates it on `main`, developers pull outputs for modules they did not change. Its hit rate depends on **relocatable, deterministic inputs**: absolute paths, timestamps or a `BuildConfig` field with the build time destroy cache hits.

### The Kotlin DSL

`build.gradle.kts` files are Kotlin scripts compiled by Gradle. Gradle 9.0 embeds the Kotlin 2.2 runtime and uses Kotlin language version 2.2 for scripts (Gradle 8 used language version 1.8), so the K2 compiler's rules apply to build scripts too.

What makes it type-safe:

- **The `plugins {}` block is evaluated first, separately**. Gradle applies those plugins, inspects the extensions and configurations they add, and generates **type-safe accessors** (`android {}`, `implementation(...)`, `kotlin {}`) before compiling the rest of the script. That is why `plugins {}` must be declarative and cannot use arbitrary logic, and why plugins applied with `apply(plugin = "...")` get no accessors.
- **Lazy property assignment**: `namespace = "com.example"` works on `Property<String>` because Gradle's Kotlin DSL supports `=` for lazy properties.
- **Compilation caching**: compiled scripts are cached by their content and classpath. Gradle 9 avoids recompiling scripts after non-ABI changes in their classpath, and Gradle 9.9 compiles scripts with the Kotlin Build Tools API so that, when a recompilation is needed, only affected parts are recompiled.

| | Groovy DSL | Kotlin DSL |
| --- | --- | --- |
| IDE support | Limited completion | Full completion, navigation, refactoring |
| Errors | Mostly at runtime | Many at compile time |
| First configuration | Faster | Slower: scripts are compiled, accessors generated |
| Later runs | Similar | Similar, with cached script compilation |
| Default for new projects | No longer | Yes, in Android Studio and Gradle init |

### Where build logic lives: buildSrc versus included builds

| | `buildSrc` | Included build (`build-logic`) |
| --- | --- | --- |
| How | A special directory compiled before the main build | `pluginManagement { includeBuild("build-logic") }` |
| Effect of a change | Invalidates the classpath of every build script in the project, so all of them recompile | Only scripts that apply the changed plugin are affected |
| Typical content | Constants, precompiled scripts | Convention plugins as classes or precompiled script plugins |
| Recommendation | Acceptable for small projects | Preferred for medium and large projects; used by Now in Android |

Convention plugins (`app.android.library`, `app.android.feature`) package the repeated configuration of a module type, so each module's build file is a few lines. The topic **Build Variants, Flavors & Convention Plugins** owns how to write them.

### Version catalogs

A version catalog is a central list of dependency coordinates, versions, bundles and plugins, usually in `gradle/libs.versions.toml`. Gradle generates type-safe accessors from it: `libs.androidx.core.ktx`, `libs.plugins.android.application`, `libs.versions.kotlin`.

| Section | Contains | Accessor |
| --- | --- | --- |
| `[versions]` | Named version strings or rich versions | `libs.versions.kotlin.get()` |
| `[libraries]` | Group, name and version or `version.ref` | `libs.androidx.room.runtime` (dashes become dots) |
| `[bundles]` | Lists of library aliases used together | `libs.bundles.compose.ui` |
| `[plugins]` | Plugin IDs and versions | `alias(libs.plugins.ksp)` |

What a catalog is **not**:

- It does not enforce versions. It declares coordinates; Gradle's normal conflict resolution still decides the version on the classpath. A transitive dependency can still upgrade a library past the catalog version.
- It is not a BOM or a platform. To align a family of artifacts use a platform (`platform(libs.androidx.compose.bom)`).
- It is not visible in precompiled script plugins of an included build by the generated accessors; convention plugins look it up through `VersionCatalogsExtension` (`extensions.getByType<VersionCatalogsExtension>().named("libs")`) or wire the catalog file into the included build's settings.

Catalogs pay off in multi-module projects: one place to upgrade, Renovate and Dependabot understand the format, and IDE completion shows every approved dependency.

### Dependency configurations

| Configuration | On compile classpath of this module | On runtime classpath | Exposed to consumers' compile classpath |
| --- | --- | --- | --- |
| `implementation` | Yes | Yes | No |
| `api` | Yes | Yes | Yes |
| `compileOnly` | Yes | No | No |
| `runtimeOnly` | No | Yes | No (runtime only, transitively) |
| `testImplementation` | Unit test sources | Unit tests | No |
| `androidTestImplementation` | Instrumented test sources | Instrumented tests | No |
| `debugImplementation` | Debug variant only | Debug variant only | No |
| `ksp` / `kapt` | Processor classpath, not the app's | No | No |
| `coreLibraryDesugaring` | Library for L8 desugaring of `java.*` APIs | Yes, desugared into the app | No |

Why `implementation` matters for build speed: if module A uses `api(project(":core:network"))`, then every module depending on A also compiles against `:core:network`. A change to `:core:network`'s public ABI recompiles all of them. With `implementation`, only A recompiles; its consumers are unaffected unless A's own ABI changes. Use `api` only when a dependency's types appear in your module's public signatures.

### Dependency resolution and conflicts

When two paths in the graph request different versions of the same module, Gradle by default picks the **highest** requested version (optimistic upgrade), unlike Maven's "nearest wins". Tools for control:

| Tool | Effect |
| --- | --- |
| Dependency constraints | `constraints { implementation("g:a:2.1") }` participates in resolution without adding a dependency |
| Platforms (BOMs) | `implementation(platform(...))` adds constraints for a family of artifacts |
| Rich versions | `strictly`, `require`, `prefer`, `reject` on a version |
| `resolutionStrategy` | `failOnVersionConflict()`, `force`, dependency substitution |
| Excludes | Remove a transitive module; brittle, use as a last resort |
| Capabilities | Detect two modules providing the same thing (for example two logging bindings) |

Diagnosis commands:

```bash
./gradlew :app:dependencies --configuration releaseRuntimeClasspath
./gradlew :app:dependencyInsight --dependency okhttp --configuration releaseRuntimeClasspath
./gradlew :app:assembleDebug --scan        # build scan: timeline, cache misses, dependency graph
./gradlew :app:assembleDebug --profile     # local HTML profile of phases and tasks
```

Android adds **variant-aware resolution**: a library's `debug` and `release` variants are matched to the consumer's build type, using attributes; `matchingFallbacks` and `missingDimensionStrategy` resolve mismatches (covered in the variants topic).

### BOMs and platforms

A BOM (bill of materials) is a published list of compatible versions for a family of libraries. In Gradle it is consumed as a **platform**, which contributes dependency constraints:

```kotlin
dependencies {
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)          // no version: comes from the BOM
    implementation(libs.androidx.compose.material3)
    androidTestImplementation(platform(libs.androidx.compose.bom))
}
```

- `platform(...)` gives **recommended** versions: a higher version requested elsewhere still wins.
- `enforcedPlatform(...)` **forces** its versions, which can downgrade libraries others need; never use it in a published library.
- The Compose BOM maps a release (for example BOM 2026.11.01 for Compose 1.13) to stable versions of each Compose artifact. Other common BOMs: Firebase, OkHttp, kotlinx-coroutines, Kotlin.
- You still need the platform on each test configuration that uses BOM-managed artifacts.

### AGP 9: what changed

AGP 9.0 (January 2026) was a breaking release. The changes interviewers expect you to know:

| Change | What it means | Migration |
| --- | --- | --- |
| Built-in Kotlin on by default (`android.builtInKotlin=true`) | AGP compiles Kotlin itself; do not apply `org.jetbrains.kotlin.android` | Remove the plugin; configure via `kotlin { compilerOptions { } }`; AGP 9.0 to 9.5 bring KGP 2.2.10 at runtime, AGP 9.6 (in preview) defaults to 2.5.0, and you can declare a newer KGP |
| New DSL on by default (`android.newDsl=true`) | Only the new extension interfaces exist | Opt-out flag exists for migration and is removed in AGP 10 |
| Legacy variant API removed | `applicationVariants`, `libraryVariants`, `variantFilter` and similar are gone | Use `androidComponents { beforeVariants { } ; onVariants { } }` |
| Gradle 9.1+ and JDK 17 required (for 9.0) | Later 9.x releases raise the Gradle minimum (AGP 9.5 requires Gradle 9.6) | Update the wrapper and CI JDK |
| `targetSdk` defaults to `compileSdk` if unset | Previously it defaulted to `minSdk` | Always set `targetSdk` explicitly |
| `resValues` build feature off by default | A module that calls `resValue(...)` fails the build until the feature is enabled | `buildFeatures { resValues = true }` in modules that use it |
| R8 optimized resource shrinking and strict full-mode keep rules on | `-keep class A` no longer implies keeping the default constructor | Add explicit `<init>()` keep rules where reflection needs them |
| App compiles against a non-final `R` class | `R` fields are not compile-time constants in the app | Replace Java `switch` cases and annotation arguments that use resource IDs (Kotlin `when` still compiles) |
| Unit tests only for the tested build type by default | Usually only `testDebugUnitTest` exists | Adjust CI tasks that called release unit tests |
| Density split APKs removed | Use App Bundles | Remove `splits { density { } }` |
| `shaders` build feature off by default; global `gradle.properties` switches for AIDL and RenderScript removed | Enable per module when used (AIDL and RenderScript were already off by default) | `buildFeatures { shaders = true }`, `buildFeatures { aidl = true }` |

> [!WARNING]
> The opt-out flags (`android.builtInKotlin=false`, `android.newDsl=false`) are for migration only. Plugins that still use the removed variant API or `BaseExtension` break with errors like a `ClassCastException` mentioning `BaseExtension`. Inventory third-party Gradle plugins before upgrading, because you cannot fix them yourself.

### KSP versus kapt

Both run code generators (Room, Hilt and Dagger, Moshi codegen) at compile time; they work very differently.

| | kapt | KSP |
| --- | --- | --- |
| Mechanism | Generates Java stubs from Kotlin sources, then runs Java annotation processors through javac | Processors read Kotlin symbols directly from the compiler through the KSP API |
| Cost | Stub generation is a full extra pass over the sources | No stubs; processors see only what they ask for |
| Kotlin understanding | Sees a Java view (nullability, `suspend`, default arguments lost or encoded) | Understands Kotlin types, nullability, `suspend`, value classes |
| Incrementality | Limited, depends on processor support | Designed for incremental processing |
| Multiplatform | JVM only | Works for KMP targets |
| Status | Maintenance mode | Recommended; KSP2 is the current implementation |

With AGP 9's built-in Kotlin, the `org.jetbrains.kotlin.kapt` plugin is incompatible, and AGP provides a `com.android.legacy-kapt` plugin for modules that still need kapt. The real fix is migrating processors to KSP: Room (Room 3 is KSP only), Hilt and Dagger, Moshi and Glide all support it. Mixing kapt and KSP in one module runs both pipelines; the build only gets the speed benefit once kapt is gone from the module.

## Code examples

### settings.gradle.kts

```kotlin
// settings.gradle.kts
pluginManagement {
    includeBuild("build-logic")                 // convention plugins as an included build
    repositories {
        google {
            content {                           // only ask Google's repo for Google groups
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

plugins {
    // Lets Gradle download JDK toolchains declared by modules
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

dependencyResolutionManagement {
    // Modules may not declare their own repositories: one place, auditable
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        google()
        mavenCentral()
    }
}

enableFeaturePreview("TYPESAFE_PROJECT_ACCESSORS")   // projects.core.data instead of project(":core:data")

rootProject.name = "shop"
include(":app")
include(":core:model", ":core:data", ":core:network", ":core:database", ":core:designsystem")
include(":feature:orders:api", ":feature:orders:impl")
```

Repository content filtering is a speed measure: Gradle stops asking Google's repository for artifacts it never hosts. On its own, a `content {}` filter doesn't stop Gradle from looking for an `androidx` artifact in Maven Central. To guarantee that a group can come from one repository only, which blocks a look-alike published elsewhere, declare it with `exclusiveContent { forRepository { ... }; filter { ... } }`. Check the current version of the foojay resolver plugin before copying the line above.

### gradle/libs.versions.toml

```toml
[versions]
agp = "9.5.3"
kotlin = "2.5.0"
ksp = "2.3.15"                # versioned separately from Kotlin since KSP 2.3.0; check its release notes
coroutines = "1.11.0"
composeBom = "2026.08.00"     # Compose 1.12; Compose 1.13 (2026.11.01) needs compileSdk 37.1
room = "2.8.5"
hilt = "2.61"                 # needs KSP 2.3.9 or newer
lifecycle = "2.11.0"

[libraries]
androidx-core-ktx = { module = "androidx.core:core-ktx", version = "1.17.0" }
androidx-lifecycle-viewmodel-compose = { module = "androidx.lifecycle:lifecycle-viewmodel-compose", version.ref = "lifecycle" }
androidx-lifecycle-runtime-compose = { module = "androidx.lifecycle:lifecycle-runtime-compose", version.ref = "lifecycle" }

androidx-compose-bom = { module = "androidx.compose:compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { module = "androidx.compose.ui:ui" }                     # version from the BOM
androidx-compose-material3 = { module = "androidx.compose.material3:material3" }
androidx-compose-ui-tooling = { module = "androidx.compose.ui:ui-tooling" }

androidx-room-runtime = { module = "androidx.room:room-runtime", version.ref = "room" }
androidx-room-compiler = { module = "androidx.room:room-compiler", version.ref = "room" }

hilt-android = { module = "com.google.dagger:hilt-android", version.ref = "hilt" }
hilt-compiler = { module = "com.google.dagger:hilt-compiler", version.ref = "hilt" }

kotlinx-coroutines-android = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-android", version.ref = "coroutines" }
kotlinx-coroutines-test = { module = "org.jetbrains.kotlinx:kotlinx-coroutines-test", version.ref = "coroutines" }

# Used by build-logic to compile convention plugins against AGP and KGP APIs
android-gradle-plugin = { module = "com.android.tools.build:gradle", version.ref = "agp" }
kotlin-gradle-plugin = { module = "org.jetbrains.kotlin:kotlin-gradle-plugin", version.ref = "kotlin" }

[bundles]
compose-ui = ["androidx-compose-ui", "androidx-compose-material3"]

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
android-library = { id = "com.android.library", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
kotlin-serialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref = "kotlin" }
ksp = { id = "com.google.devtools.ksp", version.ref = "ksp" }
hilt = { id = "com.google.dagger.hilt.android", version.ref = "hilt" }
room = { id = "androidx.room", version.ref = "room" }
```

The versions above are illustrative of the December 2026 landscape; always take exact versions from the libraries' release pages. Note what is missing: no `org.jetbrains.kotlin.android` plugin, because AGP 9 compiles Kotlin itself. The Compose compiler plugin (`org.jetbrains.kotlin.plugin.compose`) is still applied and is versioned with Kotlin.

### Root build.gradle.kts

```kotlin
// build.gradle.kts (root): declare plugin versions once, apply nothing
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.ksp) apply false
    alias(libs.plugins.hilt) apply false
    alias(libs.plugins.room) apply false
}
// No allprojects {} or subprojects {}: shared configuration lives in convention plugins.
```

`apply false` puts the plugins on the build classpath once, with one version, so all modules use the same plugin classes. Declaring different versions of the same plugin in different modules causes class loader conflicts.

### App module with AGP 9 built-in Kotlin

```kotlin
// app/build.gradle.kts
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)        // Compose compiler, versioned with Kotlin
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
}

android {
    namespace = "com.example.shop"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.example.shop"
        minSdk = 26
        targetSdk = 36                         // set explicitly: AGP 9 defaults it to compileSdk
        versionCode = 1204
        versionName = "12.4.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        isCoreLibraryDesugaringEnabled = true  // newer java.* APIs on older devices (java.time below API 26)
    }

    buildFeatures {
        compose = true
        buildConfig = true                     // off by default; enable only where needed
    }
}

kotlin {
    jvmToolchain(17)                           // one JDK for Kotlin and Java compilation
    compilerOptions {
        allWarningsAsErrors = providers.gradleProperty("warningsAsErrors").map(String::toBoolean).orElse(false)
        optIn.add("kotlinx.coroutines.ExperimentalCoroutinesApi")
    }
}

dependencies {
    implementation(projects.core.designsystem)
    implementation(projects.feature.orders.impl)

    implementation(libs.androidx.core.ktx)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.bundles.compose.ui)
    debugImplementation(libs.androidx.compose.ui.tooling)

    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)

    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")

    testImplementation(libs.kotlinx.coroutines.test)
    androidTestImplementation(platform(libs.androidx.compose.bom))
}
```

Points to notice: `kotlinOptions` inside `android {}` is gone; Kotlin compiler options live in the top-level `kotlin { compilerOptions { } }` block, and they accept providers, so CI can turn warnings into errors with `-PwarningsAsErrors=true` without a separate build file.

### gradle.properties for a fast, reproducible build

```text
# gradle.properties
org.gradle.jvmargs=-Xmx4g -XX:+UseParallelGC -Dfile.encoding=UTF-8
org.gradle.parallel=true
org.gradle.caching=true
org.gradle.configuration-cache=true
org.gradle.configuration-cache.problems=warn

# Kotlin daemon heap, separate from Gradle's
kotlin.daemon.jvmargs=-Xmx3g

# AGP 9 defaults are already: android.useAndroidX=true, android.builtInKotlin=true, android.newDsl=true
# Non-transitive R classes keep each module's R small (default since AGP 8)
android.nonTransitiveRClass=true
```

Heap sizes are examples; size them from the daemon's GC behaviour in a build scan rather than copying numbers.

### A cacheable, configuration-cache-safe custom task

Because `BuildConfig` and `resValues` are off by default in AGP 9, some teams generate small source files instead. This task does it correctly.

```kotlin
// build-logic/convention/src/main/kotlin/GenerateBuildInfoTask.kt
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.TaskAction

@CacheableTask
abstract class GenerateBuildInfoTask : DefaultTask() {
    @get:Input abstract val packageName: Property<String>
    @get:Input abstract val apiBaseUrl: Property<String>
    @get:Input abstract val gitSha: Property<String>      // deterministic; never a timestamp

    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun generate() {
        // Only task properties are used here: no Project access at execution time.
        val pkg = packageName.get()
        val dir = outputDir.get().asFile.resolve(pkg.replace('.', '/')).apply { mkdirs() }
        dir.resolve("BuildInfo.kt").writeText(
            """
            |package $pkg
            |
            |internal object BuildInfo {
            |    const val API_BASE_URL: String = "${apiBaseUrl.get()}"
            |    const val GIT_SHA: String = "${gitSha.get()}"
            |}
            """.trimMargin(),
        )
    }
}
```

```kotlin
// Wiring it in a module (or inside a convention plugin) with the variant API
import com.android.build.api.variant.ApplicationAndroidComponentsExtension

val gitShaProvider = providers.exec { commandLine("git", "rev-parse", "--short", "HEAD") }
    .standardOutput.asText.map { it.trim() }

extensions.getByType(ApplicationAndroidComponentsExtension::class.java).onVariants { variant ->
    val task = tasks.register<GenerateBuildInfoTask>("generate${variant.name.replaceFirstChar(Char::uppercase)}BuildInfo") {
        packageName.set(variant.namespace)
        apiBaseUrl.set(if (variant.buildType == "release") "https://api.example.com" else "https://staging.example.com")
        gitSha.set(gitShaProvider)
    }
    // Registers the output as generated Kotlin source; the dependency on the task is implicit.
    variant.sources.kotlin?.addGeneratedSourceDirectory(task, GenerateBuildInfoTask::outputDir)
}
```

Why it is correct: inputs are declared, so it is up-to-date when nothing changes; it is `@CacheableTask` with no absolute paths or timestamps, so outputs are reusable from the remote cache; `providers.exec` is wired in as a provider and never read during configuration, so git runs only when the task needs the value and the configuration cache stays valid; and `addGeneratedSourceDirectory` wires the task dependency without `dependsOn`. Note that the git SHA changes on every commit, so this task and its downstream compilation rerun for each new commit; put build-identifying values in a tiny leaf module to limit what recompiles.

### Configuration cache: a broken task and its fix

```kotlin
// Broken: reads Project state at execution time
tasks.register("printVersion") {
    doLast {
        println("Version: ${project.version}")      // Project is not available from the cache
    }
}

// Fixed: capture a provider at configuration time, read it at execution time
tasks.register("printVersion") {
    val versionName = providers.gradleProperty("appVersion").orElse("dev")
    doLast {
        println("Version: ${versionName.get()}")
    }
}
```

### A convention plugin reading the catalog

```kotlin
// build-logic/convention/src/main/kotlin/AndroidLibraryConventionPlugin.kt
import com.android.build.api.dsl.LibraryExtension
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.VersionCatalogsExtension
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.dependencies
import org.gradle.kotlin.dsl.getByType

class AndroidLibraryConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("com.android.library")

        val libs = extensions.getByType<VersionCatalogsExtension>().named("libs")

        extensions.configure<LibraryExtension> {
            compileSdk = 37
            defaultConfig.minSdk = 26
            testOptions.unitTests.isReturnDefaultValues = true
        }

        dependencies {
            add("implementation", libs.findLibrary("kotlinx-coroutines-android").get())
            add("testImplementation", libs.findLibrary("kotlinx-coroutines-test").get())
        }
    }
}
```

Catalog lookups in plugins are by string alias (`findLibrary`), so a typo fails at configuration time rather than compile time; keep the list of aliases used by convention plugins short.

### Investigating a dependency conflict

```bash
# Who brings which version of OkHttp into the release runtime classpath, and why was it chosen?
./gradlew :app:dependencyInsight --dependency com.squareup.okhttp3:okhttp --configuration releaseRuntimeClasspath
```

```text
com.squareup.okhttp3:okhttp:5.1.0
  Selection reasons:
    - By conflict resolution: between versions 5.1.0 and 4.12.0

com.squareup.okhttp3:okhttp:4.12.0 -> 5.1.0
\--- com.vendor:analytics-sdk:3.2.0
     \--- releaseRuntimeClasspath
```

The output above is illustrative. It shows that the analytics SDK was compiled against OkHttp 4 but runs with 5 because Gradle chose the highest version. If the SDK calls an API changed in 5.x, you get `NoSuchMethodError` at runtime, only on the path that calls it.

```kotlin
dependencies {
    // Make the decision explicit and visible, with the reason in the build file
    constraints {
        implementation("com.squareup.okhttp3:okhttp") {
            version { require("5.1.0") }
            because("analytics-sdk 3.2 is tested by the vendor against OkHttp 5; see ticket MOB-1234")
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Gradle only runs the build scripts of the modules I am building."** In a classic build, configuration evaluates every project's build script on every invocation. Only execution is selective. The configuration cache (and, later, Isolated Projects) is what avoids repeated configuration.

> [!TRAP]
> **"The version catalog pins my versions."** It only declares coordinates. Conflict resolution still selects the highest requested version, so a transitive dependency can upgrade a library past your catalog entry. Use constraints, platforms or `strictly` when a version must hold, and check `dependencyInsight`.

> [!TRAP]
> **Using `api` "to be safe".** It leaks the dependency onto every consumer's compile classpath, increases recompilation on every ABI change and hides real dependencies. Use `implementation` unless the dependency's types appear in your public API.

> [!WARNING]
> **Reading `project` inside `doLast` or a task action.** It breaks the configuration cache, and with `problems=fail` the build fails. Capture providers during configuration and read them in the action.

> [!TRAP]
> **`tasks.create` and `tasks.withType<T>().all`.** Both realise tasks eagerly, adding configuration time for tasks that never run. Use `register`, `named` and `configureEach`.

> [!WARNING]
> **Non-deterministic inputs kill the build cache.** A timestamp in `BuildConfig`, an absolute path in a task input or an unsorted file list produces a new cache key every build. Use `@PathSensitive(RELATIVE)` on file inputs, sort collections and avoid timestamps in debug builds.

> [!TRAP]
> **Applying `org.jetbrains.kotlin.android` on AGP 9.** With built-in Kotlin enabled, AGP rejects it. Remove the plugin and move `kotlinOptions` to `kotlin { compilerOptions { } }`. The Compose compiler and serialization plugins are still applied separately.

> [!TRAP]
> **Not setting `targetSdk` on AGP 9.** It now defaults to `compileSdk`, so bumping `compileSdk` to 37 to use a new library silently opts the app into Android 17 behaviour changes. Set `targetSdk` explicitly and raise it as a deliberate, tested step.

> [!WARNING]
> **`enforcedPlatform` in a library.** It forces versions on every consumer, potentially downgrading libraries they need. Libraries use `platform`; only applications should enforce, and rarely.

> [!TRAP]
> **Dynamic versions (`1.+`, `latest.release`) and `mavenLocal()`.** Builds become irreproducible, CI and laptops resolve different artifacts, and `mavenLocal` can leak locally built junk into release builds. Pin versions and use dependency locking where reproducibility matters.

> [!TRAP]
> **Keeping kapt "for one processor".** One kapt processor in a module keeps the stub generation pass for the whole module. Migrate the module's last kapt processor to KSP to get the benefit.

## Interview questions

### Q1. What are the phases of a Gradle build?

Three. **Initialization** reads `settings.gradle.kts` to decide which projects and included builds take part. **Configuration** runs the build scripts and plugin code of the projects, creating and configuring tasks and building the task graph for the requested tasks. **Execution** runs the selected tasks in dependency order, skipping those that are up to date or restoring them from the build cache.

The practical point: code in a build script body runs during configuration on every build, including `./gradlew help`. Expensive work there (network calls, `git` invocations without providers, resolving configurations) slows every invocation.

### Q2. What is the difference between `implementation` and `api`?

Both put the dependency on the module's compile and runtime classpath. `api` additionally exposes it on the compile classpath of the module's consumers; `implementation` does not.

So with `implementation`, consumers cannot see the dependency's types, and a change in that dependency's ABI recompiles only this module. With `api`, it recompiles every consumer too. Use `api` only when the dependency appears in your public signatures, for example a `core:model` type returned by a public repository interface.

> [!SENIOR]
> Tie it to build time in a modular app: a careless `api` in a core module can turn a one-module change into a rebuild of 40 modules. Dependency analysis tooling (for example the Dependency Analysis Gradle Plugin) can report misused `api` and unused dependencies in CI.

### Q3. What is a version catalog, and what problem does it solve?

A TOML file (usually `gradle/libs.versions.toml`) that declares versions, library coordinates, bundles and plugins in one place. Gradle generates type-safe accessors such as `libs.androidx.room.runtime` and `alias(libs.plugins.ksp)`.

It solves duplication and drift in multi-module projects: one place to upgrade, consistent versions across modules, IDE completion, and tooling support (Renovate, Dependabot). It replaced ad hoc solutions like `ext` blocks in the root `build.gradle` and `Dependencies.kt` files in `buildSrc`, which invalidated the whole build on every version bump.

It does not enforce versions; conflict resolution still applies.

### Q4. How does Gradle resolve version conflicts?

By default it selects the highest version requested anywhere in the graph for a given module, then uses that version everywhere. This differs from Maven, which picks the nearest declaration.

You can influence it with dependency constraints, platforms (BOMs), rich versions (`strictly`, `require`, `prefer`, `reject`), `resolutionStrategy` rules such as `failOnVersionConflict()`, substitutions, and exclusions as a last resort. `dependencyInsight` shows which version was selected and why.

A common production failure is a library compiled against an older major version of a transitive dependency running against a newer one selected by conflict resolution, causing `NoSuchMethodError` or `ClassNotFoundException` at runtime on a rarely used path.

### Q5. What is a BOM, and how is it different from a version catalog?

A BOM is a published artifact that lists compatible versions for a family of libraries. Consumed with `platform(...)`, it adds dependency constraints, so you declare Compose or Firebase artifacts without versions and they stay aligned.

A version catalog is local to your build and only declares coordinates and versions you choose; it has no effect on resolution beyond what you declare. They work together: the catalog declares the BOM's coordinates and version, and the BOM aligns the family.

`platform` recommends versions (a higher request elsewhere still wins); `enforcedPlatform` forces them and should be avoided in libraries.

### Q6. What is the configuration cache, and what does a task need to be compatible?

It stores the configured task graph so the next build with the same configuration inputs skips the configuration phase. It also enables more parallelism, since tasks no longer share mutable project state.

Compatibility rules: no access to `Project`, `Task.project` or other live model objects at execution time; inputs as `Property` and `Provider` types; external values read through `providers` (environment variables, system properties, files, process output) so Gradle can track them; shared mutable state in a `BuildService`. In Gradle 9 it is the preferred mode but not on by default; you enable it with `org.gradle.configuration-cache=true`.

### Q7. What is the difference between up-to-date checks and the build cache?

Up-to-date checks compare a task's current inputs and outputs with its previous execution in the same workspace; if nothing changed, the task is skipped. They only help when outputs are still on disk.

The build cache stores outputs keyed by a hash of inputs. A task with the same inputs can restore outputs from the local cache directory or a remote cache, even after `clean`, on a different branch or on another machine. Only tasks marked cacheable participate, and only if their inputs are relocatable and deterministic.

In a team, the remote cache populated by CI lets developers skip compiling modules they did not change.

### Q8. Why does the Kotlin DSL need the `plugins {}` block to be special?

Because type-safe accessors are generated from the plugins that are applied. Gradle evaluates the `plugins {}` block in isolation first, applies those plugins, inspects the extensions, configurations and tasks they contribute, generates accessors such as `android {}` and `ksp(...)`, and only then compiles the rest of the script.

That is why the block allows only a restricted syntax (no arbitrary code, versions as constants or from the catalog), and why plugins applied imperatively with `apply(plugin = ...)` do not get accessors and need `configure<T> { }` instead.

### Q9. buildSrc or an included build for build logic?

For anything beyond a small project, an included build, conventionally `build-logic`, included via `pluginManagement { includeBuild("build-logic") }`.

`buildSrc` is added to the classpath of every build script, so any change in it invalidates every script and forces recompilation and reconfiguration across the project. An included build publishes plugins that modules apply by ID; changing one convention plugin affects only modules that use it. Included builds also make the dependency on build logic explicit and testable.

### Q10. What changed in AGP 9 that broke builds?

The big ones: built-in Kotlin is on, so applying `org.jetbrains.kotlin.android` fails and `kotlinOptions` moves to `kotlin { compilerOptions { } }`. The new DSL is on and the legacy variant API is removed, so `applicationVariants.all { }` and plugins built on `BaseExtension` break; `androidComponents.onVariants` is the replacement. AGP 9.0 needs Gradle 9.1 or newer and JDK 17, and later 9.x releases raise the Gradle minimum.

Quieter ones that cause behaviour changes: `targetSdk` defaults to `compileSdk` when unset; `resValues` and some build features are off by default; R8's strict full-mode keep rules mean `-keep class A` no longer keeps the default constructor; the app compiles against a non-final `R` class; unit tests are created only for the tested build type.

> [!SENIOR]
> The senior part is the migration plan: inventory third-party Gradle plugins for removed APIs, upgrade on a branch with the opt-out flags off, run release builds and instrumented tests (R8 keep rule changes surface only in release), set `targetSdk` explicitly, and only then merge. Treat the opt-out flags as temporary because they are removed in AGP 10.

### Q11. Why is KSP faster than kapt?

kapt has to make Kotlin look like Java for javac's annotation processors: it runs the Kotlin compiler front end to generate Java stubs for every class in the module, then runs javac with the processors. That stub pass is an extra compilation of the module's sources.

KSP (KSP2 is a standalone tool built on the Kotlin compiler's analysis API) gives processors a Kotlin-aware model of the symbols directly, with no stubs, and processors only resolve what they need. It also understands Kotlin specifics (nullability, `suspend`, value classes), supports incremental processing better and works with Kotlin Multiplatform.

kapt is in maintenance mode. Room, Hilt and Dagger, Moshi and Glide support KSP, and Room 3 supports only KSP. On AGP 9, kapt requires a legacy plugin, which is a further nudge to migrate.

### Q12. How would you speed up a slow Android build?

Measure first with a build scan (`--scan`) or `--profile`: separate configuration time from execution time, find the slowest tasks and cache misses.

Then, typical wins in order of effort:

1. Enable the build cache, parallel execution and the configuration cache; size the daemon heaps.
2. Replace kapt with KSP.
3. Fix eager task APIs and configuration-time work in scripts and plugins.
4. Replace `api` with `implementation` and remove unused dependencies.
5. Move from `buildSrc` to an included build.
6. Add a remote build cache fed by CI.
7. Modularise along features so changes recompile less, and keep a leaf module for volatile values like the git SHA.
8. Make sure the IDE and CI use the same JDK and Gradle properties so caches are shared.

Then track build time as a metric so regressions are caught.

### Q13. What is `compileOnly` used for on Android, and what are the risks?

It puts a dependency on the compile classpath but not the runtime classpath. Uses: annotation-only artifacts that are not needed at runtime, APIs provided by the platform or by another module at runtime, and optional integrations in libraries where the consumer supplies the dependency.

The risk is a `ClassNotFoundException` or `NoClassDefFoundError` at runtime if the class is actually used and nobody provides it. In apps it is rare; in libraries it needs a clear contract and defensive checks for the optional class.

### Q14. How do you share a version catalog with an included build like `build-logic`?

The generated `libs` accessors are not automatically available to precompiled plugins in an included build. Two common approaches:

1. Inside plugin code, look up the catalog at runtime: `extensions.getByType<VersionCatalogsExtension>().named("libs").findLibrary("alias")`.
2. In `build-logic/settings.gradle.kts`, create a catalog from the same file: `versionCatalogs { create("libs") { from(files("../gradle/libs.versions.toml")) } }`, which lets the included build's own `build.gradle.kts` use `libs` for its dependencies (AGP and KGP artifacts to compile against).

Now in Android uses the second for the included build's dependencies and runtime lookups inside convention plugins.

### Q15. What is variant-aware dependency resolution?

Gradle describes each published variant of a module with attributes (usage, target JVM version, Android build type, flavor dimensions). When a consumer resolves a configuration, Gradle picks the variant whose attributes match the consumer's request.

On Android this is how `app`'s `debug` variant consumes a library module's `debug` variant. When they do not match (the app has a `staging` build type the library lacks), you supply `matchingFallbacks` or `missingDimensionStrategy`. It also explains errors like "Cannot choose between the following variants": two candidates match equally and Gradle needs another attribute to decide.

### Q16. How do you keep dependency upgrades safe in a large app?

Automate and gate. Renovate or Dependabot opens PRs from the version catalog, grouped by family (AndroidX, Kotlin and KSP, Compose BOM) and scheduled so they do not flood the queue. CI runs unit tests, lint, a release build with R8 and a smoke set of instrumented or screenshot tests on each.

I also check binary compatibility risks: major versions of transitive libraries, `dependencyInsight` diffs of the runtime classpath (some teams commit a dependency list and diff it in PRs), and dependency locking for reproducible builds. Risky upgrades (Kotlin, AGP, Compose, Room major versions) get an owner, release notes review and a staged rollout behind normal release monitoring.

### Q17. What would you put in `gradle.properties`, and what should not be there?

Build behaviour that applies to everyone: daemon and Kotlin daemon JVM arguments, `org.gradle.parallel`, `org.gradle.caching`, `org.gradle.configuration-cache`, Android flags that differ from defaults (and temporarily the AGP 9 opt-out flags during migration).

Not there: secrets (signing passwords, API keys), which belong in CI secret stores or the user's `~/.gradle/gradle.properties` and are read through `providers.gradleProperty` or environment variables; machine-specific paths, which belong in `local.properties`; and per-variant values, which belong in the DSL or generated sources.

### Q18. Your CI build takes 25 minutes and configuration alone takes 90 seconds on a 150-module project. Walk me through what you would do.

First, data: a build scan of a CI run and a local run, broken down by phase, with configuration cache and build cache status.

For configuration time: check whether the configuration cache is enabled and why it misses (each miss is listed with its cause, often an environment variable or a plugin reading `Project` at execution); profile configuration to find plugins with eager task creation, `allprojects`/`subprojects` blocks, or configuration-time dependency resolution; move logic from `buildSrc` to an included build; remove cross-project configuration.

For execution: enable remote build cache and check the hit rate on CI; fix non-relocatable inputs; migrate kapt modules to KSP; split CI into parallel jobs (unit tests per module group, lint, assemble) and only run affected modules on PRs using the module graph; use Gradle Managed Devices or sharding for instrumented tests.

Then set a budget, report build times on a dashboard, and add a check that fails when a new plugin introduces configuration cache problems.

## Problem solving

### Problem 1: Migrate a Groovy build with hardcoded versions to KTS and a catalog

A 12-module project uses Groovy build files, `ext.kotlin_version` in the root script, `subprojects {}` to configure Android defaults, and kapt for Room and Hilt. Plan the migration and show the end state of one library module.

#### Solution

Order matters, because each step should leave a green build:

1. **Catalog first, still Groovy**: create `gradle/libs.versions.toml` with every coordinate and plugin; replace hardcoded strings with `libs.*` accessors (Groovy supports them too). Remove `ext` versions.
2. **Plugins block**: move to `plugins { alias(libs.plugins...) apply false }` in the root and `plugins { alias(...) }` in modules; remove `buildscript { classpath }` for plugins now resolved through `pluginManagement`.
3. **Convention plugins**: create `build-logic` as an included build; move the `subprojects {}` Android defaults into `app.android.library` and `app.android.application` plugins; delete `subprojects {}`.
4. **KSP**: replace `kapt` with `ksp` for Room and Hilt module by module; remove the kapt plugin when a module has no kapt processors left.
5. **KTS**: rename files to `.kts` one module at a time (convention plugins make each file small, so this is mostly mechanical: quotes, `=` assignments, `isMinifyEnabled`).
6. **AGP 9**: remove `org.jetbrains.kotlin.android`, move compiler options into `kotlin { }`, set `targetSdk` explicitly, enable `buildConfig` or `resValues` only where used.
7. **Caching**: enable configuration cache with `problems=warn`, fix reported issues, then switch to failing on problems.

End state of a library module:

```kotlin
// core/database/build.gradle.kts
plugins {
    alias(libs.plugins.app.android.library)    // compileSdk, minSdk, toolchain, lint, test defaults
    alias(libs.plugins.app.hilt)               // applies Hilt and adds ksp(hilt-compiler)
    alias(libs.plugins.room)
    alias(libs.plugins.ksp)
}

android {
    namespace = "com.example.core.database"
}

room {
    schemaDirectory("$projectDir/schemas")     // exported schemas for migration tests
}

dependencies {
    implementation(projects.core.model)
    implementation(libs.androidx.room.runtime)
    ksp(libs.androidx.room.compiler)
    androidTestImplementation(libs.androidx.room.testing)
}
```

The convention plugin aliases (`app-android-library`, `app-hilt`) are declared in the catalog's `[plugins]` section without versions, since they come from the included build. The trade-off: the migration costs a few days spread over a sprint, and in return version bumps become one-line catalog changes, module files shrink to under 30 lines, and kapt removal usually gives a noticeable compile-time reduction that you can measure with build scans before and after.

### Problem 2: The release build crashes with `NoSuchMethodError`

After adding a payments SDK, the debug build works, but release crashes on checkout with `java.lang.NoSuchMethodError: No virtual method ... in class Lokhttp3/...`. Diagnose and fix.

#### Solution

Two candidate causes, which you separate quickly:

1. **Dependency version conflict**: the SDK was compiled against a different major version of OkHttp than the one Gradle selected. Run `dependencyInsight` on `releaseRuntimeClasspath` (not compile classpath; the runtime one is what ships). If it shows "By conflict resolution: between versions 5.x and 4.x", the SDK expects 4.x APIs. For debug to work, its classpath must resolve differently (for example through a `debugImplementation` tool), or nobody ran checkout in debug; compare with `debugRuntimeClasspath`.
2. **R8**: a method was removed or renamed because the SDK calls it reflectively and its consumer keep rules are incomplete. On AGP 9, strict full-mode keep rules can expose this. Check whether the debug build with `isMinifyEnabled = true` also crashes, and retrace the stack trace with the mapping file.

If it is the version conflict:

```kotlin
dependencies {
    implementation(libs.payments.sdk)
    constraints {
        // Hold OkHttp at the version the SDK supports, only if nothing else needs 5.x
        implementation("com.squareup.okhttp3:okhttp") {
            version { strictly("4.12.0") }
            because("payments-sdk 7.x is built against OkHttp 4; remove when the vendor ships an OkHttp 5 build")
        }
    }
}
```

Know what `strictly` does here: declared in the app itself, it wins over transitive requests, so a library that needs OkHttp 5 is silently downgraded to 4.12.0 and can now crash in turn. (Resolution fails only when a dependency's own strict version conflicts with what the app requires.) Check `dependencyInsight` for anything that requires 5.x first; if something does, no single version satisfies both. The real fixes are, in order of preference: upgrade the SDK to a version built for OkHttp 5; ask the vendor; or isolate the SDK (some vendors ship a shaded variant with relocated dependencies).

If it is R8, add the minimal keep rule for the reflected members, report the missing consumer rules to the vendor, and add a release-build instrumented smoke test of the checkout path to CI so this class of failure is caught before release.

### Problem 3: Make an expensive build script configuration-cache compatible

This script runs on every build and takes 3 seconds of configuration. Make it fast and compatible with the configuration cache.

```kotlin
// app/build.gradle.kts (excerpt)
val gitCount = Runtime.getRuntime().exec("git rev-list --count HEAD").inputStream.bufferedReader().readText().trim()

android {
    defaultConfig {
        versionCode = gitCount.toInt()
    }
}

tasks.create("uploadMapping") {
    dependsOn("assembleRelease")
    doLast {
        val mapping = File(project.buildDir, "outputs/mapping/release/mapping.txt")
        println("Uploading ${mapping.length()} bytes for ${project.version}")
        // upload ...
    }
}
```

#### Solution

Problems: an untracked process runs at configuration time on every build, including `help`; `tasks.create` is eager; the task action reads `project` and uses the deprecated `buildDir`; the mapping file path is hardcoded instead of wired to the producing task's output.

```kotlin
// app/build.gradle.kts
import com.android.build.api.artifact.SingleArtifact

// Lazy: git runs only when a task needs the value. If a provider like this is read during
// configuration, it becomes a configuration cache input and git runs again on every build.
val gitCommitCount: Provider<Int> = providers.exec {
    commandLine("git", "rev-list", "--count", "HEAD")
}.standardOutput.asText.map { it.trim().toInt() }

// Allow CI to override without running git at all
val versionCodeOverride: Provider<Int> = providers.gradleProperty("versionCode").map(String::toInt)

androidComponents {
    onVariants(selector().withBuildType("release")) { variant ->
        val code = versionCodeOverride.orElse(gitCommitCount)
        variant.outputs.forEach { output -> output.versionCode.set(code) }

        val mapping = variant.artifacts.get(SingleArtifact.OBFUSCATION_MAPPING_FILE)
        tasks.register<UploadMappingTask>("upload${variant.name.replaceFirstChar(Char::uppercase)}Mapping") {
            mappingFile.set(mapping)                   // implicit dependency on the R8 task
            appVersion.set(code.map(Int::toString))
        }
    }
}
```

```kotlin
// build-logic: the task, with declared inputs and no Project access
abstract class UploadMappingTask : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE)
    abstract val mappingFile: RegularFileProperty

    @get:Input abstract val appVersion: Property<String>

    @TaskAction
    fun upload() {
        val file = mappingFile.get().asFile
        logger.lifecycle("Uploading ${file.length()} bytes for ${appVersion.get()}")
        // upload with an HTTP client; credentials from a provider passed in as an input
    }
}
```

What changed and why:

| Before | After | Benefit |
| --- | --- | --- |
| `exec` at configuration | `providers.exec` mapped lazily, overridable by a property | Nothing runs during configuration; CI can pass `-PversionCode` and skip git |
| `defaultConfig.versionCode` from a string | `output.versionCode.set(provider)` in `onVariants` | Only release variants pay for it, value stays lazy |
| `tasks.create` with `dependsOn` | `tasks.register` with the artifact provider as input | Created only when requested; dependency on R8 inferred |
| `project.buildDir` path | `SingleArtifact.OBFUSCATION_MAPPING_FILE` | Correct location for every variant and AGP version |
| `project.version` in `doLast` | `Property<String>` input | Configuration cache compatible |

`providers.exec` is still a process launch whenever a task needs the value, so passing it from CI as a property is cheapest. Locally, debug builds do not need the release version code, so they do not resolve it.

## Recap

- Gradle has three phases: initialization (settings), configuration (all build scripts, task graph), execution (selected tasks); configuration runs on every build unless the configuration cache is reused.
- Tasks declare inputs and outputs, which drive ordering, up-to-date checks and the build cache; make inputs deterministic and relocatable.
- Use lazy APIs: `register`, `named`, `configureEach`, `Property` and `Provider`; never read `Project` in task actions.
- The configuration cache is Gradle 9's preferred mode but must be enabled; Isolated Projects is still incubating, so avoid cross-project configuration.
- Kotlin DSL accessors come from the `plugins {}` block; keep build logic in an included `build-logic` build with convention plugins, not `buildSrc`.
- Version catalogs centralise coordinates but do not enforce versions; BOMs consumed as `platform` align families; conflict resolution picks the highest version.
- `implementation` by default, `api` only for types in your public API; diagnose classpaths with `dependencies`, `dependencyInsight` and build scans.
- AGP 9: built-in Kotlin, new DSL, legacy variant API removed, Gradle 9.1+ and JDK 17 (higher Gradle for later 9.x), `targetSdk` defaults to `compileSdk`, `resValues` off, stricter R8 keep rules.
- KSP replaces kapt: no Java stubs, Kotlin-aware, incremental and multiplatform; kapt is in maintenance and needs a legacy plugin on AGP 9.
