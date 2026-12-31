---
title: R8, Shrinking & App Size
summary: What R8 does to your code (tree shaking, optimisation, obfuscation), full mode and AGP 9's stricter keep rules, writing and debugging keep rules, reflection and serialization traps, resource shrinking, mapping files and retrace, and how to measure and reduce app size.
level: advanced
tags: [android, r8, proguard, keep-rules, shrinking, obfuscation, app-size, app-bundle, retrace]
checked: 2026-12-23
---

## Overview

**R8** is the compiler that turns your app's Java bytecode (from Kotlin, Java and every library) into optimised DEX for release builds. In one pass it **shrinks** (removes unreachable classes, methods and fields), **optimises** (inlines, merges classes, unboxes enums, removes dead branches), **obfuscates** (renames to short names) and **dexes** (including desugaring). With resource shrinking on, it also removes unused resources.

Every release build of a serious app goes through R8, so interviewers expect you to explain:

- How R8 decides what to keep (entry points and keep rules), and why reflection breaks that.
- Full mode versus compatibility mode, and what AGP 9 tightened.
- How to write narrow keep rules and debug a release-only crash.
- Mapping files and retracing a stack trace from production.
- Where app size comes from and how App Bundles, R8 and resource work reduce it, with measurements.

DEX format and ART compilation belong to "ART, DEX & Compilation" in the Runtime section; Baseline Profiles and startup to the Performance section; signing and Play delivery to the Release section.

## How it works under the hood

### Where R8 sits in the build

```mermaid
flowchart LR
  K["kotlinc and javac: app class files"] --> R8["R8: shrink, optimise, obfuscate, desugar, dex"]
  L["Library jars and AARs"] --> R8
  KR["Keep rules: default file, aapt2 generated, consumer rules, yours"] --> R8
  RES["Compiled resources"] --> R8
  R8 --> DEX["classes.dex files"]
  R8 --> MAP["mapping.txt"]
  R8 --> SR["Shrunk resources"]
  DEX --> PKG["APK or App Bundle"]
  SR --> PKG
```

In debug builds, D8 dexes each module and library separately with no whole-program analysis, which is fast and keeps names. In release builds with minification on, R8 sees the **whole program** at once: your code and every library. That is why it can remove an unused method from a library you depend on, and why it needs to be told about anything it cannot see being used.

### Entry points and the sources of keep rules

R8 starts from **entry points** and traces everything reachable from them. Everything else is removed. Entry points are whatever the keep rules say must stay. Rules come from four places and are merged:

| Source | What it keeps | Notes |
| --- | --- | --- |
| Default file `proguard-android-optimize.txt` | Platform conventions: enum `values`/`valueOf`, `Parcelable` creators, native method names, View setters used by animations, `@Keep` annotated code | AGP 9 supports only this optimised file; the old `proguard-android.txt` is no longer accepted |
| aapt2 generated rules | Classes referenced from the manifest (Activities, Services, Receivers, Providers, Application) and from layouts (custom Views, `onClick` methods) | Why you never write rules for Activities |
| Consumer rules from AARs | What each library needs for its own reflection | Shipped in the AAR via `consumerProguardFiles` |
| Your files | Your reflection, JNI, serialization | `proguard-rules.pro` or, from AGP 9.3, `.keep` files in `src/<variant>/keepRules/` |

Use `-printconfiguration` to see the final merged set. In large apps it is often thousands of lines, most of it from libraries.

### Tree shaking

Starting from entry points, R8 marks reachable classes, methods and fields by following calls, field accesses, type references and overrides. Unmarked code is removed. Because it works on the whole program, it can drop most of a large library if you use a small part of it.

What tree shaking cannot see: `Class.forName("...")` with a computed string, `getDeclaredField`, `Method.invoke`, JNI calls from native code into Java, class names stored in a database or a `Bundle`, and frameworks that create classes reflectively (reflection-based JSON parsers, some DI and serialization tools). Those need keep rules.

R8 does recognise some reflection patterns with constant arguments (for example `Class.forName("com.example.Foo")` with a literal, or `Foo::class.java.getDeclaredMethod("bar")` with literals) and keeps the target, but you should not rely on that for anything computed.

### Optimisations

| Optimisation | What it does | Why it matters |
| --- | --- | --- |
| Inlining | Copies small or single-caller methods into callers | Fewer method calls and methods, enables more optimisation |
| Class merging | Merges classes with no observable difference (horizontal) or a class into its only subclass (vertical) | Fewer classes, smaller DEX, faster class loading |
| Enum unboxing | Replaces simple enums with `int`s | Removes enum objects and allocations |
| Constant propagation and branch pruning | Evaluates constants, removes impossible branches | `if (BuildConfig.DEBUG)` blocks disappear |
| Devirtualisation | Turns interface or virtual calls with one implementation into direct calls | Enables inlining |
| Outlining | Extracts repeated instruction sequences into shared methods | Smaller code |
| Kotlin null check processing | Removes or shortens Kotlin's generated `Intrinsics.check...` messages | AGP 9 adds `-processkotlinnullchecks` with default `remove_message` |
| Side-effect assumptions | `-assumenosideeffects` lets R8 delete calls whose results are unused | Stripping `Log.d` calls in release |
| Access modification and repackaging | Widens visibility and moves classes into one package | Enables merging and shorter names; on by default with the optimised file |

These are why "it works in debug" proves nothing about release: classes may be merged, methods inlined, and the stack trace will not match your source structure exactly even after retracing.

### Obfuscation

R8 renames classes, methods and fields that are not kept to short names (`a`, `b`, `a.b.c`). The benefit is mainly **size** (shorter names in DEX string tables) and some resistance to casual reading. It is not security: string constants, resources, control flow and API calls remain visible, and tools reverse it partially. Secrets in the APK are readable whether or not it is obfuscated.

Renaming is why anything that depends on a name at runtime breaks: a Gson model field read by name, a method looked up by reflection, a class name stored in a database. An enum's `name()` is not one of them: it returns a string constant passed to the enum's constructor, which R8 does not rename. `-keepnames` (short for `-keep,allowshrinking`) keeps names without forcing code to stay.

### Full mode, compatibility mode and AGP 9's stricter rules

R8 originally had a **compatibility mode** that behaved like ProGuard: generous implicit keeps. **Full mode** applies the keep rules more literally and optimises more aggressively. Full mode was opt-in through AGP 7.x and became the **default in AGP 8.0** (opt out with `android.enableR8.fullMode=false`, which you should not need).

| Behaviour | Compatibility mode | Full mode |
| --- | --- | --- |
| `-keep class A` keeps the default constructor | Yes | Under AGP 9's default `android.r8.strictFullModeForKeepRules=true`: no, write `-keep class A { <init>(); }` |
| Class attributes (`Signature`, `InnerClasses`, `EnclosingMethod`, annotations) | Mostly kept | Kept only for classes whose rules keep them, and only with `-keepattributes` |
| Classes that are never instantiated | Kept if referenced | Treated as never having instances, so fields of that type can be read as `null` and reflective instantiation fails; a class created only by reflection needs its own `-keep`, not just `-keepclassmembers` |
| Class merging and inlining | More conservative | More aggressive |

The second row causes the classic full mode crash: reflection that reads generic types (`TypeToken<List<User>>`, Retrofit return types) needs the `Signature` attribute on the right classes. Well-maintained libraries (Retrofit, Gson since 2.11, OkHttp, kotlinx.serialization) ship consumer rules for this. Old versions of libraries are the usual culprits.

AGP 9 changed several R8 defaults at once: strict full mode keep rules, optimised resource shrinking on, only the optimised default file allowed, and library consumer rules can no longer contain global options such as `-dontoptimize` (publishing fails). Upgrading AGP is therefore also an R8 behaviour change that needs a release-build regression test.

### Keep rule syntax that matters

| Rule | Keeps the class | Keeps members | Use for |
| --- | --- | --- | --- |
| `-keep class X { ... }` | Yes, and its name | Listed members | Entry points: classes created by name, JNI, plugin implementations |
| `-keepclassmembers class X { ... }` | Only if otherwise used | Listed members, if the class is kept | Fields read by reflection on classes your own code also creates |
| `-keepclasseswithmembers class * { ... }` | Only if it has all listed members | Listed members | "Any class with a native method", "any class with this constructor signature" |
| `-keepnames` / `-keepclassmembernames` | Name only, if used | Names only | Names read at runtime (`Class.getName()`, persisted class names) |

Modifiers make a rule narrower:

- `allowshrinking`: R8 may still remove the item if unused; if it stays, it keeps its name.
- `allowobfuscation`: the item stays but may be renamed (useful when reflection uses the `Class` object, not the name).
- `allowoptimization`: the item stays but may be optimised.
- `includedescriptorclasses`: also keep classes in the member's signature.

**Conditional rules** with `-if` express "keep this only when that is kept", which is how libraries write precise rules: `-if class **.User` then `-keep class <1>.UserJsonAdapter` (`<1>` is what the first wildcard matched). Annotation-driven rules (`-keepclassmembers class * { @com.example.Json <fields>; }`) scale better than listing classes.

A rule that matches a whole package (`-keep class com.example.** { *; }`) switches R8 off for that package: no shrinking, no optimisation, no renaming. It is the most common reason an app's R8 savings are disappointing.

### Reflection and serialization: the usual suspects

| Technology | Why R8 breaks it | Fix |
| --- | --- | --- |
| Gson (reflection) | Reads fields by name; needs constructors; generic types need `Signature` | `@SerializedName` on every field (Gson 2.11+ ships rules for those), keep constructors, or move to codegen |
| Moshi | Reflection adapter needs Kotlin metadata and names | Use Moshi codegen (`@JsonClass(generateAdapter = true)`), whose rules keep generated adapters |
| kotlinx.serialization | Compiler plugin generates serializers, no reflection | Ships rules; keep only for `serializer()` lookups by type in unusual cases |
| Retrofit | Reads interface annotations and generic return types reflectively | Retrofit's bundled rules; keep your API interfaces' models as needed for the converter |
| Enums by name | `valueOf` calls `values()` reflectively; the constant's field name is renamed, but the `name()` string is not | Default file keeps `values` and `valueOf`; persist a stable explicit code anyway, because a source rename changes `name()` |
| Classes created by name | `Class.forName`, `ServiceLoader`, dynamic feature entry points, WorkManager workers stored by class name | `-keep` with `<init>()`; WorkManager ships its own rule for workers |
| JNI | Native code calls Java by name | `-keepclasseswithmembernames` for native methods (default), explicit keeps for Java methods called from C |
| `kotlin-reflect` | Needs `kotlin.Metadata` | Keep metadata for affected classes; avoid kotlin-reflect in apps |

The strategic answer is to choose libraries that **generate code** instead of reflecting at runtime. They need few or no keep rules, are faster, and are safe under R8 by construction.

### Consumer keep rules

A library that uses reflection must ship rules so that every app consuming it works under R8. In an Android library module, `consumerProguardFiles("consumer-rules.pro")` packages the file into the AAR, and AGP merges it into the app's R8 configuration. Plain JARs can carry rules in `META-INF/proguard/` (or the R8-specific `META-INF/com.android.tools/` directories with version targeting).

Rules for library authors: ship the narrowest rules that make the library work, never global options (`-dontobfuscate`, `-dontoptimize`, `-dontshrink`, `-keepattributes *`), which apply to the entire app (AGP 9 rejects options such as `-dontobfuscate` and `-dontoptimize` when publishing and ignores them from dependencies). App developers whose R8 gains are poor should look at library rules first; the R8 Configuration Analyzer (below) shows which library blocks the most, and the `optimization` DSL (`keepRules { ignoreFrom(...) }`) lets an app ignore a specific library's rules while it waits for a fix.

### Resource shrinking

With `isShrinkResources = true` (requires minification), unused resources are removed. Since AGP 9 (opt-in from 8.12), R8 performs **optimised resource shrinking**: it traces code and resources together, so a resource referenced only from code that R8 removed is also removed, and a layout referenced only by a removed class goes too. AGP 9 enables it by default for apps that shrink resources, and from AGP 9.3 the new `optimization {}` DSL turns code and resource optimisation on together.

What breaks it: resources looked up by computed name with `Resources.getIdentifier("icon_" + name, "drawable", packageName)`. By default the shrinker is in **safe mode** and keeps resources whose names match string constants found in the code. You can make it stricter or keep specific resources with a `res/raw/keep.xml`:

- `tools:keep="@drawable/icon_*"`: always keep.
- `tools:discard="@layout/unused_debug"`: always remove.
- `tools:shrinkMode="strict"`: no guessing from strings; only explicit references and `tools:keep` count.

Resource shrinking does not remove unused **alternative** configurations of a used resource (for example a `values-fr` translation from a library you do not localise). For those, limit locales with `androidResources.localeFilters` (older AGP: `resourceConfigurations`), which removes unwanted language resources from libraries too.

### Mapping files and retrace

A minified release produces files under `build/outputs/mapping/<variant>/`:

| File | Contents | Use |
| --- | --- | --- |
| `mapping.txt` | Original to obfuscated names, line number mappings, inlining information | Retracing crashes; keep one per released version forever |
| `seeds.txt` | What keep rules matched | Checking a rule hits what you meant |
| `usage.txt` | What was removed | Explaining a missing class |
| `configuration.txt` | Merged keep rules | Finding broad or library rules |

**Retracing** maps an obfuscated stack trace back to source names and lines with the `retrace` tool (Android SDK command-line tools) and the exact mapping file of that build. Because R8 inlines methods, one obfuscated frame can expand to several source frames; retrace handles that using the inlining data in the mapping.

Since AGP 8.12 the default source file attribute is `r8-map-id-<MAP_ID>`, the hash of the mapping file, so each stack trace carries which mapping it needs, and tools can pick the right mapping automatically. A custom `-renamesourcefileattribute` replaces it, so remove that old line.

Production setup: when you upload an App Bundle, the mapping file is included in the bundle's metadata and Play Console uses it to deobfuscate crashes and ANRs in Android vitals. Crashlytics' Gradle plugin uploads mapping files during the release build. Either way, archive mapping files with the release artefacts in CI, because a lost mapping means unreadable crashes for that version forever.

### Where app size comes from

| Part | Usually driven by | Main levers |
| --- | --- | --- |
| DEX code | Your code, libraries, Kotlin and Compose runtime | R8 with narrow keep rules, dependency audit, avoiding duplicate libraries |
| Resources | Images, layouts, strings in all languages | Resource shrinking, WebP or vectors, `localeFilters`, density splits |
| Native libraries | ML, media, crypto, game engines, per ABI | ABI splits in App Bundles, uncompressed page-aligned packaging, removing unused ABIs |
| Assets | Models, fonts, bundled data | Play Asset Delivery, downloadable fonts, downloading at runtime |
| `resources.arsc` and metadata | Number of resources and configurations | Fewer configurations, resource shrinking |

Two sizes matter and they differ: **download size** (compressed, what users pay in data and what affects install conversion) and **install size** (on device, what users see in storage). With an App Bundle, Play generates per-device APKs containing only that device's ABI, screen density and languages, so the download is smaller than any universal APK. AGP 9 removed density split APKs from the APK pipeline altogether; per-density delivery comes from App Bundles.

**Native libraries** deserve attention. By default for apps with `minSdk` 23 or higher, native libraries are stored uncompressed and page-aligned in the APK (`useLegacyPackaging = false`), so they can be loaded directly from the APK without extraction: a larger download per APK but smaller install size and faster loading, and App Bundles compress them for the download anyway. Google Play also requires support for **16 KB memory page sizes** for apps targeting Android 15 or higher, which means native libraries must be built with 16 KB ELF alignment and packaged with matching zip alignment (current AGP and NDK versions do this by default; old prebuilt `.so` files from third parties are the usual problem).

### Measuring size

| Tool | Shows | Use |
| --- | --- | --- |
| APK Analyzer (Android Studio, Build menu) | Raw and download size per file, DEX packages with method counts, resources, compare two APKs | Investigating what grew |
| `apkanalyzer` CLI | Same data scriptable: `apk download-size`, `apk compare`, `dex packages` | CI size checks on APKs |
| `bundletool get-size total` | Min and max download sizes across device configurations from an `.apks` set | Realistic per-device download size from an App Bundle |
| Play Console app size reports | Download and install sizes from Play's real generated APKs | Ground truth after upload |
| R8 Configuration Analyzer | Shrinking, optimisation and obfuscation scores; impact of each keep rule; subsumed, unused and duplicate rules; which libraries block most | Finding keep rules that cost you size and speed (AGP 9.3+) |

The R8 Configuration Analyzer runs as `./gradlew :app:analyzeReleaseR8Config` (an HTML report under `app/build/reports/r8/`) and is also produced by full R8 release builds from AGP 9.3. It reports the percentage of classes, fields and methods R8 is allowed to shrink, optimise and obfuscate, so a single broad package keep shows up as a number.

## Code examples

### Enabling R8 and resource shrinking

```kotlin
// app/build.gradle.kts, AGP 9.3 and higher: the optimization DSL
android {
    buildTypes {
        release {
            optimization {
                enable = true   // code optimisation and resource shrinking, default Android rules included
            }
        }
    }
}
// Keep rules then live in src/main/keepRules/*.keep (or a variant source set)
```

```kotlin
// app/build.gradle.kts, the legacy DSL (still supported, and required below AGP 9.3)
android {
    buildTypes {
        release {
            isMinifyEnabled = true      // R8: shrink, optimise, obfuscate
            isShrinkResources = true    // optimised resource shrinking on AGP 9
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}
```

```text
# gradle.properties: lines that should NOT be there in 2026
# android.enableR8.fullMode=false                   (opts out of full mode)
# android.r8.strictFullModeForKeepRules=false       (temporary AGP 9 escape hatch only)
```

Do not enable minification in library modules: the app's R8 run sees the whole program and does a better job. Libraries ship consumer rules instead.

### Keep rules for common reflection cases

```text
# proguard-rules.pro (or src/main/keepRules/app.keep on AGP 9.3+)

# Stack traces: no rule needed. Line numbers are kept by default since AGP 8.6, and
# -renamesourcefileattribute would overwrite the default r8-map-id.

# Gson models parsed by reflection: keep field names and the no-arg constructor.
# -keep, not -keepclassmembers: only Gson creates these classes, and full mode would
# otherwise treat them as never instantiated. Narrow: one package, fields plus <init>.
-keep class com.example.core.network.dto.** {
    <fields>;
    <init>();
}
# Generic signatures used by TypeToken and Retrofit return types
-keepattributes Signature, InnerClasses, EnclosingMethod, *Annotation*

# A class created by name (plugin, ServiceLoader or dynamic feature entry point).
# AGP 9 strict full mode: the constructor must be listed explicitly.
-keep class com.example.feature.scanner.ScannerEntryPoint {
    <init>();
}

# Class whose name is stored in the database: keep the name, allow removal if unused
-keepnames class com.example.core.model.DraftOrder

# Java methods called from native code by name
-keepclassmembers class com.example.media.NativeBridge {
    void onFrameDecoded(long, int);
}
```

### Annotation-driven and conditional rules

A team-wide annotation keeps rules in one place, and code declares its own reflective use.

```kotlin
// core/common/src/main/kotlin/com/example/core/common/ReflectiveAccess.kt
package com.example.core.common

/** Members read or created by reflection. One keep rule covers every use. */
@Retention(AnnotationRetention.BINARY)
@Target(AnnotationTarget.CLASS, AnnotationTarget.FIELD, AnnotationTarget.FUNCTION, AnnotationTarget.CONSTRUCTOR)
annotation class ReflectiveAccess
```

```text
# core/common/consumer-rules.pro: shipped to the app with the module
-keep @com.example.core.common.ReflectiveAccess class * { <init>(); }
-keepclassmembers class * {
    @com.example.core.common.ReflectiveAccess *;
}

# Conditional: keep a generated adapter only if its model class survives
-if class com.example.**.dto.*
-keep class com.example.<1>.dto.<2>JsonAdapter { <init>(...); }
```

`androidx.annotation.Keep` does the same job with a rule in the default configuration, but it keeps more (the whole class and the annotated member, without `allowobfuscation`). A team annotation with narrower rules gives R8 more freedom. R8 also offers a keep-annotations library, documented in the R8 repository, for declaring reflective uses next to the code; check its stability before adopting it widely.

### Consumer rules in a library module

```kotlin
// core/analytics/build.gradle.kts
android {
    namespace = "com.example.core.analytics"
    defaultConfig {
        // Packaged into the AAR and merged into every consuming app's R8 run
        consumerProguardFiles("consumer-rules.pro")
    }
    // No isMinifyEnabled here: the app minifies the whole program
}
```

```text
# core/analytics/consumer-rules.pro
# The library instantiates event serializers by class name from a registry file.
-keep class * implements com.example.core.analytics.EventSerializer {
    <init>();
}
# Never in consumer rules: -dontobfuscate, -dontoptimize, -dontshrink, -keepattributes *
```

### Stripping logging calls

```text
# Remove verbose and debug log calls in release when their result is unused
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}
```

```kotlin
// The caveat: R8 removes the call, but argument evaluation with side effects may remain.
fun onResponse(body: Body) {
    Log.d(TAG, "Body: ${body.toDebugString()}")   // the string building can survive

    // Better: guard with a compile-time constant, so the whole block is removed
    if (BuildConfig.DEBUG) {
        Log.d(TAG, "Body: ${body.toDebugString()}")
    }
}
```

`-assumenosideeffects` is a promise to R8. If you put it on a method that does have side effects, R8 will silently delete behaviour. Use it only on logging and similar pure calls.

### Keeping resources looked up by name

```xml
<!-- app/src/main/res/raw/keep.xml (the file itself is removed from the final APK) -->
<resources xmlns:tools="http://schemas.android.com/tools"
    tools:shrinkMode="strict"
    tools:keep="@drawable/flag_*,@raw/onboarding_*"
    tools:discard="@layout/debug_overlay" />
```

```kotlin
// Why the keep is needed: the name is computed at runtime
@DrawableRes
fun flagFor(context: Context, countryCode: String): Int =
    context.resources.getIdentifier(
        "flag_${countryCode.lowercase()}", "drawable", context.packageName,
    )
```

A better fix is to remove the dynamic lookup: a `Map<String, Int>` from country code to `R.drawable.flag_xx` keeps references explicit, works with strict shrinking, and is checked by the compiler.

### Retracing a production stack trace

```bash
# The mapping file must be from the exact build that crashed (match the map id)
$ANDROID_HOME/cmdline-tools/latest/bin/retrace \
    app/build/outputs/mapping/release/mapping.txt \
    crash.txt

# Find out why something is still in the APK
#   add to rules temporarily:  -whyareyoukeeping class com.example.LegacyHelper
# Fail the build if something you expect to be removed is not
#   add permanently:          -checkdiscard class com.example.debug.**
# Dump the merged configuration to review library rules
#   -printconfiguration build/outputs/r8-configuration.txt
```

```kotlin
// CI: archive mapping files with the release, keyed by version code.
// Lazy wiring through the variant API, so the path is never hard-coded.
androidComponents {
    onVariants(selector().withBuildType("release")) { variant ->
        val cap = variant.name.replaceFirstChar { it.uppercase() }
        tasks.register<Copy>("archive${cap}Mapping") {
            from(variant.artifacts.get(com.android.build.api.artifact.SingleArtifact.OBFUSCATION_MAPPING_FILE))
            into(layout.buildDirectory.dir("release-artifacts/${variant.name}"))
        }
    }
}
```

### A size budget in CI

```bash
#!/usr/bin/env bash
# ci/check-size.sh: fail the build if the typical device download grows past a budget
set -euo pipefail

./gradlew :app:bundleProdRelease

bundletool build-apks \
  --bundle=app/build/outputs/bundle/prodRelease/app-prod-release.aab \
  --output=build/app.apks \
  --overwrite

# A device spec representing the median user (arm64, xxhdpi, English)
bundletool get-size total \
  --apks=build/app.apks \
  --device-spec=ci/median-device.json > build/size.csv

SIZE=$(tail -n 1 build/size.csv | cut -d, -f2)   # MAX column, bytes
BUDGET=$((25 * 1024 * 1024))                    # example budget: 25 MB
echo "Download size: $SIZE bytes (budget $BUDGET)"
if [ "$SIZE" -gt "$BUDGET" ]; then
  echo "Size budget exceeded. Compare with APK Analyzer against the last release."
  exit 1
fi
```

```json
{
  "supportedAbis": ["arm64-v8a"],
  "supportedLocales": ["en-US"],
  "screenDensity": 480,
  "sdkVersion": 34
}
```

A budget that fails the build on a large jump, plus a comment on the pull request with the size delta, catches the "someone added a 4 MB SDK" problem at review time instead of months later.

### Native library packaging and locale filters

```kotlin
android {
    packaging {
        jniLibs {
            // Default for minSdk >= 23: store .so files uncompressed and page-aligned,
            // loaded straight from the APK (no extraction to disk on install)
            useLegacyPackaging = false
            // Drop a library's binaries you never load
            excludes += setOf("**/libunused_debug_tool.so")
        }
    }
    androidResources {
        // Keep only languages the app is translated into; drops library translations too
        localeFilters += setOf("en", "fr", "de", "ar")
    }
    defaultConfig {
        ndk {
            // Drops every other ABI (here 32-bit x86) from APKs and from the App Bundle
            abiFilters += setOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }
}
```

`abiFilters` applies to App Bundles as well as APKs: an ABI you filter out is not in the bundle, so Play cannot deliver it. Play already sends each device only its own ABI, so filtering does not shrink a user's download; be careful not to drop an ABI you still have users on.

## Pitfalls and interview traps

> [!TRAP]
> **"Obfuscation protects our API keys and business logic."** R8 renames identifiers; it does not encrypt strings, hide resources or prevent decompilation. Keys embedded in the APK can be extracted in minutes. Obfuscation is a size optimisation with a side effect of slightly harder reading. Real protection is server-side checks, restricted keys and Play Integrity, covered in the Security topic.

> [!TRAP]
> **"Release crash: add `-keep class com.example.** { *; }` and ship."** That turns R8 off for the whole package: no removal, no optimisation, no renaming, and possibly megabytes of DEX back. Find the exact class and member through the stack trace, `usage.txt` and `-whyareyoukeeping`, and keep only that (fields of DTOs, one constructor). The R8 Configuration Analyzer shows the cost of each broad rule as a percentage.

> [!TRAP]
> **"`-keep class A` keeps A's constructor."** Under AGP 9's default strict full mode it does not. Reflection that calls `A::class.java.getDeclaredConstructor().newInstance()` fails with `NoSuchMethodException` in release. Write `-keep class A { <init>(); }`.

> [!TRAP]
> **"Debug works, so release works."** Debug builds skip R8 entirely. Run instrumented or end-to-end tests on a minified build (a `benchmark` or `qa` build type initialised from release and signed with a debug key), and run them after every AGP or R8 upgrade, because default rules and optimisations change.

> [!TRAP]
> **"Minify the library modules too, to make them smaller."** In an app's own modules, minifying each library separately prevents whole-program optimisation and can rename things other modules use. The app's R8 run handles everything. Library modules ship consumer rules; published third-party SDKs may minify internally, carefully, with a public API kept.

> [!WARNING]
> **Lost mapping file, unreadable crashes.** A mapping file is unique to one build. If CI does not archive it, or a hotfix is built locally and its mapping is never uploaded, every crash from that version stays obfuscated. Archive mapping files with release artefacts, upload them automatically, and check that the map id in a crash matches.

> [!WARNING]
> **Persisted names change between releases.** Obfuscated names are not stable across builds. If you store a class name (a polymorphic JSON type discriminator, a worker class, a plugin name in a config table), the next release can fail to read data written by the previous one. Keep those names, or better, persist stable explicit identifiers.

> [!TRAP]
> **"`isShrinkResources` removes unused translations."** It removes unused resources, not unused configurations of used resources. Library translations into 80 languages stay until you set `localeFilters`.

## Interview questions

### Q1. What does R8 do?

R8 converts Java bytecode into optimised DEX for release builds, and in that one pass it does four things. **Shrinking**: starting from entry points defined by keep rules, it traces reachable code and removes everything else, including unused parts of libraries. **Optimisation**: inlining, class merging, enum unboxing, constant propagation, dead branch removal, devirtualisation, outlining. **Obfuscation**: renaming unkept classes and members to short names. **Dexing and desugaring**: producing DEX for the target API levels.

With resource shrinking it also removes unused resources, using reachability from the code. It produces a mapping file so crashes can be retraced. It replaced ProGuard plus a separate dexer, so there is one whole-program tool instead of two passes.

### Q2. How does R8 know what to keep?

From keep rules, which define entry points. They come from the default optimised file (platform conventions), rules aapt2 generates from the manifest and layouts (so Activities, Services and custom Views are kept automatically), consumer rules inside each library, and your own files. R8 keeps those entry points and everything reachable from them through calls, field accesses and type references.

What it cannot see is runtime lookup by name: reflection with computed strings, JNI calls from native code, class names stored in data, frameworks that instantiate classes reflectively. Those need explicit rules. Choosing libraries that use code generation instead of reflection reduces the need.

### Q3. What is the difference between full mode and compatibility mode?

Compatibility mode reproduced ProGuard's generous implicit behaviour. Full mode, the default since AGP 8.0, applies keep rules literally and optimises more aggressively. Concretely: attributes such as `Signature` and `InnerClasses` are kept only for classes whose rules keep them; classes that are never instantiated in code can be removed or transformed; and with AGP 9's default strict full mode, `-keep class A` no longer implies keeping the default constructor.

The effect is smaller, faster apps, and release crashes in code that relied on implicit keeps: reflective instantiation, Gson reading generic types, old libraries without proper consumer rules. The answer is precise rules, not opting out.

### Q4. Explain `-keep`, `-keepclassmembers`, `-keepclasseswithmembers` and `-keepnames`.

`-keep class X { members }` makes `X` an entry point: the class and listed members stay and keep their names. `-keepclassmembers class X { members }` keeps the listed members only if the class is kept for another reason, which is right for fields read by reflection on objects your own code creates. A DTO that only Gson creates needs `-keep` in full mode, because R8 would otherwise treat it as never instantiated. `-keepclasseswithmembers class * { members }` keeps classes that contain all the listed members, for example all classes with native methods. `-keepnames` keeps names if the code survives shrinking anyway; it does not force code to stay.

Modifiers narrow further: `allowshrinking` (may still be removed), `allowobfuscation` (may be renamed), `allowoptimization`. The habit to show is choosing the narrowest form: keep members not classes, names not code, and use annotations or `-if` rules rather than package-wide wildcards.

### Q5. Your app crashes only in release after enabling R8. How do you debug it?

Read the retraced stack trace: `ClassNotFoundException`, `NoSuchMethodException`, `NoSuchFieldException`, a JSON parser returning nulls, or a crash in a library's reflective code point to a missing keep. Check `usage.txt` to see whether the class or member was removed, and `mapping.txt` to see if it was renamed. Add `-whyareyoukeeping` for the opposite question. Reproduce locally with a release-like build type signed with the debug key.

Then write the narrowest rule that fixes it, add a test that exercises the path on a minified build, and check whether the library involved has a newer version with proper consumer rules. If the crash appeared after an AGP upgrade, check the release notes: AGP 9 changed several R8 defaults (strict keep rules, optimised resource shrinking).

> [!SENIOR]
> The senior addition is prevention: a minified QA build type used for all end-to-end and smoke tests, `-checkdiscard` rules for classes that must never ship (debug tools), a CI job that runs the R8 Configuration Analyzer and fails on new broad rules, and a policy of preferring codegen libraries.

### Q6. Why does Gson break with R8 and how do you fix it properly?

Gson reads and writes fields by name through reflection, so renamed or removed fields produce JSON with wrong keys or objects full of nulls and defaults. It needs a no-argument constructor or falls back to unsafe allocation, which skips Kotlin default values and `init` blocks. And `TypeToken<List<User>>` relies on the `Signature` attribute, which full mode drops unless kept.

Short-term fixes: annotate every field with `@SerializedName` (Gson 2.11 and later ship rules that keep annotated fields), keep constructors, keep `Signature` for type tokens, or keep the DTO package's fields narrowly. The proper fix is migrating to a code-generation serializer such as kotlinx.serialization or Moshi codegen: no reflection, Kotlin nullability and defaults respected, nothing to keep. It also removes a class of bugs Gson has with Kotlin (non-null fields set to null).

### Q7. What are consumer keep rules?

Rules that a library ships so apps using it work under R8. An Android library declares `consumerProguardFiles("consumer-rules.pro")` and AGP packages the file into the AAR; JARs can include rules under `META-INF/proguard/` or R8's versioned directories. The app's R8 run merges all of them.

As a library author, ship the narrowest rules your reflection needs and never global options such as `-dontobfuscate` or `-dontoptimize`, which would affect the whole app (AGP 9 refuses to publish them and ignores them from dependencies). As an app developer, review library rules when R8 gains are poor; the R8 Configuration Analyzer lists which libraries block the most optimisation, and the `optimization` DSL's `ignoreFrom` can drop one library's rules while you wait for an upstream fix.

### Q8. Is obfuscation a security measure?

No, not meaningfully. Renaming makes code a little harder to read, but strings, resources, API calls, control flow and native libraries remain, and decompilers plus a bit of effort recover most logic. Anything in the APK, including keys and endpoints, should be treated as public.

It is useful for size (short names shrink string tables) and as one small layer against casual copying. Real protection for sensitive logic is to keep it on the server, use Play Integrity to check that requests come from a genuine app on a genuine device, and restrict client-side keys by package and signing certificate. Commercial obfuscators add string encryption and anti-tampering, which raise cost for attackers without making the client trusted.

### Q9. How does resource shrinking work, and what breaks it?

With `isShrinkResources = true`, unused resources are removed after code shrinking. Since AGP 9, R8 does it in the same analysis (optimised resource shrinking): resources reachable only from removed code are removed too, which gives more savings than the older separate shrinker.

What breaks it is dynamic lookup: `getIdentifier` with a computed name, or resource names stored in data. In the default safe mode, the shrinker keeps resources whose names match string constants in the code; in strict mode it does not guess. `res/raw/keep.xml` with `tools:keep`, `tools:discard` and `tools:shrinkMode` controls it. It also does not remove alternative configurations of used resources, so unused translations need `localeFilters`.

### Q10. What is the mapping file and how do you use it in production?

`mapping.txt` maps obfuscated names and line numbers back to the source, including inlining information so one obfuscated frame can expand into several source frames. Each build has its own; it is useless for any other build.

In production: App Bundles carry the mapping in their metadata so Play Console deobfuscates vitals crashes and ANRs; the Crashlytics Gradle plugin uploads it during release builds; CI archives it with the release artefacts. Locally, the `retrace` command-line tool turns a pasted trace into a readable one. Since AGP 8.12 R8 writes `r8-map-id-<hash>` as the source file attribute, so a trace identifies the mapping it needs without revealing original file names. Line numbers are kept by default since AGP 8.6; an old `-renamesourcefileattribute` rule would replace the map id, so I remove it.

### Q11. Why might a retraced stack trace still look odd?

Because R8 changed the code's shape. Inlined methods appear as frames that never existed as calls at runtime; retrace can show them thanks to inlining data, but sometimes with ambiguity, listing several candidates. Merged classes can make a frame point at a class that absorbed another. Outlined code appears as synthetic methods. Line numbers can be remapped to ranges.

So a retraced trace is accurate about which source code ran, but the call structure may differ from what you expect. When debugging hard cases, reproduce on a release-like build, or temporarily add `-dontoptimize` on a local build only to compare, never in shipped rules.

### Q12. How do you strip logging from release builds, and what is the catch?

Two ways. `-assumenosideeffects class android.util.Log { public static int d(...); }` tells R8 that calls to `Log.d` have no side effects, so it removes them when their result is unused. Or guard logging with `if (BuildConfig.DEBUG)`, which the compiler and R8 remove entirely as dead code. A logging facade (Timber or your own) with no tree planted in release has a small runtime cost but no removal.

The catch with `-assumenosideeffects`: the call disappears but argument evaluation may stay, so expensive string building can remain, and if you apply it to a method that does have side effects, R8 deletes real behaviour without warning. The `BuildConfig.DEBUG` guard removes everything and is explicit.

### Q13. Where does Android app size come from, and how do you reduce it?

From DEX (your code and libraries), resources (images, layouts, strings in many languages), native libraries (one set per ABI), and assets (models, fonts, data). The levers, in rough order of effort:

1. Ship an App Bundle so Play delivers only each device's ABI, density and languages.
2. Enable R8 and resource shrinking, and remove broad keep rules so they can work.
3. Audit dependencies: large SDKs used for one function, duplicate libraries doing the same job, debug tools leaking into release.
4. Images: vector drawables for icons, WebP for raster, no oversized assets; downloadable fonts.
5. `localeFilters` for languages you support.
6. Move large, rarely used features or assets to on-demand modules or Play Asset Delivery.

Measure each step with APK Analyzer, `bundletool get-size total` and Play Console size reports.

### Q14. What is the difference between download size and install size, and why does it matter?

Download size is the compressed size of the APKs Play delivers to a specific device: what costs data and what users see at install time, which affects install conversion, especially on slow or metered networks. Install size is what the app occupies on the device after installation, including uncompressed native libraries, DEX and resources, plus later data and compiled code.

They move differently. Storing native libraries uncompressed (the default for minSdk 23+) increases the APK file but Play compresses them for download, and it saves install size by avoiding an extracted copy. App Bundles reduce both by delivering only the matching configuration. So when someone says "the app is 80 MB", ask which number and for which device; the universal APK size is neither.

### Q15. How would you prevent app size regressions in a large team?

Make size visible and enforced. In CI, build the release bundle on every pull request (or nightly for very large apps), compute the download size for a representative device spec with `bundletool get-size total`, compare it with the main branch, and post the delta on the pull request. Fail the build above a threshold such as a few hundred kilobytes without an approval label. Use APK Analyzer's compare (or `apkanalyzer apk compare`) to show which files grew.

Add a dependency review step for new SDKs (size, keep rules, permissions, startup cost), track size per release in a dashboard alongside Play Console's numbers, and run the R8 Configuration Analyzer periodically to catch broad keep rules from new libraries.

> [!SENIOR]
> Frame size as a product metric with an owner and a budget, not a clean-up task. Tie it to install conversion and to users on low-storage devices in your markets, and make adding megabytes a decision someone approves, exactly like adding a permission.

### Q16. What is the R8 Configuration Analyzer?

A report, available from AGP 9.3 (or a recent R8 on older AGP), that shows how much of the app R8 is allowed to shrink, optimise and obfuscate, as percentages of classes, fields and methods, and the impact of each keep rule on those numbers. It flags subsumed rules (a broad rule making a narrow one redundant), unused rules that match nothing, duplicate rules, and which libraries' consumer rules block the most.

You run `./gradlew :app:analyzeReleaseR8Config` for a quick report without building the APK, or get it from a full release build. The workflow: find the high-impact rules, check whether the kept items are really reflected on, narrow the rules, remove unused and duplicates, raise issues with library maintainers, then rebuild and test. It turns "our keep rules are probably too broad" into numbers.

### Q17. What do native libraries and the 16 KB page size requirement mean for app size and builds?

Native libraries are often the largest part of an app with media, ML or crypto code, and they are per ABI. App Bundles deliver only the device's ABI. By default for minSdk 23 and higher, they are stored uncompressed and page-aligned so the system can map them straight from the APK, which saves install size and speeds loading.

Google Play requires apps targeting Android 15 or higher to support devices with 16 KB memory pages. For native code that means `.so` files built with 16 KB ELF segment alignment and packaged with 16 KB zip alignment. Current NDK and AGP versions handle that for code you build; the work is auditing third-party prebuilt libraries (APK Analyzer and lint flag misaligned ones), upgrading or replacing them, and testing on a 16 KB emulator image. Pure Kotlin and Java apps are unaffected.

### Q18. How do Baseline Profiles relate to R8?

They are separate tools that meet in the release build. R8 shrinks and optimises code; Baseline Profiles list the classes and methods used at startup and in key journeys so ART can compile them ahead of time at install. R8 rewrites the profile to match obfuscated names, and with a startup profile it can also lay out DEX files so startup classes sit together, which reduces page faults during launch.

The practical consequence: generate profiles on the plugin's non-minified release copy, so rules carry the original names and R8 can rewrite them, but keep R8 on when measuring startup, because measuring a non-minified build tells you little about production. Details of generating and verifying profiles belong to the Performance section.

## Problem solving

### Problem 1: Nulls after the AGP 9 upgrade

After upgrading to AGP 9, the release build's login fails: the user profile parsed from JSON has every field null or zero, while debug works. The app uses Gson 2.10 with Kotlin data classes in `com.example.core.network.dto`, and a custom `ApiResponse<T>` parsed with `TypeToken`. Nobody changed the keep rules. Diagnose and fix.

#### Solution

Diagnosis: the DTO fields were never properly kept, and something used to hide it. AGP 9 ignores global options in library rules and no longer accepts `proguard-android.txt`, so a `-dontobfuscate` or `-dontoptimize` that came from one of those is gone. Now the fields are renamed, so Gson cannot find them by name, or removed as never written. Strict keep rules (`android.r8.strictFullModeForKeepRules=true`) add a second effect: `-keep class` no longer keeps the default constructor, so Gson creates objects without running it and Kotlin defaults are lost. Gson 2.10 ships no R8 rules to help, and without a kept generic signature `TypeToken<ApiResponse<User>>` fails or falls back to `LinkedTreeMap`.

Verify with `mapping.txt` (DTO fields renamed to `a`, `b`), `usage.txt` and the `# REMOVED CONSUMER RULE` comments in `configuration.txt`, then fix in two steps.

Immediate, narrow fix:

```text
-keep class com.example.core.network.dto.** {
    <fields>;
    <init>(...);
}
-keepattributes Signature, InnerClasses, EnclosingMethod
-keep,allowobfuscation,allowshrinking class com.google.gson.reflect.TypeToken
-keep,allowobfuscation,allowshrinking class * extends com.google.gson.reflect.TypeToken
```

Also upgrade Gson to 2.11 or later, which ships R8 rules for `@SerializedName` fields and `TypeToken` subclasses.

Lasting fix: migrate DTOs to kotlinx.serialization. No reflection, no keep rules, nullability and default values enforced. Do it per endpoint behind the converter factory, with contract tests on recorded JSON.

Prevention: run the login smoke test on a minified `qa` build in CI, and treat AGP upgrades as R8 changes with a release-build regression pass. Do not set `android.r8.strictFullModeForKeepRules=false` as a fix; it is a temporary escape hatch.

### Problem 2: The app grew by 9 MB in one release

Play Console shows the download size for a typical device went from 21 MB to 30 MB between two releases (example figures). Find out why and propose fixes.

#### Solution

1. **Reproduce the numbers locally**: build both release bundles from their tags, run `bundletool build-apks` and `bundletool get-size total` with the same device spec, confirming the delta is in the build and not a Play-side effect.
2. **Compare**: open both universal or device APKs in APK Analyzer and use compare (or `apkanalyzer apk compare --different-only old.apk new.apk`). The delta usually lands in one of: `lib/` (a new native SDK), `classes*.dex` (a large library or a broad keep rule), `res/` or `assets/` (new images, a bundled model, fonts).
3. **Find the cause**:
   - New native libraries: which dependency added them (`./gradlew :app:dependencies` diff), and are they needed for all users.
   - DEX growth: APK Analyzer's DEX view by package shows if a library is fully kept; the merged configuration (`-printconfiguration`) or the R8 Configuration Analyzer shows a new `-keep class com.vendor.** { *; }` from a consumer rule.
   - Resources: oversized PNGs, unused translations from a new SDK (fix with `localeFilters`).
4. **Fix**: narrow or ignore the offending library rule (and report it upstream), move a rarely used native feature into an on-demand module or replace the SDK with a lighter one, compress or vectorise images, download large models at runtime or via Play Asset Delivery.
5. **Prevent**: add the CI size check with a per-PR delta comment and a budget, and add size impact to the checklist for adding a dependency.

The usual root causes, in practice, are a new SDK with native code and a library whose consumer rules keep its whole package; both are visible in under an hour with the compare tools.

### Problem 3: Write consumer rules for an SDK that uses reflection

You maintain an internal analytics SDK used by six apps. It discovers event classes annotated with `@TrackedEvent`, reads their properties by reflection to build payloads (property names become JSON keys), and loads optional plugins listed by fully qualified class name in a config file. Apps report missing keys and `ClassNotFoundException` in release. Write the consumer rules and explain how you would remove the need for most of them.

#### Solution

```text
# analytics/consumer-rules.pro

# 1. Event classes: if the app uses the class, keep every field and its name, because
#    names become JSON keys. Unused events can still be removed.
-keepclassmembers @com.example.analytics.TrackedEvent class * {
    <fields>;
}
#    Full mode keeps annotations only on classes matched by a keep rule. This one matches
#    the class but still allows removal and renaming.
-keep,allowshrinking,allowobfuscation @com.example.analytics.TrackedEvent class *

# 2. The annotation itself must survive to be found at runtime
-keep @interface com.example.analytics.TrackedEvent
-keepattributes RuntimeVisibleAnnotations

# 3. Plugins created by class name from a config file: keep name and constructor
-keep class * implements com.example.analytics.AnalyticsPlugin {
    <init>();
}
```

Explanation: rule 1 keeps the fields of event classes the app actually uses, so payload keys stay stable, while letting R8 drop unused events. Putting `allowshrinking` on the fields themselves would be a bug: a field that only reflection reads looks unused, so R8 would remove it and the key would go missing. Rule 3 keeps every plugin implementation's name and no-argument constructor, which AGP 9's strict full mode no longer implies. Nothing global: no `-dontobfuscate`, no `-keepattributes *`.

Then remove the need for reflection, which is the better fix:

- Generate a serializer per event at compile time with KSP (or use kotlinx.serialization's `@Serializable` events), so payload building calls generated code, keys are explicit strings, and no rules are needed.
- Replace class names in config files with a registry that apps populate in code (`Analytics.install(CrashPlugin())`), so R8 sees the references.

Ship the change in a minor version with the rules still in place, migrate the six apps, verify with each app's minified QA build, then remove the rules in the next major version. The R8 Configuration Analyzer in the consuming apps should show the analytics SDK disappear from the list of libraries blocking optimisation.

## Recap

- R8 shrinks, optimises, obfuscates and dexes the whole program in release; debug builds skip it, so test minified builds.
- Entry points come from the default optimised file, aapt2 rules from the manifest and layouts, library consumer rules and your rules; reflection, JNI and names stored in data need explicit keeps.
- Full mode is the default since AGP 8.0; AGP 9 adds strict keep rules (`-keep class A` no longer keeps `<init>()`), optimised resource shrinking on by default, and only the optimised default file.
- Write narrow rules: members over classes, names over code, annotations and `-if` over package wildcards; broad keeps switch R8 off.
- Prefer codegen serializers (kotlinx.serialization, Moshi codegen) to reflection (Gson); persist stable identifiers, never obfuscated names.
- Libraries ship minimal consumer rules and no global options; apps review library rules with the R8 Configuration Analyzer (AGP 9.3+).
- Obfuscation is not security; anything in the APK is public.
- Archive and upload every mapping file; retrace with the exact build's mapping, matched by the map id.
- Size: App Bundle splits, R8 and resource shrinking, dependency audit, images, `localeFilters`, native libs packaging and 16 KB alignment; measure with APK Analyzer, `bundletool get-size` and Play Console, and enforce a budget in CI.
