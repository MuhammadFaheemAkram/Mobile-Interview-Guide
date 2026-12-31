---
title: Packages, Plugins & Dependencies
summary: Packages vs plugins, federated plugins, pubspec and version solving, evaluating packages, monorepos with pub workspaces and melos, SwiftPM, Gradle and safe upgrades.
level: advanced
tags: [flutter, pub, plugins, federated-plugins, dependencies, monorepo, melos, swiftpm, gradle]
checked: 2026-12-23
---

## Overview

Every real Flutter app is mostly other people's code. A typical production app has 40 to 150 direct and transitive dependencies, some with native code on two or more platforms. How you choose, constrain, upgrade and organise them decides build stability, binary size, security exposure and how painful the next Flutter upgrade will be.

Interviewers use this topic to separate engineers who `flutter pub add` whatever is popular from those who manage a dependency graph as an engineering asset: they know how version solving works, why `dependency_overrides` is a smell, how federated plugins are structured, and how to run a monorepo of 30 packages without a 40-minute CI.

## How it works under the hood

### Package vs plugin

| Kind | Contains | Example | Template |
| --- | --- | --- | --- |
| Dart package | Dart code only | `collection`, `equatable`, `freezed_annotation` | `dart create -t package` |
| Flutter package | Dart code depending on the Flutter SDK | `go_router`, `flutter_bloc` | `flutter create -t package` |
| Plugin package | Dart API plus native code per platform | `camera`, `url_launcher` | `flutter create -t plugin --platforms=android,ios` |
| FFI package | Dart API plus C/C++ sources that a build hook (`hook/build.dart`) compiles per platform | SQLite bindings | `flutter create -t package_ffi` (`plugin_ffi` is deprecated) |

A **plugin** declares its platforms in `pubspec.yaml` under `flutter.plugin.platforms`. At build time the tool generates `GeneratedPluginRegistrant` (Android and iOS) that instantiates each plugin class and registers it with the engine.

### Federated plugins

A **federated plugin** splits one plugin into separate packages so each platform can be implemented, versioned and owned independently:

```mermaid
flowchart TD
  A["url_launcher: app-facing package"] --> I["url_launcher_platform_interface"]
  AN["url_launcher_android"] --> I
  IO["url_launcher_ios"] --> I
  W["url_launcher_web"] --> I
  A -.->|"endorses as default"| AN
  A -.->|"endorses as default"| IO
  A -.->|"endorses as default"| W
```

1. **App-facing package**: the API apps import. It delegates to `XPlatform.instance`.
2. **Platform interface package**: an abstract class extending `PlatformInterface` (from `plugin_platform_interface`) that defines the contract, plus a default method-channel implementation. Implementations must `extend` it, not `implement` it, which the token check enforces so new methods can be added with default bodies without breaking implementers.
3. **Platform implementation packages**: one per platform, each registering itself as `XPlatform.instance`. An app-facing package **endorses** implementations with `default_package` so apps get them automatically; a third party can publish an implementation for another platform (for example Linux) without touching the original.

### Version solving

`pub get` runs a **version solver** (PubGrub) that picks one version of every package satisfying all constraints in the graph. Dart allows only **one version of each package** in an app. That is the root of every conflict: if package A needs `http: ^0.13.0` and package B needs `http: ^1.2.0`, there is no solution, and pub reports which constraints clash.

**Constraint syntax:**

| Constraint | Means |
| --- | --- |
| `^1.4.2` | `>=1.4.2 <2.0.0` |
| `^0.4.2` | `>=0.4.2 <0.5.0` (pre-1.0, the minor version is the breaking one) |
| `'>=1.4.0 <3.0.0'` | Explicit range, used when you verified two majors work |
| `any` | Anything; never use in a published package |
| `1.4.2` | Exactly one version; avoid in libraries |

**Semantic versioning** in pub: major for breaking changes, minor for new features, patch for fixes. Pre-1.0 packages shift that down one level, which is why `^0.x` is narrow.

### The lockfile

`pubspec.lock` records the exact resolved version and content hash of every package. Only the **root** package's lockfile is used; when your package is a dependency of someone else, its lockfile is ignored and their solver decides.

- **Apps**: always commit it. It makes builds reproducible on every machine and in CI.
- **Packages**: committing it is fine and makes your CI reproducible, but your users will resolve different versions, so CI should also test against the newest versions (`pub upgrade`) and the lowest allowed ones (`dart pub downgrade`).

### Overrides and dev dependencies

- **`dev_dependencies`** are only used when the package is the root: test frameworks, `build_runner`, linters, mocks. They never reach users of your package or the app binary.
- **`dependency_overrides`** force a version (or a path or git source) regardless of constraints. They only apply in the root package and are ignored for dependents. They are a temporary escape hatch: they silence the solver, so you can ship a combination that nobody tested.

### Workspaces and monorepos

Since Dart 3.6, **pub workspaces** let a root `pubspec.yaml` list member packages. All members are solved together into one shared `pubspec.lock` and one `.dart_tool/package_config.json`, so the IDE analyses everything once and versions cannot drift between packages. **Melos** adds task orchestration on top: running scripts across packages, filtering by changed packages, versioning and publishing. Melos 7 and later read their configuration from the root `pubspec.yaml` and build on pub workspaces instead of managing path overrides themselves.

### Native dependency managers

- **iOS**: plugins ship a `Package.swift` for **Swift Package Manager**, which has been Flutter's default for iOS and macOS since 3.44. Flutter falls back to CocoaPods for plugins without SwiftPM support, but CocoaPods trunk became read-only on 2 December 2026, so vendors can no longer publish new pod versions there. Plugin authors should ship `Package.swift` and keep a podspec only for compatibility.
- **Android**: Gradle with the Kotlin DSL (`build.gradle.kts`) is the default for new projects. Newer Android Gradle Plugin versions include built-in Kotlin support, so plugins no longer need to apply the separate Kotlin Android Gradle plugin. Google Play requires 16 KB page size support, which matters for any plugin that ships native `.so` libraries.

## Code examples

### A healthy app pubspec

```yaml
name: rides_app
description: Rider app.
publish_to: none # Apps are never published; disables accidental pub publish

version: 4.12.0+4120 # build name + build number

environment:
  sdk: ^3.14.0
  flutter: '>=3.50.0' # Fail fast on older toolchains

dependencies:
  flutter:
    sdk: flutter
  go_router: ^18.0.0      # Illustrative; pin to the major you have tested
  flutter_riverpod: ^3.0.0
  http: ^1.2.0
  # Internal packages resolved from the workspace or a private registry
  rides_design_system:
    path: ../packages/design_system

dev_dependencies:
  flutter_test:
    sdk: flutter
  mocktail: ^1.0.0
  very_good_analysis: ^9.0.0 # Illustrative; lints change with majors
  build_runner: ^2.4.0

# Temporary. Link the issue and remove by a date.
# dependency_overrides:
#   intl: 0.20.2   # https://tracker.example.com/MOB-1234
```

Version numbers in this example are illustrative; check pub.dev for current majors.

### A plugin pubspec, including a federated endorsement

```yaml
name: ride_sensors
description: Device motion and barometer readings for trip quality scoring.
version: 2.1.0
repository: https://github.com/example/ride_sensors

environment:
  sdk: ^3.14.0
  flutter: '>=3.50.0'

dependencies:
  flutter:
    sdk: flutter
  ride_sensors_platform_interface: ^2.0.0
  ride_sensors_android: ^2.0.0
  ride_sensors_ios: ^2.0.0

flutter:
  plugin:
    platforms:
      android:
        default_package: ride_sensors_android # Endorsed implementation
      ios:
        default_package: ride_sensors_ios
```

### A platform interface

```dart
import 'package:plugin_platform_interface/plugin_platform_interface.dart';

import 'method_channel_ride_sensors.dart';

abstract class RideSensorsPlatform extends PlatformInterface {
  RideSensorsPlatform() : super(token: _token);

  static final Object _token = Object();
  static RideSensorsPlatform _instance = MethodChannelRideSensors();

  static RideSensorsPlatform get instance => _instance;

  /// Implementations call this in their registerWith().
  static set instance(RideSensorsPlatform instance) {
    // Throws if the implementation used `implements` instead of `extends`.
    PlatformInterface.verifyToken(instance, _token);
    _instance = instance;
  }

  Stream<double> pressureHpa() => throw UnimplementedError('pressureHpa() not implemented.');

  // Added in 2.1.0 with a default body: existing implementations keep compiling.
  Future<bool> isBarometerAvailable() async => false;
}
```

### Workspace root with melos scripts

```yaml
# pubspec.yaml at the repository root
name: rides_workspace
publish_to: none

environment:
  sdk: ^3.14.0

workspace:
  - apps/rider
  - apps/driver
  - packages/design_system
  - packages/networking
  - packages/ride_sensors

dev_dependencies:
  melos: ^8.0.0

melos:
  scripts:
    analyze:
      exec:
        command: dart analyze --fatal-infos
        concurrency: 4
    test:changed:
      # Only packages changed since main, plus packages that depend on them.
      exec:
        command: flutter test
        concurrency: 4
      packageFilters:
        diff: origin/main
        includeDependents: true
        dirExists: test
```

Each member's pubspec adds `resolution: workspace` and keeps its own dependencies. Melos 7 wrote these scripts with the command in `run` and only the options in `exec`, so check the docs for your version.

### Upgrade routine

```bash
# 1. See what is behind and what is blocked
flutter pub outdated

# 2. Upgrade within constraints, then try major bumps on a branch
flutter pub upgrade
flutter pub upgrade --major-versions

# 3. Apply automated fixes for deprecated APIs
dart fix --dry-run
dart fix --apply

# 4. Inspect why a transitive version was chosen
flutter pub deps --style=tree

# 5. Package authors: verify the lowest allowed versions still work
dart pub downgrade && flutter test
```

## Pitfalls and interview traps

> [!TRAP]
> "I'll just add a `dependency_overrides` to fix the conflict." Overrides tell the solver to ignore constraints, so you ship a combination nobody tested, and it only works in your root package, so a library that relies on one is broken for its users. Use it as a short-lived workaround with a ticket and an expiry date, never as the solution.

> [!TRAP]
> "Pre-1.0 caret works like post-1.0." `^0.8.1` allows only `0.8.x`. Many popular packages stayed at 0.x for years, and a bump from `0.8` to `0.9` is a breaking change by pub's rules.

> [!WARNING]
> Adding a plugin adds native code, permissions and binary size to your app on every platform it supports. A "simple" analytics plugin can pull a full native SDK, increase app size by megabytes, and add privacy manifest entries you must declare. Read the native side before approving it.

> [!TRAP]
> "Likes and popularity mean a package is safe." They mean it is well known. Check the verified publisher, last release date, open issues on recent Flutter versions, platform support, license compatibility, transitive dependencies, and whether the native code is something you would be comfortable maintaining yourself if the author disappears.

> [!WARNING]
> Running `flutter upgrade` on the main branch on a Friday is how teams lose a week. Upgrade Flutter on a branch, pin the version for the whole team (an `environment.flutter` constraint plus a tool like FVM or a CI-enforced version file), and roll the upgrade into a release train like any other change.

## Interview questions

### Q1. What is the difference between a package and a plugin?

A plain **package** contains only Dart code and adds no native code. It may depend on Flutter; if it does not, it also runs in command-line and server apps. A **plugin** is a package that also contains platform-specific native code (Kotlin, Swift, C++, JS) and declares its platforms in `pubspec.yaml`, so the Flutter tool registers it with the engine through `GeneratedPluginRegistrant`. In between sits the **FFI package**: C/C++ sources that a build hook compiles per platform and Dart calls through `dart:ffi`, with no registration. The practical difference: plugins affect native builds, app size, permissions and upgrade risk, so they deserve more review than a pure Dart package.

### Q2. Explain federated plugins and why they exist.

A federated plugin splits one plugin into an **app-facing package**, a **platform interface package** and one **implementation package per platform**. The app-facing package forwards calls to `Platform.instance`, implementations register themselves as that instance, and the app-facing package endorses defaults through `default_package`. This exists so platforms can be developed and released independently, owned by different teams, and extended by third parties: someone can add Linux support without forking the original. The platform interface uses `PlatformInterface.verifyToken` to force implementations to `extend` the base class, so adding a method with a default body is a non-breaking change. The rule for maintainers is to avoid breaking changes in the platform interface, because every implementation would need a coordinated major release.

### Q3. How do you create a plugin today, and what changed on iOS?

`flutter create -t plugin --org com.example --platforms=android,ios my_plugin` generates the Dart API, a Kotlin plugin class, a Swift plugin class and an example app. For C/C++ code, `-t package_ffi`, which replaces the deprecated `plugin_ffi` template. On iOS the important change is **Swift Package Manager**: since Flutter 3.44 SwiftPM is the default for iOS and macOS, and a plugin should ship a `Package.swift` with its sources under `ios/<plugin_name>/Sources/<plugin_name>/`. Flutter still falls back to CocoaPods for plugins that lack SwiftPM support, but CocoaPods trunk stopped accepting new pod versions in December 2026, so a plugin that depends on a vendor pod can no longer receive updates through trunk. I would ship SwiftPM first and keep the podspec only as a compatibility path.

### Q4. Walk through pubspec version constraints and semantic versioning.

The **caret** `^1.4.2` means compatible with 1.4.2: at least 1.4.2 and below 2.0.0. For 0.x versions the caret is narrower: `^0.4.2` means below 0.5.0, because before 1.0 the minor number signals breaking changes. Explicit ranges like `'>=1.4.0 <3.0.0'` are fine when you have tested across two majors. Exact pins belong only in apps when you have a specific reason. In a published package, use the widest range you actually support, because tight constraints in libraries cause conflicts for everyone downstream. The SDK itself is constrained in `environment`: `sdk: ^3.14.0` and optionally `flutter: '>=3.50.0'`.

### Q5. Should pubspec.lock be committed?

For **apps, always**: it guarantees the same versions on every developer machine and in CI, and makes a build reproducible months later. For **packages**, the lockfile is ignored by consumers, so committing it only affects your own CI. Committing it is reasonable for reproducibility, but you must also test the extremes your users can get: the newest versions after `pub upgrade` and the oldest allowed after `dart pub downgrade`. A package whose minimum constraints are wrong breaks users who happen to resolve old versions.

### Q6. Two packages need incompatible versions of the same dependency. How do you resolve it?

First read the solver's message; it names the exact chain of constraints. Then, in order of preference: upgrade the package with the old constraint, since a newer release often widened it; check if the other package has an older release compatible with yours; open an issue or PR upstream to widen the constraint after testing; fork temporarily and depend on a git ref or path with a clear owner; and only then use `dependency_overrides`, with a ticket and an expiry, plus tests covering the overridden path. Dart cannot load two versions of a package in one app, so "use both" is not an option. Long-term, conflicts are a signal to reduce dependencies on unmaintained packages.

### Q7. What are the risks of dependency_overrides?

It disables version solving for that package, so you can ship versions that violate a dependency's declared constraints, which nobody has tested together. It applies only in the root package, so in a library it does nothing for consumers and hides breakage. It is easy to forget, so an override added for one bug can block upgrades for a year. And a path or git override in an app can make builds non-reproducible if the source moves. I allow it only with a comment linking an issue and a removal date, and CI flags any override older than a set age.

### Q8. How do you evaluate a third-party package before adding it?

I look at: **maintenance** (recent releases, issues answered, support for current Flutter and Dart), **publisher** (verified publisher, ideally a known company or the Flutter team), **pub points** (static analysis, docs, platform support, up-to-date dependencies), **platform coverage** (does it support every platform we ship), **native footprint** (what native SDKs it pulls, binary size, permissions, privacy manifest entries), **license** (compatible with commercial use), **transitive dependencies** (does it drag in ten more packages), **API quality and testability**, and **exit cost** (how hard to replace or fork). For anything on a critical path like auth, payments or storage, I also read the source. Likes and downloads tell you it is popular, not that it is good.

### Q9. How do you structure a Flutter monorepo?

Apps in `apps/`, shared code in `packages/` split by responsibility: design system, networking, analytics, feature packages, and platform plugins. A root `pubspec.yaml` declares a **pub workspace** listing every member, and each member uses `resolution: workspace`. The whole repo resolves to one lockfile, so every package uses the same version of `http` or `riverpod`, and the IDE analyses everything with one analysis context. **Melos** on top runs scripts across packages, filters to changed packages and their dependents for CI, and handles versioning and changelogs for packages we publish. Dependency direction is enforced: feature packages cannot import each other, only shared lower layers.

> [!SENIOR]
> In a large monorepo the dependency graph is architecture. Enforce layering with lint rules or a simple CI script that checks imports, give each package an owner in CODEOWNERS, keep a small approved list for third-party plugins with a named owner each, and budget binary size and native SDK count per release. The upgrade cadence matters too: a team that upgrades Flutter every stable release in a small, scheduled PR spends far less than one that jumps three versions under pressure.

### Q10. What changed in Android builds that plugin authors should know?

New projects use the **Kotlin DSL** (`settings.gradle.kts`, `build.gradle.kts`) with the declarative `plugins {}` block, and Flutter's Gradle plugin is applied there rather than through the old imperative `apply from`. Newer Android Gradle Plugin versions ship **built-in Kotlin support**, so plugin builds should not apply the separate Kotlin Android plugin. Java 17 is the minimum. Google Play requires **16 KB page size** support, so any plugin shipping native `.so` files must be built with a recent NDK and aligned correctly. And `compileSdk`, `minSdk` and the Kotlin JVM target should follow what Flutter's template uses, otherwise apps hit confusing JVM target mismatch errors.

### Q11. How do you upgrade Flutter safely in a large app?

On a branch, never on main directly. Read the release notes and breaking changes list first. Run `flutter upgrade` (or bump the pinned version), then `flutter pub outdated` and `flutter pub upgrade --major-versions` for packages that need new majors. Run `dart fix --apply` to apply automated migrations; for this release, that includes migrating to the standalone `material_ui` and `cupertino_ui` packages (`--code=migrate_design_widgets`). Then analyze, run all tests including goldens (rendering changes often move pixels), build both platforms in release mode, and smoke test on real devices with a profile build to catch performance regressions. Pin the version for the team and CI, and ship the upgrade in a normal release train with a staged rollout. Dart 3.14 also adds `dart migrate` for SDK-level migrations, which helps on larger language upgrades.

### Q12. A plugin you depend on is abandoned. What do you do?

Assess first: is it actually broken, or just quiet? If it works on current Flutter and has no security issues, it can stay while I plan. If not, options in order: find a maintained alternative or an official package; fork it into the organisation, publish privately or depend via git, and assign an owner; or replace it with a thin internal plugin, often easier now with Pigeon or FFIgen/JNIgen, which can call the native SDK directly with less hand-written code. I also wrap the dependency behind an internal interface from the start, so swapping implementations later touches one package rather than the whole app.

## Recap

- Packages are Dart only; plugins add native code and need extra review for size, permissions and upgrade risk.
- Federated plugins split app-facing API, platform interface and per-platform implementations; implementations must `extend` the interface.
- Pub resolves one version per package; `^0.x` is narrower than `^1.x`.
- Commit `pubspec.lock` for apps; for packages, also test newest and oldest allowed versions.
- `dependency_overrides` is a temporary escape hatch, root-only, with a ticket and expiry.
- Evaluate packages on maintenance, publisher, platform support, native footprint, license and exit cost.
- Pub workspaces (Dart 3.6+) give monorepos one lockfile; melos adds scripts and changed-package filtering.
- SwiftPM is the default for iOS plugins since 3.44; CocoaPods trunk is read-only since December 2026.
- Android uses the Kotlin DSL, AGP built-in Kotlin, Java 17 and 16 KB page sizes.
- Upgrade Flutter on a branch, run `dart fix`, test goldens and release builds, then ship through a normal release train.
