---
title: Build Variants, Flavors & Convention Plugins
summary: Build types, product flavors and dimensions, source set merging, BuildConfig and resValues under AGP 9, manifest placeholders, the androidComponents variant API, and convention plugins in an included build-logic.
level: advanced
tags: [android, gradle, agp, build-variants, product-flavors, convention-plugins, build-logic, variant-api]
checked: 2026-12-23
---

## Overview

A **build variant** is one concrete output of an Android module: one build type combined with one value from each product flavor dimension. `stagingDebug`, `prodRelease` and `brandAProdRelease` are variants. Each variant has its own merged source set, merged manifest, resources, dependencies, signing config and tasks.

Interviewers ask about variants because they sit where product needs (environments, white labels, free and paid tiers) meet build cost. A senior candidate is expected to know four things well:

1. The model: build types versus flavors, dimensions, and how the variant matrix grows.
2. What gets merged and in which priority order (code, resources, manifests, dependencies).
3. How to customise variants in code with the **variant API** (`androidComponents`), now the only API since AGP 9 removed the legacy `applicationVariants`.
4. How to keep 50 module build scripts consistent with **convention plugins** in an included `build-logic` build.

The Gradle lifecycle, version catalogs and dependency configurations belong to "Gradle, KTS & Version Catalogs" in this section. Signing keys and Play delivery belong to "Signing, App Bundles & Play Delivery" in the Release section.

## How it works under the hood

### The variant matrix

AGP builds a matrix from the DSL. Build types answer "how is it built" (debuggable, minified, signed with which key). Product flavors answer "what is built" (which backend, which brand, which tier). Every dimension multiplies the count.

```mermaid
flowchart LR
  BT["Build types: debug, release"] --> M["Variant matrix"]
  D1["Dimension brand: acme, globex"] --> M
  D2["Dimension environment: staging, prod"] --> M
  M --> V1["acmeStagingDebug"]
  M --> V2["acmeProdRelease"]
  M --> V3["globexStagingDebug"]
  M --> V4["... 8 variants in total"]
```

Two build types times two brands times two environments gives eight variants. The variant name is the flavors in the order of `flavorDimensions`, then the build type, in camel case. Each variant gets its own tasks (`assembleAcmeProdRelease`, `testAcmeStagingDebugUnitTest`), so a large matrix slows configuration and makes `./gradlew build` run everything many times. The usual fix is to **disable variants that nobody ships** with `beforeVariants`.

| Concept | Purpose | Typical values | Defaults |
| --- | --- | --- | --- |
| Build type | How the output is built | `debug`, `release`, `benchmark` | `debug` and `release` always exist |
| Product flavor | What is built | `staging`/`prod`, `free`/`paid`, brands | None |
| Flavor dimension | Groups mutually exclusive flavors | `environment`, `tier`, `brand` | Required as soon as you declare flavors |
| Variant | Build type plus one flavor per dimension | `freeProdRelease` | Computed by AGP |

### Build types

A build type sets compile and packaging behaviour: `isDebuggable`, `isMinifyEnabled` and `isShrinkResources` (or the new `optimization {}` block from AGP 9.3), `signingConfig`, `applicationIdSuffix`, `versionNameSuffix`, `isProfileable`. `debug` is debuggable and signed with the debug keystore by default. `release` is not debuggable and has no signing config until you give it one.

Extra build types are cheap to add and useful: a `benchmark` type that is release-like but signed with the debug key and profileable, so Macrobenchmark and Baseline Profile generation can install it. `initWith(getByName("release"))` copies another build type's settings, and `matchingFallbacks` tells AGP what to use when a library does not have that build type.

### Product flavors and dimensions

Flavors can override most of `defaultConfig`: `applicationId` or `applicationIdSuffix`, `versionCode`, `minSdk`, `buildConfigField`, `resValue`, `manifestPlaceholders`, signing config and test instrumentation runner. Every flavor must belong to a dimension. The order of `flavorDimensions` decides two things: the order in the variant name, and **priority** when two flavors set the same property or provide the same resource (the first dimension wins).

### Variant-aware dependency resolution

When `:app` depends on `:core:network`, Gradle does not pick "a library". It picks the library variant whose **attributes** match the consumer's: build type, flavor values per dimension, and usage (API or runtime, Android or JVM). This is Gradle's variant-aware resolution, and AGP publishes those attributes on every variant.

Mismatches are the classic error ("Could not resolve ... No matching variant"). The two tools to fix them:

| Situation | Tool | Where |
| --- | --- | --- |
| App has a build type the library lacks (`benchmark`) | `matchingFallbacks += listOf("release")` | App build type |
| App has a flavor value the library lacks (`acme`) | `matchingFallbacks += listOf(...)` | App flavor |
| Library has a dimension the app lacks | `missingDimensionStrategy("tier", "free")` | App `defaultConfig` or flavor |
| App has a dimension the library lacks | Nothing needed | AGP ignores it |

The senior rule: **libraries should almost never have flavors**. Flavors in a library force every consumer to choose and multiply variants across the whole graph. Put environment or brand choices behind an interface and bind the implementation in the app module, or pass values at runtime.

### Source sets and merge priority

Each variant reads from several source sets: `main`, one per build type, one per flavor, one per flavor combination and one for the full variant, plus test source sets (`test`, `testDebug`, `androidTest`). Different kinds of file merge differently.

```mermaid
flowchart TD
  V["src/acmeProdRelease: full variant, highest"] --> BT["src/release: build type"]
  BT --> FC["src/acmeProd: flavor combination"]
  FC --> F1["src/acme: first dimension flavor"]
  F1 --> F2["src/prod: second dimension flavor"]
  F2 --> MN["src/main"]
  MN --> L["Library dependencies, lowest"]
```

- **Resources and assets**: overlaid by priority. A `strings.xml` key defined in `src/acme/res` overrides the same key in `src/main/res`. Library resources are lowest, so an app can override a library string (which is also how accidental overrides happen; give library resources a prefix with `resourcePrefix`).
- **Manifests**: merged by the manifest merger in the same priority order, then library manifests are merged in.
- **Kotlin and Java sources**: **not overlaid**. All applicable source directories are compiled together, so the same class in `main` and in `acme` is a duplicate class error. A class that differs per flavor must live in every flavor's source set (or in each build type's), not in `main`.
- **Dependencies**: additive. `acmeImplementation(...)` and `releaseImplementation(...)` add to `implementation`.

Run `./gradlew :app:sourceSets` on AGP 8 to print the directories. That report task is removed in AGP 9, so on AGP 9 rely on the IDE's Build Variants view or the variant API's `variant.sources` to inspect them.

### Manifest merging and placeholders

`manifestPlaceholders` inject values into the manifest at merge time: `${appAuthRedirectScheme}`, `${mapsApiKey}`, or a deep link host per environment. `${applicationId}` is always available. The merger applies markers such as `tools:replace`, `tools:remove` and `tools:node="merge"`, and writes a report to `build/outputs/logs/manifest-merger-<variant>-report.txt`, which is the first place to look when a permission or an `exported` attribute appears from nowhere (usually from a library).

### BuildConfig, resValues and generated sources under AGP 8 and 9

| Feature | Generates | Default | Enable per module |
| --- | --- | --- | --- |
| `buildConfig` | `BuildConfig` Java class with `DEBUG`, `BUILD_TYPE`, `FLAVOR`, `VERSION_*` and your `buildConfigField`s | Off since AGP 8.0 | `buildFeatures { buildConfig = true }` |
| `resValues` | Generated `values` XML from `resValue(...)` | Off since AGP 9.0 | `buildFeatures { resValues = true }` |
| `aidl`, `renderScript`, `shaders` | Respective generated code | Off (shaders since AGP 9.0); AGP 9 also removed the global `gradle.properties` switches for AIDL and RenderScript | `buildFeatures { ... }` |

They were turned off because generating them for every module cost build time and caused unnecessary recompilation: a `BuildConfig` that contains a version code changes on every release and invalidates everything that reads it. Global `gradle.properties` defaults such as `android.defaults.buildfeatures.resvalues` turn a feature back on everywhere and bring that cost back, so let each module that needs one turn it on in its own script (or in a convention plugin).

Good practice: only the app module generates `BuildConfig`. Library modules receive values through constructor parameters or a small `AppConfig` interface bound in DI. Two side effects worth knowing:

- `BuildConfig.DEBUG` is a compile-time constant, so `if (BuildConfig.DEBUG)` blocks are removed by the compiler and R8 in release.
- A library module's `BuildConfig.DEBUG` reflects the **library's** variant, which under `matchingFallbacks` may not be what the app is building.

### The variant API: `androidComponents`

The DSL (`android { }`) describes intent. The **variant API** lets plugins and build scripts act on each computed variant. AGP 9 turned on the new DSL by default (`android.newDsl=true`), which removes the legacy variant API (`applicationVariants`, `libraryVariants`, `variantFilter`) and the old `BaseExtension` types. The opt-out flag is planned for removal in AGP 10.

The API runs callbacks at three points:

```mermaid
sequenceDiagram
  participant S as BuildScript
  participant AGP as AGP
  participant G as Gradle
  S->>AGP: android DSL blocks
  AGP->>S: finalizeDsl, last chance to edit DSL objects
  AGP->>S: beforeVariants, per VariantBuilder, enable or disable, minSdk
  AGP->>S: onVariants, per Variant, lazy properties and artifacts
  S->>G: register tasks wired to variant.artifacts and variant.sources
  G->>G: execution phase runs only the requested tasks
```

| Callback | Receives | Use it for | Must not |
| --- | --- | --- | --- |
| `finalizeDsl` | The DSL extension | Defaults that depend on other DSL values | Read variant data |
| `beforeVariants` | `VariantBuilder` | Disable variants, toggle unit or android tests, change `minSdk` per variant | Read computed values |
| `onVariants` | `Variant` | Read and set lazy properties (`buildConfigFields`, `resValues`, `manifestPlaceholders`, `outputs`), add generated sources, transform artifacts | Resolve providers eagerly at configuration time |

The core idea is **lazy properties**. A variant's `applicationId`, version code and artifacts are Gradle `Property`/`Provider` objects. You wire a task's output into them and Gradle computes values only when a task actually needs them. This is what makes the configuration cache and fast configuration possible, and it is why the old pattern (`applicationVariants.all { variant.outputs.each { it.outputFileName = ... } }`) had to go: it read and mutated eagerly during configuration.

The **Artifacts API** is the supported way to read or replace build outputs: `variant.artifacts.get(SingleArtifact.APK)`, `SingleArtifact.BUNDLE`, `SingleArtifact.OBFUSCATION_MAPPING_FILE`, `SingleArtifact.MERGED_MANIFEST`, and `use(task).wiredWithFiles(...).toTransform(...)` to transform one. Plugins that reached into internal task names (`mergeReleaseResources`, `transformClassesWithDexFor...`) broke on every AGP release; the artifacts API is the contract that does not.

### Convention plugins and `build-logic`

Without shared build logic, every module copies the same 40 lines (compileSdk, minSdk, Java and Kotlin targets, lint options, test runner, Compose setup) and they drift. A **convention plugin** is a Gradle plugin that applies and configures other plugins for one kind of module, so a feature module's script becomes three lines.

```mermaid
flowchart TD
  SET["settings.gradle.kts: includeBuild build-logic"] --> BL["build-logic: included build"]
  BL --> P1["myapp.android.application"]
  BL --> P2["myapp.android.library"]
  BL --> P3["myapp.android.feature"]
  BL --> P4["myapp.jvm.library"]
  P3 -->|"applies"| P2
  P3 -->|"adds"| H["Hilt, Compose, core:ui, core:domain deps"]
  P1 --> APP[":app"]
  P3 --> FEAT[":feature:search"]
  P2 --> CORE[":core:data"]
```

Where the build logic lives matters:

| Option | How it works | Pros | Cons |
| --- | --- | --- | --- |
| `subprojects {}` / `allprojects {}` in the root script | Root configures every project | Quick | Couples projects, breaks project isolation, hard to reason about, discouraged |
| `buildSrc` | Special directory, built before the main build and put on every script's classpath | Zero setup | A change anywhere in it invalidates the classpath of every build script, so configuration and up-to-date checks are lost for the whole build |
| Included build (`build-logic`) | A separate build included through `pluginManagement { includeBuild("build-logic") }` | Only plugins you apply are on the classpath, can be split into several projects, the standard in Now in Android and most large apps | A little setup, needs the catalog wired in manually |
| Published plugins | Versioned artifacts in a repository | Shared across many repositories | Release process, slower iteration |

Inside `build-logic` you can write **binary plugins** (classes implementing `Plugin<Project>`, registered with `gradlePlugin { plugins { register(...) } }`) or **precompiled script plugins** (`myapp.android.library.gradle.kts` files compiled into plugins). Binary plugins are the common choice for Android conventions because they are plain Kotlin, easy to refactor and test, and avoid the accessor generation cost of precompiled scripts. Inside a binary plugin there are no generated accessors, so you write `extensions.configure<LibraryExtension> { }` instead of `android { }`, and look up the version catalog with `VersionCatalogsExtension`.

### Keeping build scripts maintainable

The rules large teams converge on:

- **Module scripts declare, conventions decide.** A feature module script lists plugins (by id), a namespace and dependencies. No `compileSdk`, no `kotlinOptions`, no `if` statements.
- **Composition over inheritance.** Small conventions (`android.library`, `android.compose`, `hilt`, `android.lint`) composed by bigger ones (`android.feature`), not one giant "base" plugin with flags.
- **No cross-project configuration.** A convention configures only the project it is applied to. This keeps configuration cache and Gradle's isolated projects mode possible.
- **Lazy everything.** `tasks.register` not `tasks.create`, `configureEach` not `all`, providers not `.get()` at configuration time.
- **One source of truth for versions:** the version catalog, read by both module scripts and conventions.
- **Few variants.** Every flavor dimension is a multiplier on CI time; prefer runtime configuration or remote config where a build-time switch is not required.

## Code examples

### App module: build types, flavors and dimensions

```kotlin
// app/build.gradle.kts
plugins {
    alias(libs.plugins.myapp.android.application)   // convention plugin, see below
    alias(libs.plugins.myapp.hilt)
}

android {
    namespace = "com.example.shop"          // R and BuildConfig package, independent of applicationId

    defaultConfig {
        applicationId = "com.example.shop"
        versionCode = 4120
        versionName = "4.12.0"
    }

    buildFeatures {
        buildConfig = true                 // off by default since AGP 8.0
        resValues = true                   // off by default since AGP 9.0
    }

    // Order matters: "brand" has higher priority than "environment"
    flavorDimensions += listOf("brand", "environment")

    productFlavors {
        create("acme") {
            dimension = "brand"
            applicationId = "com.acme.shop"
            resValue("string", "app_name", "Acme Shop")
        }
        create("globex") {
            dimension = "brand"
            applicationId = "com.globex.shop"
            resValue("string", "app_name", "Globex Store")
        }
        create("staging") {
            dimension = "environment"
            applicationIdSuffix = ".staging"   // installs side by side with prod
            versionNameSuffix = "-staging"
            buildConfigField("String", "API_BASE_URL", "\"https://api.staging.example.com/\"")
            manifestPlaceholders["deepLinkHost"] = "staging.example.com"
        }
        create("prod") {
            dimension = "environment"
            buildConfigField("String", "API_BASE_URL", "\"https://api.example.com/\"")
            manifestPlaceholders["deepLinkHost"] = "example.com"
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            isDebuggable = true
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = signingConfigs.getByName("debug") // replaced by CI with the upload key
        }
        // Release-like, but installable by benchmark tooling
        create("benchmark") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            isProfileable = true
            matchingFallbacks += listOf("release")   // libraries have no "benchmark" type
        }
    }
}

dependencies {
    implementation(projects.core.data)
    // Flavor-specific dependency: only staging builds ship the network inspector
    "stagingImplementation"(libs.chucker)
    "prodImplementation"(libs.chucker.noop)
}
```

The manifest then uses the placeholder:

```xml
<!-- app/src/main/AndroidManifest.xml -->
<activity
    android:name=".MainActivity"
    android:exported="true">
    <intent-filter android:autoVerify="true">
        <action android:name="android.intent.action.VIEW" />
        <category android:name="android.intent.category.DEFAULT" />
        <category android:name="android.intent.category.BROWSABLE" />
        <data android:scheme="https" android:host="${deepLinkHost}" />
    </intent-filter>
</activity>
```

Flavor-only dependency configurations like `stagingImplementation` have no generated accessor until the flavor exists, which is why they are written as strings.

### A class that differs per flavor

```text
app/src/
  main/kotlin/com/example/shop/   <- no AnalyticsModule here
  staging/kotlin/com/example/shop/di/AnalyticsModule.kt
  prod/kotlin/com/example/shop/di/AnalyticsModule.kt
  acme/res/values/colors.xml      <- overrides main colours for the acme brand
  main/res/values/colors.xml
```

```kotlin
// app/src/staging/kotlin/com/example/shop/di/AnalyticsModule.kt
package com.example.shop.di

import com.example.core.analytics.AnalyticsTracker
import com.example.core.analytics.LogcatAnalyticsTracker
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

// Same fully qualified name exists in src/prod; only one is compiled per variant.
@Module
@InstallIn(SingletonComponent::class)
interface AnalyticsModule {
    @Binds
    fun bindTracker(impl: LogcatAnalyticsTracker): AnalyticsTracker
}
```

The flavor-specific surface is one small DI module. Everything else is shared, testable code that depends on the `AnalyticsTracker` interface.

### Disabling variants and setting values with `androidComponents`

```kotlin
// app/build.gradle.kts (continued)
import com.android.build.api.variant.BuildConfigField
import com.android.build.api.variant.ResValue

androidComponents {
    // 1. Remove variants nobody ships: no staging release, no benchmark of staging
    beforeVariants(selector().withFlavor("environment" to "staging")) { variantBuilder ->
        if (variantBuilder.buildType != "debug") {
            variantBuilder.enable = false
        }
    }

    // 2. Run instrumented tests for one brand only, to save CI time
    //    (they exist only for testBuildType, which is debug by default)
    beforeVariants(selector().withFlavor("brand" to "globex")) { variantBuilder ->
        variantBuilder.androidTest.enable = false
    }

    // 3. Per-variant computed values, lazily
    onVariants { variant ->
        val gitSha = providers.exec {
            commandLine("git", "rev-parse", "--short", "HEAD")
        }.standardOutput.asText.map { it.trim() }

        variant.buildConfigFields?.put(
            "GIT_SHA",
            gitSha.map { sha -> BuildConfigField("String", "\"$sha\"", "commit of this build") },
        )

        variant.resValues.put(
            variant.makeResValueKey("string", "build_variant_label"),
            ResValue(variant.name, null),
        )
    }
}
```

`providers.exec` is configuration-cache friendly: here it is only wired into a property, so git runs when a task needs the value, and if a script reads it during configuration, Gradle tracks it as an input. A direct `Runtime.getRuntime().exec(...)` at configuration time would run on every build and break the cache. Note that putting a changing value (the git SHA) in `BuildConfig` makes the app module recompile on every commit; keep such values in the app module only, or in a resource or asset that does not force Kotlin recompilation.

### A custom task wired through the Artifacts API

A task that writes a build info JSON into the APK's assets, registered once per variant and wired as a generated source directory.

```kotlin
// build-logic/convention/src/main/kotlin/BuildInfoTask.kt
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.TaskAction

@CacheableTask
abstract class BuildInfoTask : DefaultTask() {
    @get:Input abstract val variantName: Property<String>
    @get:Input abstract val versionName: Property<String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun write() {
        val dir = outputDir.get().asFile
        dir.mkdirs()
        dir.resolve("build_info.json").writeText(
            """{"variant":"${variantName.get()}","version":"${versionName.get()}"}""",
        )
    }
}
```

```kotlin
// Inside a convention plugin's apply(), after the application plugin is applied
import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.register

extensions.configure<ApplicationAndroidComponentsExtension> {
    onVariants { variant ->
        val task = tasks.register<BuildInfoTask>("generate${variant.name.replaceFirstChar { it.uppercase() }}BuildInfo") {
            variantName.set(variant.name)
            // versionName is a lazy property of the main output
            versionName.set(variant.outputs.first().versionName.orElse("unknown"))
        }
        // AGP sets outputDir and adds the directory to this variant's assets
        variant.sources.assets?.addGeneratedSourceDirectory(task, BuildInfoTask::outputDir)
    }
}
```

No task names are hard-coded, nothing hooks `mergeAssets` with `dependsOn`, and the task is cacheable because inputs and outputs are declared.

### Setting up `build-logic` as an included build

```kotlin
// settings.gradle.kts (root)
pluginManagement {
    includeBuild("build-logic")          // conventions become resolvable plugin ids
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

enableFeaturePreview("TYPESAFE_PROJECT_ACCESSORS")   // projects.core.data accessors
rootProject.name = "shop"
include(":app", ":core:data", ":core:ui", ":feature:search")
```

```kotlin
// build-logic/settings.gradle.kts
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
    // Reuse the main build's catalog inside build-logic
    versionCatalogs {
        create("libs") {
            from(files("../gradle/libs.versions.toml"))
        }
    }
}
rootProject.name = "build-logic"
include(":convention")
```

```kotlin
// build-logic/convention/build.gradle.kts
plugins {
    `kotlin-dsl`
}

dependencies {
    // compileOnly: the real versions come from the main build's plugin classpath
    compileOnly(libs.android.gradlePlugin)
    compileOnly(libs.kotlin.gradlePlugin)
    compileOnly(libs.compose.gradlePlugin)
}

gradlePlugin {
    plugins {
        register("androidApplication") {
            id = "myapp.android.application"
            implementationClass = "AndroidApplicationConventionPlugin"
        }
        register("androidLibrary") {
            id = "myapp.android.library"
            implementationClass = "AndroidLibraryConventionPlugin"
        }
        register("androidFeature") {
            id = "myapp.android.feature"
            implementationClass = "AndroidFeatureConventionPlugin"
        }
        // myapp.android.compose and myapp.hilt are registered the same way
    }
}
```

```toml
# gradle/libs.versions.toml (excerpt)
[versions]
agp = "9.5.3"
kotlin = "2.5.0"

[libraries]
android-gradlePlugin = { group = "com.android.tools.build", name = "gradle", version.ref = "agp" }
kotlin-gradlePlugin = { group = "org.jetbrains.kotlin", name = "kotlin-gradle-plugin", version.ref = "kotlin" }
compose-gradlePlugin = { group = "org.jetbrains.kotlin", name = "compose-compiler-gradle-plugin", version.ref = "kotlin" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
android-library = { id = "com.android.library", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
# Convention plugins have no version: they come from the included build
myapp-android-application = { id = "myapp.android.application" }
myapp-android-library = { id = "myapp.android.library" }
myapp-android-feature = { id = "myapp.android.feature" }
myapp-hilt = { id = "myapp.hilt" }
```

### The convention plugins themselves

```kotlin
// build-logic/convention/src/main/kotlin/ProjectExtensions.kt
import org.gradle.api.Project
import org.gradle.api.artifacts.VersionCatalog
import org.gradle.api.artifacts.VersionCatalogsExtension
import org.gradle.kotlin.dsl.getByType

// No generated "libs" accessor inside binary plugins: look the catalog up by name
internal val Project.libs: VersionCatalog
    get() = extensions.getByType<VersionCatalogsExtension>().named("libs")

internal object AndroidDefaults {
    const val COMPILE_SDK = 37
    const val TARGET_SDK = 36
    const val MIN_SDK = 24
}
```

```kotlin
// build-logic/convention/src/main/kotlin/AndroidLibraryConventionPlugin.kt
import com.android.build.api.dsl.LibraryExtension
import org.gradle.api.JavaVersion
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.dependencies
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinAndroidProjectExtension

class AndroidLibraryConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        // AGP 9 has built-in Kotlin: no separate org.jetbrains.kotlin.android plugin
        pluginManager.apply("com.android.library")

        extensions.configure<LibraryExtension> {
            compileSdk = AndroidDefaults.COMPILE_SDK
            defaultConfig {
                minSdk = AndroidDefaults.MIN_SDK
                testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
                // AGP 9 fails the build if a listed keep file does not exist
                if (file("consumer-rules.pro").exists()) consumerProguardFiles("consumer-rules.pro")
            }
            compileOptions {
                sourceCompatibility = JavaVersion.VERSION_17
                targetCompatibility = JavaVersion.VERSION_17
            }
            // Lint flags resources without the module prefix, avoiding silent overrides
            resourcePrefix = path.split(":").drop(1).joinToString("_") + "_"
            lint {
                warningsAsErrors = false
                abortOnError = true
            }
        }

        extensions.configure<KotlinAndroidProjectExtension> {
            compilerOptions.jvmTarget.set(JvmTarget.JVM_17)
        }

        dependencies {
            add("testImplementation", libs.findLibrary("junit").get())
            add("testImplementation", libs.findLibrary("kotlinx-coroutines-test").get())
        }
    }
}
```

```kotlin
// build-logic/convention/src/main/kotlin/AndroidFeatureConventionPlugin.kt
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.kotlin.dsl.dependencies

// A feature = library + Compose + Hilt + the core modules every screen needs
class AndroidFeatureConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("myapp.android.library")
        pluginManager.apply("myapp.android.compose")
        pluginManager.apply("myapp.hilt")

        dependencies {
            add("implementation", project(":core:ui"))
            add("implementation", project(":core:domain"))
            add("implementation", libs.findLibrary("androidx-lifecycle-viewmodel-compose").get())
            add("implementation", libs.findLibrary("androidx-hilt-lifecycle-viewmodel-compose").get())
        }
    }
}
```

A feature module's script is now:

```kotlin
// feature/search/build.gradle.kts
plugins {
    alias(libs.plugins.myapp.android.feature)
}

android {
    namespace = "com.example.feature.search"
}

dependencies {
    implementation(projects.core.data)
}
```

The library convention above sets `targetSdk` nowhere on purpose: in library modules `targetSdk` is deprecated in the DSL, and in AGP 9 an app's `targetSdk` defaults to `compileSdk` when unset, so the application convention should set it explicitly from `AndroidDefaults.TARGET_SDK` to avoid an accidental bump when `compileSdk` moves.

## Pitfalls and interview traps

> [!TRAP]
> **"I put the staging and prod versions of `ApiConfig.kt` in `src/main` and `src/staging`, and the flavor overrides main."** Code does not overlay; only resources and assets do. Both files are compiled and you get a duplicate class error. A class that varies goes into every flavor's source set (or every build type's), and `main` must not contain it.

> [!TRAP]
> **"Add a flavor to the network library so it can point at staging."** Flavors in a library propagate to every consumer, which must then declare `missingDimensionStrategy` or matching flavors, and the variant count grows across the graph. Libraries take configuration as input (constructor parameter, DI binding, an interface the app implements). Flavors stay in the app module.

> [!TRAP]
> **"`applicationId` and `namespace` are the same thing."** Since AGP 7.3 and mandatory in AGP 8, `namespace` is the package of the generated `R` and `BuildConfig` classes and the base for relative class names in the manifest. `applicationId` is the identity on the device and in Play, and can differ per flavor. Changing `applicationId` after release creates a different app; changing `namespace` is a refactor.

> [!TRAP]
> **"`BuildConfig.DEBUG` tells a library whether the app is a debug build."** It tells you the **library's** variant. With `matchingFallbacks` or published AARs (normally the release variant), a library's `DEBUG` can be `false` in a debug app. Pass the flag in from the app, or use `ApplicationInfo.FLAG_DEBUGGABLE` at runtime.

> [!TRAP]
> **"I can still use `applicationVariants.all` to rename the APK."** Under AGP 9's default new DSL the legacy variant API is gone. Renaming outputs, filtering variants and reading the mapping file all go through `androidComponents` (`beforeVariants`, `onVariants`, `variant.artifacts`). For an output name, set `outputFileName` on each of `variant.outputs` (in the API since AGP 9.2); on 9.0 and 9.1, copy the artifact in a task that reads `SingleArtifact.APK` with `BuiltArtifactsLoader`.

> [!WARNING]
> **Secrets in `buildConfigField` are not secret.** Anything in `BuildConfig`, `resValue` or the manifest is in the APK in plain text, and obfuscation does not hide string constants. API keys that matter belong on the server or behind a backend proxy; client keys should be restricted by package name and signing certificate where the provider supports it. Also keep them out of the repository: read them from environment variables or `local.properties` through `providers`, not hard-coded strings.

> [!WARNING]
> **A changing `BuildConfig` field kills incremental builds.** A timestamp or git SHA in a `buildConfigField` of a widely used module changes `BuildConfig` on every build, so every class that reads it recompiles and the build cache misses. Put such values only in the app module, or in an asset generated by a cacheable task, and use a fixed value in debug.

> [!TRAP]
> **"`buildSrc` and an included `build-logic` are the same."** Both compile build logic first, but a change in `buildSrc` changes the classpath of every build script, invalidating configuration and many task up-to-date checks across the build. An included build is only on the classpath of projects that apply its plugins, can be split into smaller projects and is the pattern Now in Android and most large codebases use.

## Interview questions

### Q1. What is a build variant, and how is it different from a build type and a product flavor?

A build variant is the concrete thing AGP builds: one build type combined with one flavor from each flavor dimension. Build types describe **how** the app is built: debuggable or not, minified or not, which signing config, suffixes. Product flavors describe **what** is built: which backend environment, which brand, which feature tier. A module with `debug` and `release` and a `staging`/`prod` dimension has four variants: `stagingDebug`, `stagingRelease`, `prodDebug`, `prodRelease`.

Each variant has its own merged sources, resources, manifest, dependencies and tasks. That last point is the trade-off: the matrix multiplies configuration and CI time, so in practice you disable combinations nobody ships (for example `stagingRelease`) with `beforeVariants`.

### Q2. What are flavor dimensions and why does their order matter?

A dimension groups flavors that are mutually exclusive: you pick one `brand` and one `environment`. As soon as you declare flavors, each must belong to a dimension. The order in `flavorDimensions` matters twice. It sets the order in the variant name (`acmeProdRelease` with `brand` first). And it sets **priority**: when two flavors in different dimensions set the same `buildConfigField` or provide the same resource, the flavor from the first dimension wins. So the dimension that should override (often brand) goes first.

### Q3. In what order are source sets merged, and does that apply to Kotlin code?

From highest to lowest priority: the full variant source set (`src/acmeProdRelease`), the build type (`src/release`), the flavor combination (`src/acmeProd`), each single flavor in dimension order, `src/main`, and finally library dependencies.

That overlay applies to **resources, assets and manifests**. It does not apply to Kotlin or Java: all applicable source directories are compiled together, so the same class in two of them is a duplicate class error. A class that varies per flavor must exist in each flavor's source set and not in `main`. Dependencies are additive across configurations (`implementation` plus `prodImplementation` plus `releaseImplementation`).

I keep flavor-specific code tiny, usually one DI module per flavor that binds an interface, so most code stays in `main` and is tested once.

### Q4. Explain `matchingFallbacks` and `missingDimensionStrategy`.

Both solve variant-aware dependency resolution mismatches. When `:app` builds its `benchmark` variant, Gradle looks for a library variant with matching attributes. If the library has no `benchmark` build type, resolution fails unless the app says `matchingFallbacks += listOf("release")` on the `benchmark` build type: "if you do not have benchmark, give me release". The same property exists on flavors.

`missingDimensionStrategy` is for the opposite case: the **library** has a dimension the app does not have. The app has to pick one value: `missingDimensionStrategy("tier", "free")`. When the app has a dimension the library lacks, nothing is needed.

The better design is to avoid flavors in libraries entirely so neither is needed beyond custom build types.

### Q5. Why are `BuildConfig` and `resValues` off by default now, and what do you do instead?

`BuildConfig` generation has been off by default since AGP 8.0, and `resValues` since AGP 9.0. The reason is build performance: generating a class or resource for every module costs tasks, and a `BuildConfig` that contains changing values (version code, git SHA) forces recompilation of everything that reads it, which hurts incremental builds and cache hits across a modular project.

Instead: enable `buildConfig = true` only in the app module (or the few that need it). Libraries get values through constructor parameters or an `AppConfig` interface bound in DI from the app. For values that change every build, generate an asset with a cacheable task, or keep them only in the app module.

```kotlin
interface AppConfig { val apiBaseUrl: String; val isDebug: Boolean }

// app module, where BuildConfig exists
class BuildConfigAppConfig @Inject constructor() : AppConfig {
    override val apiBaseUrl = BuildConfig.API_BASE_URL
    override val isDebug = BuildConfig.DEBUG
}
```

### Q6. What are manifest placeholders and how does manifest merging work?

`manifestPlaceholders` are key-value pairs substituted into `${key}` expressions when the manifest is merged, for example a deep link host or an auth redirect scheme per environment. `${applicationId}` is always available and is the standard way to build unique authorities (`${applicationId}.fileprovider`).

The manifest merger combines manifests from the highest priority source set down to `main`, then merges each library's manifest. Conflicts are resolved by merge rules and markers: `tools:replace` overrides attributes, `tools:remove` and `tools:node="remove"` delete elements a library added. The merged manifest and a merge report (`build/outputs/logs/manifest-merger-<variant>-report.txt`) show where every element came from. A permission you never asked for, or an `exported` component, almost always comes from a library, and the report tells you which.

### Q7. What is the variant API and how does it differ from the DSL?

The DSL (`android { }`) declares intent: build types, flavors, defaults. The variant API (`androidComponents { }`) lets build scripts and plugins act on **each computed variant**. It has three callbacks: `finalizeDsl` (last edits to DSL objects), `beforeVariants` (a `VariantBuilder` to enable or disable a variant, its unit or android tests, or adjust `minSdk`), and `onVariants` (a `Variant` with lazy properties such as `buildConfigFields`, `resValues`, `manifestPlaceholders`, `outputs` and access to `artifacts` and `sources`).

The key difference from the old API is laziness. Values are Gradle `Property` and `Provider` objects; you connect task outputs to them rather than reading values during configuration. That is what lets AGP and Gradle support configuration cache and avoid configuring work that will not run.

### Q8. AGP 9 removed `applicationVariants`. How do you migrate common uses of it?

With AGP 9's new DSL on by default, `applicationVariants`, `libraryVariants`, `testVariants`, `unitTestVariants` and `variantFilter` are gone. The mapping:

| Old | New |
| --- | --- |
| `variantFilter { ignore = true }` | `beforeVariants { it.enable = false }` |
| `applicationVariants.all { buildConfigField(...) }` | `onVariants { it.buildConfigFields?.put(...) }` |
| Hooking `variant.mergeAssetsProvider` with `dependsOn` | `variant.sources.assets?.addGeneratedSourceDirectory(task, ...)` |
| Renaming `outputFileName` | `variant.outputs.forEach { it.outputFileName.set(...) }` since AGP 9.2; a copy task reading `variant.artifacts.get(SingleArtifact.APK)` before that |
| Reading the mapping file by path | `variant.artifacts.get(SingleArtifact.OBFUSCATION_MAPPING_FILE)` |
| `android.sdkDirectory` | `androidComponents.sdkComponents` |

There is a temporary escape hatch, `android.newDsl=false`, but it is planned for removal in AGP 10, so it buys time for third-party plugins to update, not a strategy. In a migration, the long pole is usually old third-party Gradle plugins that used internal APIs, not your own scripts.

> [!SENIOR]
> A lead treats an AGP major upgrade as a small project: inventory every plugin and custom script that touches variants, check each plugin's AGP 9 support, migrate own code to `androidComponents` behind the opt-out flag first, remove the flag, then compare outputs (APK contents, mapping, manifest) between old and new builds before shipping.

### Q9. What is a convention plugin and why use one?

A convention plugin is a Gradle plugin, written by the team, that applies and configures other plugins for one kind of module: `myapp.android.library`, `myapp.android.feature`, `myapp.android.compose`, `myapp.hilt`. Module scripts then shrink to plugin ids, a namespace and dependencies.

The benefits are consistency (one place for compileSdk, Java and Kotlin targets, lint, test runner), fast global changes (bump `compileSdk` once), enforced architecture (the feature convention adds the allowed core dependencies), and reviewability (a module that needs an exception must say so explicitly). The trade-off is indirection: a new engineer has to learn where settings come from, so conventions should be small, named clearly and documented with a short README in `build-logic`.

### Q10. `buildSrc`, included `build-logic`, or precompiled script plugins?

`buildSrc` is built automatically and put on the classpath of every build script, so any change in it invalidates the classpath of the whole build: configuration is redone and many tasks lose up-to-date status. An included build (`pluginManagement { includeBuild("build-logic") }`) is only on the classpath of projects that apply its plugins, can be split into multiple projects and behaves like any other plugin dependency. That is why it is the standard for large Android projects.

Within `build-logic`, binary plugins (classes implementing `Plugin<Project>`) and precompiled script plugins (`*.gradle.kts` files compiled into plugins) both work. I prefer binary plugins for Android conventions: plain Kotlin, refactorable, testable with Gradle TestKit, and no accessor generation step. Precompiled scripts are friendlier for small teams because they look like build scripts.

### Q11. How do you access the version catalog from a convention plugin?

Binary plugins do not get the generated `libs` accessor. You look the catalog up by type and name:

```kotlin
val libs = extensions.getByType<VersionCatalogsExtension>().named("libs")
dependencies { add("implementation", libs.findLibrary("androidx-core-ktx").get()) }
```

For `build-logic`'s own dependencies (AGP, KGP as `compileOnly`), its `settings.gradle.kts` imports the same TOML file with `versionCatalogs { create("libs") { from(files("../gradle/libs.versions.toml")) } }`. That keeps a single source of truth for versions. The cost is that `findLibrary("name")` is stringly typed, so a typo fails at configuration time rather than compile time; a test that applies every convention plugin to a sample project catches it in CI.

### Q12. How would you structure a white-label app for several brands?

Brand is a flavor dimension in the app module only, placed first so it overrides environment. Each brand flavor sets `applicationId`, app name (`resValue`), icon and theme resources, and possibly a signing config. Brand-specific **behaviour** is one DI module per brand binding interfaces (`BrandConfig`, `PaymentProvider`), never `if (BuildConfig.FLAVOR == "acme")` scattered through features.

Features and libraries know nothing about brands: they read colours from the theme and configuration from injected interfaces. CI builds only the variants that ship (brand times prod release, plus one debug per brand), and screenshot tests run per brand for key screens to catch theming regressions.

If brand count grows into the dozens or brands are configured by non-engineers, I move from compile-time flavors to runtime configuration (a brand bundle downloaded or packaged as an asset) because the variant matrix and the build time stop scaling.

> [!SENIOR]
> The senior part is the cost model: every flavor value is a full set of tasks and a full test matrix. You choose build-time flavors only for what must differ in the binary (application id, signing, bundled assets, excluded code) and push everything else to runtime configuration.

### Q13. How do you keep secrets out of build scripts and the APK?

Out of the repository: read them from environment variables in CI and from `local.properties` or Gradle properties locally, through `providers.environmentVariable("MAPS_KEY")` or `providers.gradleProperty(...)`, which are configuration-cache safe. Signing passwords come from the CI secret store, never a checked-in file.

Out of the APK is harder: anything compiled in can be extracted. So the real answer is to not ship secrets that matter. Keys that grant access to paid or sensitive APIs live on the server, and the app talks to your backend. Client-side keys (maps, analytics) should be restricted on the provider's side to the package name and signing certificate fingerprint. Obfuscation does not hide string constants and should not be described as protection.

### Q14. How do you reduce the cost of a large variant matrix?

First remove variants: `beforeVariants { enable = false }` for combinations nobody ships, and disable instrumented tests on the flavors that don't need them (they are created only for `testBuildType`, `debug` by default). Second, keep flavors out of libraries, so the matrix exists only in the app module. Third, in CI, build and test the specific variants you need (`testProdDebugUnitTest`, `bundleProdRelease`) instead of `build` or `check`, which run every variant. Fourth, unit test library modules on one variant only (AGP 9 also defaults `android.onlyEnableUnitTestForTheTestedBuildType` to true, so unit tests run only for the tested build type, usually debug).

And question each dimension: an `environment` dimension can often be replaced by a debug-only server switcher screen that reads a base URL at runtime, which removes half the variants.

### Q15. What makes a convention plugin compatible with the configuration cache and isolated projects?

It must configure only the project it is applied to: no `rootProject.subprojects { }`, no reading another project's extension. It must use lazy APIs: `tasks.register`, `configureEach`, `Provider` and `Property` for values, `providers.exec` or `providers.environmentVariable` for external inputs. And tasks must declare their inputs and outputs and not capture the `Project` object at execution time.

Practically, a lead adds `org.gradle.configuration-cache=true` to `gradle.properties` and runs CI with `--configuration-cache` so any violation fails the build, and tries Gradle's isolated projects mode to see which plugins still cross project boundaries. Configuration cache matters because on a large project configuration can take many seconds before any task runs, and the cache skips it entirely when inputs are unchanged.

> [!SENIOR]
> The lead-level framing: build logic is production code. It gets code review, tests (TestKit for conventions), ownership (a platform or build team), and metrics (configuration time and cache hit rate tracked in build scans), because every engineer pays for its regressions many times a day.

### Q16. How would you test a convention plugin?

Two layers. Unit-like functional tests with **Gradle TestKit**: create a temporary project that applies the convention, run `GradleRunner` with a task (`help` or `assembleDebug`) and assert it succeeds and that expected settings are present, for example by having a small verification task print `compileSdk`. And an integration check in the real build: CI runs with `--configuration-cache` and `--warning-mode=fail` so deprecated API use and cache violations fail fast.

```kotlin
// build-logic/convention/src/test/kotlin/AndroidLibraryConventionTest.kt
import org.gradle.testkit.runner.GradleRunner
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.test.assertTrue

class AndroidLibraryConventionTest {
    @get:Rule val dir = TemporaryFolder()

    @Test
    fun `library convention configures and builds`() {
        // The convention looks up the "libs" catalog, so the sample imports the real file
        val catalog = File("../../gradle/libs.versions.toml").canonicalFile.invariantSeparatorsPath
        dir.newFile("settings.gradle.kts").writeText(
            """
            rootProject.name = "sample"
            dependencyResolutionManagement {
                versionCatalogs { create("libs") { from(files("$catalog")) } }
                repositories { google(); mavenCentral() }
            }
            """.trimIndent(),
        )
        dir.newFile("build.gradle.kts").writeText(
            """
            plugins { id("myapp.android.library") }
            android { namespace = "com.example.sample" }
            """.trimIndent(),
        )
        val result = GradleRunner.create()
            .withProjectDir(dir.root)
            // Injects build-logic's runtime classpath. AGP and KGP are compileOnly there, so add
            // them to the pluginUnderTestMetadata task's pluginClasspath, or applying them fails.
            .withPluginClasspath()
            .withArguments("help", "--configuration-cache")
            .build()
        assertTrue("BUILD SUCCESSFUL" in result.output)
    }
}
```

The trade-off is speed: TestKit tests that run AGP are slow, so keep them few and focused on configuration, not full builds.

## Problem solving

### Problem 1: Design the variant setup for a two-brand app with three environments

A product has two brands that ship as separate Play listings, and three backends: `dev`, `staging`, `prod`. QA needs staging builds that are release-like (minified) to test R8 issues. Developers need debug builds against dev and staging. Only `prod` release builds ship. Design the dimensions, build types and variant filtering, and say how many variants exist before and after filtering.

#### Solution

Dimensions: `brand` (`acme`, `globex`) first, then `environment` (`dev`, `staging`, `prod`). Build types: `debug`, `release`, plus `qa` initialised from `release`, signed with an internal key, with `applicationIdSuffix = ".qa"` so it installs next to production.

```kotlin
android {
    flavorDimensions += listOf("brand", "environment")
    productFlavors {
        create("acme") { dimension = "brand"; applicationId = "com.acme.shop" }
        create("globex") { dimension = "brand"; applicationId = "com.globex.shop" }
        create("dev") { dimension = "environment"; applicationIdSuffix = ".dev" }
        create("staging") { dimension = "environment"; applicationIdSuffix = ".staging" }
        create("prod") { dimension = "environment" }
    }
    buildTypes {
        create("qa") {
            initWith(getByName("release"))
            applicationIdSuffix = ".qa"
            matchingFallbacks += listOf("release")
        }
    }
}

androidComponents {
    beforeVariants { v ->
        val env = v.productFlavors.first { it.first == "environment" }.second
        v.enable = when (v.buildType) {
            "debug" -> env != "prod"        // developers: dev and staging only
            "qa" -> env == "staging"        // QA: minified staging
            "release" -> env == "prod"      // shipping builds
            else -> false
        }
    }
}
```

Before filtering: 2 brands times 3 environments times 3 build types is 18 variants. After: debug for dev and staging (4), qa for staging (2), release for prod (2), so 8. Libraries have no flavors and only resolve `debug` or `release` (through the `qa` fallback), so their variant count is unchanged.

Trade-offs: the `dev` environment could instead be a runtime server switcher in debug builds, cutting environment to two values. Brand behaviour goes into one DI module per brand, and base URLs come from the environment flavor's `buildConfigField` in the app module only.

### Problem 2: Migrate a legacy variant script to AGP 9

This script worked on AGP 8 and fails on AGP 9:

```groovy
android {
    variantFilter { variant ->
        if (variant.buildType.name == "release" && variant.flavors*.name.contains("staging")) {
            variant.setIgnore(true)
        }
    }
    applicationVariants.all { variant ->
        variant.buildConfigField "String", "BUILD_TIME", "\"${new Date().format('yyyy-MM-dd HH:mm')}\""
        variant.outputs.all { output ->
            outputFileName = "shop-${variant.name}-${variant.versionName}.apk"
        }
    }
}
```

Rewrite it for AGP 9 in Kotlin DSL and explain what changes besides syntax.

#### Solution

```kotlin
import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.BuiltArtifactsLoader
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.*
import java.io.File

androidComponents {
    // variantFilter -> beforeVariants
    beforeVariants(selector().withBuildType("release").withFlavor("environment" to "staging")) {
        it.enable = false
    }

    onVariants { variant ->
        // BUILD_TIME: a fixed value in debug keeps incremental builds working; CI passes the real one
        val time = if (variant.buildType == "release") {
            providers.gradleProperty("buildTime").orElse("unknown")
        } else {
            providers.provider { "dev" }
        }
        variant.buildConfigFields?.put(
            "BUILD_TIME",
            time.map { com.android.build.api.variant.BuildConfigField("String", "\"$it\"", null) },
        )

        // outputFileName -> a copy task that reads the APK artifact (works on every AGP 9.x)
        val cap = variant.name.replaceFirstChar { it.uppercase() }
        tasks.register<CopyNamedApk>("copy${cap}Apk") {
            apkDir.set(variant.artifacts.get(SingleArtifact.APK))
            loader.set(variant.artifacts.getBuiltArtifactsLoader())
            baseName.set("shop-${variant.name}")
            outputDir.set(layout.buildDirectory.dir("named-apks/${variant.name}"))
        }
    }
}

abstract class CopyNamedApk : DefaultTask() {
    @get:InputFiles abstract val apkDir: DirectoryProperty
    @get:Internal abstract val loader: Property<BuiltArtifactsLoader>
    @get:Input abstract val baseName: Property<String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val built = loader.get().load(apkDir.get()) ?: error("No APK metadata")
        built.elements.forEach { element ->
            val split = element.filters.joinToString("") { "-${it.identifier}" }   // ABI split, if any
            val target = outputDir.get().file("${baseName.get()}-${element.versionName}$split.apk").asFile
            File(element.outputFile).copyTo(target, overwrite = true)
        }
    }
}
```

What changes besides syntax:

- **Laziness**: values are providers; nothing is computed while configuring. The old `new Date()` ran during configuration on every build.
- **Build time cost**: a timestamp in `BuildConfig` changed every build and forced recompilation; it is now constant in debug.
- **Output names**: AGP 9.0 and 9.1 have no public way to rename the APK, so a separate task reads it through `BuiltArtifactsLoader` (which also handles multiple outputs) and copies it, and CI publishes from `named-apks`. If you are on AGP 9.2 or newer, `variant.outputs.forEach { it.outputFileName.set("...") }` replaces the whole task.
- `variantFilter` becomes `beforeVariants` with a selector; as before, AGP creates no tasks for a disabled variant.

### Problem 3: Tame 60 copy-pasted module scripts

A project has 60 modules. Each script repeats compileSdk, minSdk, Java and Kotlin targets, lint options, Compose setup and a dozen common dependencies, with drift: three different minSdk values, two Compose compiler setups, and some modules still applying the `org.jetbrains.kotlin.android` plugin. Plan the move to convention plugins without stopping feature work.

#### Solution

1. **Inventory**: script a diff of all module scripts to find the real variations (minSdk, which modules use Compose, Hilt, Room, KSP). Decide the target values with the owners.
2. **Create `build-logic`** as an included build with small conventions: `android.application`, `android.library`, `android.compose`, `hilt`, `room`, `jvm.library`, `android.lint`, and a composite `android.feature`. Wire the version catalog into `build-logic` and register plugin ids in the catalog without versions.
3. **Migrate in batches** of 5 to 10 modules per pull request, starting with leaf `core` modules. Each PR replaces the boilerplate with plugin ids and is verified by comparing the merged manifest and a release APK's DEX and resources before and after (APK Analyzer's compare, or `apkanalyzer apk compare`), so a silent change such as a different minSdk is caught.
4. **Drop the separate Kotlin Android plugin** as part of the AGP 9 move, since built-in Kotlin replaces it, and keep KSP and the Compose compiler plugin applied by the conventions.
5. **Lock it in**: a CI check that fails if a module script contains `compileSdk`, `minSdk` or `kotlinOptions`, so new modules cannot reintroduce drift. Add TestKit tests for each convention and run CI with the configuration cache on.

Trade-offs: the migration touches every module, so merge conflicts are the main risk; batching by ownership area and doing it mechanically (no behaviour changes in the same PR) keeps reviews fast. The pay-off is that the next `compileSdk` bump or Kotlin upgrade becomes a one-line change.

## Recap

- Variant = build type (how) plus one flavor per dimension (what). Every dimension multiplies tasks and CI time; disable unused variants with `beforeVariants`.
- Dimension order sets the variant name and priority; the first dimension wins conflicts.
- Resources, assets and manifests overlay by priority (variant, build type, flavors, main, libraries); Kotlin and Java do not, duplicates fail.
- Keep flavors out of libraries; use `matchingFallbacks` for extra build types and `missingDimensionStrategy` only when unavoidable.
- `BuildConfig` is off by default since AGP 8.0 and `resValues` since AGP 9.0; enable them per module, mostly in the app, and pass configuration to libraries through DI.
- `androidComponents` is the only variant API in AGP 9: `finalizeDsl`, `beforeVariants`, `onVariants`, lazy properties, and the Artifacts API instead of internal task names.
- Nothing in `BuildConfig` or the manifest is secret; restrict client keys and keep real secrets on the server.
- Convention plugins in an included `build-logic` build keep module scripts declarative; prefer them to `buildSrc` and to root `subprojects {}` blocks.
- Build logic is production code: lazy APIs, no cross-project configuration, TestKit tests, configuration cache enforced in CI.
