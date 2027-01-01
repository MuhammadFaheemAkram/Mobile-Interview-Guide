---
title: Build Modes, Flavors & Configuration
summary: Debug, profile and release modes, flavors on Android and iOS, dart-define configuration, white-label builds, signing, versioning and obfuscation.
level: advanced
tags: [flutter, build, flavors, dart-define, signing, versioning, obfuscation, white-label]
checked: 2026-12-23
---

## Overview

One Flutter codebase usually produces many binaries: dev, staging and production environments, sometimes several brands, each signed differently and pointing at different backends. Getting this right is unglamorous, but mistakes here ship staging URLs to production, leak keys, break crash symbolication or block a release on signing.

Interviewers ask about build modes to test whether you understand what really runs on a device, and about flavors and configuration to see whether you have set up multi-environment and white-label pipelines that a team can operate without tribal knowledge.

## How it works under the hood

### Build modes

| Mode | Dart compilation | Assertions and debug tools | Performance | Runs on |
| --- | --- | --- | --- | --- |
| **Debug** | JIT in the Dart VM, with hot reload | `assert` on, service extensions, debug banner, slow-mode checks | Slow, not representative | Devices, emulators, simulators |
| **Profile** | AOT to native machine code | Asserts off, tracing and DevTools performance tools on | Close to release | Physical devices; an Android emulator also runs it (useless numbers), the iOS Simulator does not |
| **Release** | AOT, tree-shaken, optimised | Asserts and service extensions removed | Production | Devices; what users get |

Three consequences worth stating in an interview:

1. **Never judge performance in debug mode.** JIT, assertions and debug checks make it many times slower. Use profile mode on a real, preferably low-end, device.
2. `kDebugMode`, `kProfileMode` and `kReleaseMode` are compile-time constants, so `if (kDebugMode) {...}` blocks are removed from release builds by tree shaking.
3. Code inside `assert(...)` does not run in profile or release, so it must never have side effects.

### Flavors

A **flavor** is a named build variant that maps to native concepts:

- **Android**: a `productFlavor` in Gradle. Flavors can set an `applicationId` suffix, version name suffix, manifest placeholders, resources and source sets (`src/dev/res/...` for icons). Several flavor dimensions (for example `brand` and `environment`) combine into variants like `brandAProdRelease`.
- **iOS**: Xcode **build configurations** (for example `Debug-dev`, `Release-dev`, `Profile-dev`) plus a **scheme** named after the flavor. Each configuration sets its own bundle identifier, display name, app icon set and signing.
- **Flutter**: `flutter run --flavor dev` selects the Gradle flavor and the Xcode scheme with that name. Dart code can read the current flavor through `appFlavor` from `package:flutter/services.dart`, and `pubspec.yaml` can restrict asset folders to certain flavors.

Flavors are needed when something native must differ: app ID (so dev and prod install side by side), icon, name, signing, Firebase config files, push certificates. Pure Dart configuration like API URLs can come from compile-time defines instead.

### Compile-time configuration with dart-define

`--dart-define=KEY=value` and `--dart-define-from-file=config/dev.json` inject values that Dart reads with `const String.fromEnvironment('KEY')`, `bool.fromEnvironment` or `int.fromEnvironment`. They are **compile-time constants**: the values are baked into the compiled snapshot, can drive tree shaking, and must be read with `const`. They are also passed to the native build (as encoded build settings), so native code can read them with some plumbing.

Key point for security: dart-define values are plain data inside the binary. They are configuration, not secrets.

### Versioning

`version: 1.2.3+45` in `pubspec.yaml` sets:

| Field | Android | iOS |
| --- | --- | --- |
| `1.2.3` (build name) | `versionName` | `CFBundleShortVersionString` |
| `45` (build number) | `versionCode` | `CFBundleVersion` |

`flutter build` accepts `--build-name` and `--build-number` to override them in CI. Stores require the build number to increase for every upload: Google Play per app, App Store Connect per version train.

### Obfuscation and symbols

`--obfuscate` renames Dart symbols in the AOT snapshot, and it must be combined with `--split-debug-info=<dir>`, which strips debug symbols from the binary and writes them to files per architecture. Results: a smaller binary, harder reverse engineering of Dart names, and stack traces that are unreadable until **symbolicated** with those files (`flutter symbolize`, or uploaded to Crashlytics or Sentry). Kotlin and Java code are shrunk and obfuscated separately by R8 on Android, and Swift and Objective-C symbols are handled through dSYM files on iOS.

## Code examples

### Android flavors in the Kotlin DSL

```kotlin
// android/app/build.gradle.kts
import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("dev.flutter.flutter-gradle-plugin")
}

// Signing secrets come from a file that is never committed; CI writes it from secrets.
val keystoreProperties = Properties().apply {
    val file = rootProject.file("key.properties")
    if (file.exists()) FileInputStream(file).use { load(it) }
}

android {
    namespace = "com.example.rides"
    compileSdk = flutter.compileSdkVersion

    compileOptions { // Same Java version here and in the kotlin block, or the build fails
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "com.example.rides"
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    flavorDimensions += "environment"
    productFlavors {
        create("dev") {
            dimension = "environment"
            applicationIdSuffix = ".dev"        // Installs next to prod
            versionNameSuffix = "-dev"
            manifestPlaceholders["appLabel"] = "Rides Dev"
        }
        create("staging") {
            dimension = "environment"
            applicationIdSuffix = ".staging"
            manifestPlaceholders["appLabel"] = "Rides Staging"
        }
        create("prod") {
            dimension = "environment"
            manifestPlaceholders["appLabel"] = "Rides"
        }
    }

    signingConfigs {
        create("release") {
            keyAlias = keystoreProperties["keyAlias"] as String?
            keyPassword = keystoreProperties["keyPassword"] as String?
            storeFile = (keystoreProperties["storeFile"] as String?)?.let { file(it) }
            storePassword = keystoreProperties["storePassword"] as String?
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
            // R8; Flutter already defaults both flags to true and adds the default rules,
            // plus your proguard-rules.pro if that file exists.
            isMinifyEnabled = true
            isShrinkResources = true
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
```

In `AndroidManifest.xml`, `android:label="${appLabel}"` picks up the placeholder. Flavor-specific icons go in `android/app/src/dev/res/mipmap-*`, and flavor-specific Firebase config in `android/app/src/dev/google-services.json`.

### iOS flavors

For each flavor, duplicate the `Debug`, `Release` and `Profile` configurations as `Debug-dev`, `Release-dev`, `Profile-dev`, create a scheme named `dev` that uses them, and set per-configuration build settings. Keeping them in `.xcconfig` files makes diffs reviewable:

```bash
// ios/Flutter/dev.xcconfig (included by the Debug-dev, Profile-dev and Release-dev configurations)
#include "Generated.xcconfig"
PRODUCT_BUNDLE_IDENTIFIER = com.example.rides.dev
APP_DISPLAY_NAME = Rides Dev
ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon-dev
```

Flutter's template sets the bundle identifier and the app icon name on the Runner target itself, and a value on the target wins over the file, so delete both there for these configurations. `Info.plist` then uses `$(APP_DISPLAY_NAME)` for `CFBundleDisplayName`. A build phase script copies the right `GoogleService-Info.plist` for the configuration if Firebase is used.

### Flavor-specific assets

```yaml
# pubspec.yaml
flutter:
  assets:
    - assets/images/
    - path: assets/debug_tools/
      flavors:
        - dev
        - staging
```

### Environment config in Dart

```dart
// lib/config/app_config.dart
enum Environment { dev, staging, prod }

/// Compile-time configuration. Values come from --dart-define-from-file.
final class AppConfig {
  const AppConfig._({
    required this.environment,
    required this.apiBaseUrl,
    required this.enableNetworkLogs,
  });

  factory AppConfig.fromEnvironment() {
    // Must be const reads; non-const String.fromEnvironment is not reliable.
    const env = String.fromEnvironment('APP_ENV', defaultValue: 'dev');
    const apiBaseUrl = String.fromEnvironment('API_BASE_URL');
    const networkLogs = bool.fromEnvironment('NETWORK_LOGS');

    if (apiBaseUrl.isEmpty) {
      // Fail fast at startup instead of shipping a binary that calls nowhere.
      throw StateError('API_BASE_URL is missing. Build with --dart-define-from-file.');
    }

    return AppConfig._(
      environment: Environment.values.byName(env),
      apiBaseUrl: Uri.parse(apiBaseUrl),
      enableNetworkLogs: networkLogs,
    );
  }

  final Environment environment;
  final Uri apiBaseUrl;
  final bool enableNetworkLogs;

  bool get isProd => environment == Environment.prod;
}
```

```json
{
  "APP_ENV": "staging",
  "API_BASE_URL": "https://api.staging.example.com",
  "NETWORK_LOGS": "true"
}
```

```bash
flutter run --flavor staging --dart-define-from-file=config/staging.json

flutter build appbundle --release --flavor prod \
  --dart-define-from-file=config/prod.json \
  --build-number=4120 \
  --obfuscate --split-debug-info=build/symbols/android

flutter build ipa --release --flavor prod \
  --dart-define-from-file=config/prod.json \
  --build-number=4120 \
  --obfuscate --split-debug-info=build/symbols/ios \
  --export-options-plist=ios/ExportOptions-prod.plist
```

Construct `AppConfig` once in `main` and inject it, instead of reading `fromEnvironment` throughout the codebase.

### White-label: brand configuration

```dart
// packages/brand/lib/brand.dart
import 'package:material_ui/material_ui.dart';

final class BrandConfig {
  const BrandConfig({
    required this.id,
    required this.displayName,
    required this.seedColor,
    required this.logoAsset,
    required this.supportEmail,
    required this.features,
  });

  final String id;
  final String displayName;
  final Color seedColor;
  final String logoAsset;
  final String supportEmail;
  final Set<String> features; // Brand-level feature toggles

  ThemeData theme(Brightness brightness) => ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: seedColor, brightness: brightness),
      );
}

const _brands = {
  'acme': BrandConfig(
    id: 'acme',
    displayName: 'Acme Rides',
    seedColor: Color(0xFF0A7CFF),
    logoAsset: 'assets/brands/acme/logo.png',
    supportEmail: 'help@acme.example.com',
    features: {'wallet', 'scheduled_rides'},
  ),
  'globex': BrandConfig(
    id: 'globex',
    displayName: 'Globex Mobility',
    seedColor: Color(0xFF12A150),
    logoAsset: 'assets/brands/globex/logo.png',
    supportEmail: 'support@globex.example.com',
    features: {'wallet'},
  ),
};

BrandConfig currentBrand() {
  const id = String.fromEnvironment('BRAND', defaultValue: 'acme');
  return _brands[id] ?? (throw StateError('Unknown brand $id'));
}
```

On Android a second flavor dimension (`brand`) combines with `environment`. On iOS, generating per-brand xcconfig files and schemes from a script scales better than maintaining dozens by hand.

## Pitfalls and interview traps

> [!TRAP]
> "We store the API key in `--dart-define`, so it is not in the source code, which makes it secure." It is not in the repository, but it is in the binary as plain data. Anyone can extract it from the APK or IPA. dart-define is for configuration. Anything secret must stay on a server, with the app authenticating to that server.

> [!TRAP]
> "Profile mode on the iOS simulator shows the app is fast." Profile mode does not run on the iOS Simulator at all, so that was a debug build, whose numbers are meaningless. An Android emulator does run profile mode, but it doesn't perform like a phone. Performance must be measured in profile mode on a physical device, ideally a low-end one.

> [!WARNING]
> Building with `--obfuscate` without keeping the `--split-debug-info` output, or without uploading it to your crash reporter, makes every production Dart stack trace unreadable. Archive symbols per build number as a CI artifact and upload them in the same pipeline step that builds the release.

> [!WARNING]
> Losing the Android upload key or the iOS distribution certificate stops releases. Use Google Play App Signing (Google holds the app signing key; you hold a resettable upload key), keep keystores and certificates in a secrets manager with access control, and document the recovery process.

> [!TRAP]
> Reading `String.fromEnvironment` without `const`. The value is only guaranteed when the call is evaluated as a compile-time constant; non-const calls can return the default and are a known source of "it works on my machine" configuration bugs.

## Interview questions

### Q1. What is the difference between debug, profile and release builds?

**Debug** compiles Dart just-in-time in the VM, enabling hot reload, assertions, service extensions and debugging; it is slow and not representative. **Profile** compiles ahead of time like release but keeps tracing and DevTools performance support; it is the mode for measuring performance, on a physical device (the iOS Simulator cannot run it). **Release** is AOT-compiled, tree-shaken and stripped of asserts and debug tooling; it is what users get. `kDebugMode`, `kProfileMode` and `kReleaseMode` are compile-time constants, so mode-specific code is removed from other builds.

### Q2. What are flavors and when do you need them?

A **flavor** is a build variant that maps to a Gradle `productFlavor` on Android and to an Xcode scheme with its own build configurations on iOS. You select one with `--flavor`. You need flavors when something **native** must differ between variants: application ID or bundle ID (so dev and prod coexist on a device), app name and icon, signing identity, Firebase config files, push notification setup, deep link domains. Pure Dart settings like API URLs do not need a flavor on their own; a `--dart-define-from-file` per environment is enough. In practice most teams use both: a flavor per environment and a defines file per flavor.

### Q3. How do you set up flavors on iOS, and why is it harder than Android?

On iOS a flavor is not a single concept. You create build configurations per flavor and mode (`Debug-dev`, `Profile-dev`, `Release-dev`, and the same for staging and prod), a scheme named after each flavor that uses those configurations, and per-configuration settings: bundle identifier, display name, app icon set, signing team and profile, and a script to copy the right `GoogleService-Info.plist`. It is harder because it multiplies: three flavors times three modes is nine configurations, and every CocoaPods or SwiftPM setting must cover them. I keep settings in `.xcconfig` files per flavor so they are reviewable text, and for many brands I generate them with a script.

### Q4. How does --dart-define work and what are its limits?

`--dart-define=KEY=value` or `--dart-define-from-file=config.json` passes values to the Dart compiler, which exposes them through `String.fromEnvironment`, `bool.fromEnvironment` and `int.fromEnvironment`. They must be read as `const`, they become compile-time constants, and code guarded by them can be tree-shaken. Limits: they are visible in the binary, so they cannot hold secrets; changing them requires a rebuild, so they are not runtime configuration (that is remote config's job); and reading them natively needs extra plumbing. I read them once into a typed `AppConfig` object at startup, validate required values and fail fast if any are missing.

### Q5. How do you give each flavor its own app ID, name and icon?

Android: `applicationIdSuffix` per product flavor, a manifest placeholder for the label, and flavor source sets (`src/dev/res/mipmap-*`) for icons. iOS: per-configuration `PRODUCT_BUNDLE_IDENTIFIER`, a display name build setting used in `Info.plist`, and a separate app icon set selected with `ASSETCATALOG_COMPILER_APPICON_NAME`. Tools like `flutter_launcher_icons` can generate per-flavor icons. Distinct IDs matter beyond convenience: they separate push tokens, keychains, analytics projects and store listings, so dev data never mixes with production.

### Q6. How would you build a white-label product for many clients from one codebase?

Separate **what varies** from what does not. A `brand` package holds a typed `BrandConfig`: name, theme tokens, assets, support details, legal URLs and feature toggles. Brand selection happens at build time through a define and, for native differences, a flavor dimension `brand` combined with `environment` on Android and generated xcconfig files and schemes on iOS. Feature differences are toggles in config rather than `if (brand == ...)` branches scattered across the code. CI builds a matrix of brands, each with its own signing and store metadata, and goldens run per brand theme. For behaviour that may change after release, remote config overrides brand defaults. I have seen this scale to dozens of brands when brand logic stays in data.

> [!SENIOR]
> In white-label and multi-environment setups, the senior concern is operability. Every brand or flavor multiplies CI time, signing assets, store listings and QA effort. Keep the variant matrix as small as possible, generate native configuration from a single source of truth, store signing material centrally with clear ownership, and make adding a new brand a documented, mostly automated process rather than a week of manual Xcode work.

### Q7. How do Android and iOS app signing work, and how do you manage it for a team?

**Android**: release builds are signed with a keystore. With **Play App Signing**, Google holds the app signing key and you sign uploads with an upload key, which can be reset if lost. The keystore file and passwords live in a secrets manager; CI writes `key.properties` and the keystore at build time. **iOS**: builds are signed with a distribution certificate and a provisioning profile that ties the app ID, certificate and (for ad hoc) devices together. Teams usually manage these with **fastlane match**, which stores encrypted certificates and profiles in a private repository or cloud storage, so every machine and CI runner can sign without the Apple developer portal. Signing material is never committed in plain text.

### Q8. How do you version builds?

`version: x.y.z+n` in `pubspec.yaml`: the build name is the user-visible version, and the build number must increase on every store upload. I keep the build name in the repository, bumped by the release process, and let CI set the build number with `--build-number` from a monotonic source, such as the CI run number or a counter stored in the pipeline, shared by Android and iOS so a single number identifies a build everywhere. Crash reports, analytics and symbol files are all keyed by that number. Android `versionCode` has an upper bound around 2.1 billion, so timestamp-based schemes must be designed carefully.

### Q9. What does --obfuscate do and what must you do alongside it?

It renames Dart identifiers in the compiled snapshot, making reverse engineering harder, and it must be paired with `--split-debug-info`, which moves symbol information out of the binary into files per architecture. That also reduces app size. The consequence is that Dart stack traces from production are obfuscated, so the symbol files must be archived per build and uploaded to the crash reporter, or used with `flutter symbolize`. Obfuscation is a speed bump, not protection: it hides names, not logic or strings, and it does nothing for native code, which needs R8 on Android.

### Q10. A staging build accidentally talked to the production API. How do you prevent that?

Make configuration impossible to mix. Each flavor has exactly one defines file, chosen by the CI job from the flavor name, not typed by hand. The app validates at startup that environment and base URL agree (for example, a prod environment must use the prod host) and refuses to start otherwise. Different application IDs per flavor mean different credentials and push setups, and the backend rejects tokens from the wrong environment. A visible environment banner in non-prod builds helps testers notice. And the release pipeline checks the built artefact's config before uploading to a store track.

### Q11. How do you reduce app size?

Measure first with `flutter build appbundle --analyze-size --target-platform android-arm64` (or `flutter build ipa --analyze-size`) and DevTools' app size tool. Then: ship an App Bundle so Play delivers per-ABI and per-density splits; use `--split-debug-info` to strip symbols; keep R8 and resource shrinking on for Android (Flutter's release default); compress and resize images, prefer vector assets and remove unused ones; keep icon tree shaking on (Flutter subsets icon fonts by default in release); audit plugins that pull large native SDKs; and consider deferred components on Android for rarely used features. Track size per release in CI so growth is visible.

### Q12. What are flavor-specific assets and appFlavor?

Since recent Flutter versions, `pubspec.yaml` can declare an asset path with a `flavors` list, so those assets are bundled only when building those flavors; for example, debug tools or test fixtures only in dev and staging. `appFlavor`, a constant exported by `package:flutter/services.dart`, holds the flavor name the app was built with, so Dart code can branch on it without a separate define. I still prefer a typed config object injected at startup over reading `appFlavor` in many places, but it is useful for a quick environment banner.

## Recap

- Debug is JIT with tooling, profile is AOT with tracing (measure on physical devices), release is AOT and stripped.
- Never measure performance in debug or on emulators.
- Flavors map to Gradle product flavors and Xcode schemes plus configurations; use them when native settings differ.
- `--dart-define-from-file` gives compile-time config read with `const String.fromEnvironment`; it is never secret.
- Wrap config in a typed, validated `AppConfig` built once at startup.
- White-label: brand config as data, brand flavor dimension, generated iOS configs, CI matrix per brand.
- Android: Play App Signing with an upload key; iOS: certificates and profiles via fastlane match.
- `version: x.y.z+n`: build number must increase; let CI set it and key symbols and crashes by it.
- `--obfuscate` requires `--split-debug-info`; archive and upload symbols for every release.
