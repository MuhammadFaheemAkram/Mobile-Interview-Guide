---
title: Expo vs Bare, CNG & Config Plugins
summary: What Expo actually is, Expo Go versus development builds, Continuous Native Generation with prebuild, writing and testing config plugins, when hand-maintained native projects still make sense, and why "ejecting" is an outdated idea.
level: advanced
tags: [react-native, expo, cng, prebuild, config-plugins, development-builds, expo-go, eas, brownfield]
checked: 2026-12-23
---

## Overview

The React Native documentation recommends starting new apps with a **framework**, and in practice that means **Expo**. Interviewers still ask "Expo or bare?" because the question tests whether you know what Expo is in 2026, which is very different from what it was in 2019.

Expo today is several separable things:

| Piece | What it is | Can you use it without the rest? |
| --- | --- | --- |
| **Expo SDK** | Versioned native libraries (`expo-camera`, `expo-image`, `expo-sqlite`, `expo-notifications` and many more) built with the Expo Modules API | Yes, in any React Native app |
| **Expo CLI** | `npx expo start`, `run:ios`, `run:android`, `prebuild`, `export`, `install` | Yes |
| **Expo Router** | File-based navigation on top of React Navigation (covered in its own topic) | Yes |
| **Continuous Native Generation (CNG)** | Generating the `ios` and `android` folders from configuration with `npx expo prebuild` | Optional, even inside Expo projects |
| **Expo Go** | A store app with a fixed set of native modules that loads your JavaScript | For learning and prototypes |
| **Development builds** | Your own app binary with `expo-dev-client`, all your native code, and Expo's dev tools | Yes |
| **EAS** | Hosted services: Build, Submit, Update, Workflows | Yes, also for non-Expo React Native apps |

So "bare React Native" no longer means "not Expo". The real question is: **do you maintain the `ios` and `android` folders by hand, or do you generate them?** That is the CNG question, and the answer is a trade-off between upgrade cost and native freedom.

Versions to anchor on: **Expo SDK 58** (October 2026) ships React Native 0.88; **SDK 59** is in beta on React Native 0.89.1 with a stable release expected in early January 2027. New SDK 59 projects default to Swift Package Manager on iOS.

> [!NOTE]
> **Coming from Flutter or iOS:** CNG treats `ios/` and `android/` the way Flutter treats generated plugin registrants, or the way XcodeGen and Tuist treat an `.xcodeproj`: as **build output** from a declarative description, not as source you edit. Config plugins are the hooks that customise generation, similar to XcodeGen templates or a Gradle plugin that edits the manifest at build time.

> [!NOTE]
> **New names:** by November 2026 Expo had renamed its services. EAS is now Expo Services, and EAS Build, Submit, Update and Workflows are Expo Build, Expo Submit, Expo Update and Expo Workflows. The `eas` commands, `eas-cli`, `eas.json` and the `EAS_` variables keep their names. This guide mostly uses the older names, because most teams and interviewers still say them.

## How it works under the hood

### Expo Go

Expo Go is an app in the App Store and Google Play that contains React Native, Hermes and the native code of the Expo SDK modules for **one SDK version**. When you scan the QR code from `npx expo start`, it downloads your JavaScript bundle from Metro and runs it against those built-in native modules.

That design explains every limitation:

- **No custom native code.** Your Swift or Kotlin modules, and any third-party library with native code that is not part of the Expo SDK, do not exist in the Expo Go binary. Calls fail with "native module not found".
- **No config plugins and no native configuration.** Expo Go was built once by Expo, so your bundle identifier, permissions strings, entitlements, URL schemes for your own domain and app icon are not applied.
- **One SDK at a time from the stores.** The store version supports only the latest SDK. When SDK 58 shipped, the new Expo Go supported only SDK 58; for SDK 59, Expo Go is available through the CLI for Android devices, emulators and iOS simulators, and through `eas go` for iOS devices, until the store versions move to SDK 59 in early January 2027.
- **Some platform features are unavailable.** For example, remote push notifications on Android have not worked in Expo Go since SDK 53; you need a development build to test them.

Expo Go is excellent for a first day, workshops and pure-JavaScript prototypes. No production team should treat it as their development environment.

### Development builds

A **development build** is your real app, compiled with **`expo-dev-client`**. It contains every native module you installed and every native setting from your config, plus a launcher to pick a Metro server or a published update, a dev menu and network inspection. Think of it as "your own Expo Go".

You rebuild it only when native inputs change:

- installing, removing or updating a library that contains native code;
- changing native configuration in the app config or config plugins;
- upgrading the Expo SDK.

Everything else (JavaScript, TypeScript, assets loaded by Metro) is picked up by Fast Refresh from `npx expo start`. A team usually builds a development build once per native change, shares it internally (EAS internal distribution or a simulator build artefact), and works in JavaScript for days. A **fingerprint** of native inputs (`@expo/fingerprint`) can tell CI and developers whether the build they have is still compatible.

You can build one locally (`npx expo run:ios`, which needs Xcode) or in the cloud (`eas build --profile development`).

### Continuous Native Generation

With CNG, the native projects are **generated when needed and not committed**:

```mermaid
flowchart LR
  T["Template for the Expo SDK version"] --> P["npx expo prebuild"]
  C["App config: app.json or app.config.ts"] --> P
  D["package.json dependencies, autolinked"] --> P
  G["Config plugins, in order"] --> P
  P --> N["Generated ios and android folders"]
  N --> B["Xcode and Gradle builds"]
```

`npx expo prebuild`:

1. Starts from a **template** matching the project's SDK version (based on `expo-template-bare-minimum`).
2. Applies the **app config**: name, bundle identifier and package name, version, icons, splash, permissions, schemes, platform-specific keys.
3. Applies **config plugins**: Expo's own, those shipped by libraries you installed, and your local ones. Their **mods** edit `Info.plist`, entitlements, the Xcode project, `AndroidManifest.xml`, Gradle files and so on.
4. Writes the `ios` and `android` folders, and installs dependencies if they changed. It also rewrites `package.json` scripts from `expo start --ios` to `expo run:ios`.

New projects list `ios` and `android` in `.gitignore`. In CI, EAS Build runs prebuild only when those folders are absent, so a project that committed them is built as-is.

Two run modes matter:

- **`npx expo prebuild`** deletes the native folders and regenerates them from scratch. This is the reproducible mode and the one to use after upgrades and plugin changes. It has been the default since SDK 57; before that you had to pass `--clean`, which the CLI still accepts.
- **`npx expo prebuild --no-clean`** layers changes onto existing folders. It is faster but can differ from a clean run, because some plugins (especially dangerous mods) are not idempotent: running them twice inserts their change twice.

The benefits of CNG all come from one property: **the native projects are reproducible from a small, reviewable description**.

- **Upgrades** become dependency bumps plus regeneration, instead of hand-merging a native template diff into a customised Xcode project.
- **Library installation** includes its native setup through the library's config plugin, so "add these 12 lines to `AppDelegate`" disappears.
- **White-label and multi-variant apps** generate different native projects from one codebase by reading environment variables in `app.config.ts`.
- **Review** is easier: a pull request changes a config line or a plugin, not 400 lines of `project.pbxproj`.

The costs: every native change must be expressible in config or a plugin, debugging a plugin is a new skill, and quick native experiments are slower than editing Xcode directly.

### Config plugins

A **config plugin** is a synchronous JavaScript function that takes the Expo config and returns a modified one. Plugins are listed in the `plugins` array of the app config, optionally with options:

```json
{
  "expo": {
    "plugins": [
      "expo-camera",
      ["expo-build-properties", { "android": { "minSdkVersion": 26 } }],
      ["./plugins/withAndroidQueries", { "packages": ["com.whatsapp"] }]
    ]
  }
}
```

Most plugins do two kinds of work:

1. **Change the config itself** (add a permission string, a scheme, an entitlement key in the config object). This runs whenever the config is evaluated.
2. **Register mods.** A **mod** is an asynchronous modifier for one native file type, run only during prebuild's sync phase. You never write mods directly; you call **mod plugin functions** that register them safely.

| Platform | Mod plugin function | Edits |
| --- | --- | --- |
| iOS | `withInfoPlist` | `Info.plist` as an object |
| iOS | `withEntitlementsPlist` | The `.entitlements` file |
| iOS | `withXcodeProject` | The Xcode project (targets, build settings, files) |
| iOS | `withAppDelegate` | `AppDelegate` source as a string |
| iOS | `withPodfile`, `withPodfileProperties` | `Podfile` as a string, `Podfile.properties.json` (CocoaPods projects only) |
| Android | `withAndroidManifest` | `AndroidManifest.xml` as a parsed object |
| Android | `withStringsXml`, `withAndroidColors`, `withAndroidStyles` | Resource XML files |
| Android | `withAppBuildGradle`, `withProjectBuildGradle`, `withSettingsGradle` | Gradle files as strings |
| Android | `withGradleProperties` | `gradle.properties` as key-value items |
| Android | `withMainActivity`, `withMainApplication` | Kotlin or Java source as a string |
| Both | `withDangerousMod` | Any file, with raw file system access |

The naming convention is `with<Feature>`, the plugin type is `ConfigPlugin<Options>` from `expo/config-plugins`, and libraries expose their plugin from an `app.plugin.js` file at the package root so that `"plugins": ["library-name"]` finds it.

Typed mods (plist objects, parsed manifests, Gradle properties) are safer than string edits: they are easy to make idempotent ("set this key") and survive template changes. String mods on source files and Gradle scripts are fragile, and **dangerous mods** are an escape hatch: they run before other mods, are rarely idempotent, and must be retested on every SDK upgrade. Use them only when no typed mod exists, and guard every insertion with a "has this already been applied?" check.

> [!WARNING]
> With Swift Package Manager becoming the default for new SDK 59 iOS projects (`ios.useCocoaPods: false`), plugins that edit the `Podfile` have no effect, and Podfile-based options such as `ios.useFrameworks` are ignored with a warning. Plugins that add native iOS dependencies need a SwiftPM path, for example `expo-build-properties`' new `ios.swiftPackages` option. Audit your plugins before switching.

### Native code without leaving CNG

A common misconception is that custom native code forces you out of CNG. It does not:

- **Local Expo modules** (`npx create-expo-module --local`) live in a `modules/` folder outside `ios/` and `android/`, are autolinked, and survive regeneration. The Expo Modules API and its 2.0 beta are covered in the Expo Modules API and Nitro topic.
- **Turbo Native Modules** can also live in a local package that autolinking picks up.
- **Native files that must sit in the app target** (an extension, a resource, an SDK's settings file) can be copied in by a config plugin. The app's privacy manifest needs no plugin: it is the `ios.privacyManifests` field of the app config.

What genuinely conflicts with CNG is hand-editing generated files and expecting the edits to stay.

### Bare, or "native projects you maintain"

Not using CNG means committing `ios/` and `android/` and editing them directly, like any native app. It makes sense when:

- **Brownfield**: React Native is embedded in an existing native app. CNG is explicitly not designed for that; the native app is the source of truth (covered in the Brownfield Integration topic).
- **Deep native customisation** that would need many large, fragile string or dangerous mods: custom build phases, unusual Gradle setups, heavily customised app delegates, several extensions with shared code.
- **A native-first team** that owns the native projects and is comfortable merging upgrade diffs.

You still use the rest of Expo there: Expo modules (`npx install-expo-modules` adds support to a Community CLI app), `expo-dev-client`, Expo Router, EAS Build and EAS Update. Upgrades use the native template diff (the Upgrade Helper for React Native, the native project upgrade helper for Expo), which is exactly the cost CNG removes.

You can also move in both directions. Stopping CNG means running prebuild one last time, committing the folders and editing them from then on. Adopting CNG in an existing app means moving each native customisation into config or a plugin, regenerating with `--clean`, and diffing until the generated project matches.

### "Ejecting" is gone

Older articles say you "eject" from Expo to add native code and can never go back. That was true of the old managed workflow, where the only native runtime was Expo Go. The `expo eject` command was replaced by prebuild years ago, and today:

- native code is added through development builds, with or without CNG;
- leaving CNG is just committing generated folders, and returning is possible;
- the SDK, Router, CLI and EAS work in both modes.

In an interview, "we ejected" is a signal of outdated knowledge. "We stopped using CNG because our iOS target had three extensions with shared Swift code and our plugins became dangerous mods" is a signal of judgement.

## Code examples

### A dynamic app config for environments

```typescript
// app.config.ts
import 'tsx/cjs'; // dev dependency `tsx`: lets this file import local TypeScript config plugins
import type { ConfigContext, ExpoConfig } from 'expo/config';
import withAndroidQueries from './plugins/withAndroidQueries';

type Variant = 'development' | 'staging' | 'production';
const variant = (process.env.APP_VARIANT ?? 'development') as Variant;

const ids: Record<Variant, { name: string; bundle: string }> = {
  development: { name: 'Rides Dev', bundle: 'com.acme.rides.dev' },
  staging: { name: 'Rides Beta', bundle: 'com.acme.rides.staging' },
  production: { name: 'Rides', bundle: 'com.acme.rides' },
};

export default ({ config }: ConfigContext): ExpoConfig => {
  const expoConfig: ExpoConfig = {
    ...config,
    name: ids[variant].name,
    slug: 'rides',
    scheme: variant === 'production' ? 'rides' : `rides-${variant}`,
    version: '4.12.0',
    ios: {
      bundleIdentifier: ids[variant].bundle,
      infoPlist: {
        NSLocationWhenInUseUsageDescription: 'Your location is used to find nearby drivers.',
      },
    },
    android: {
      package: ids[variant].bundle,
      permissions: ['ACCESS_FINE_LOCATION'],
    },
    plugins: [
      'expo-router',
      ['expo-build-properties', { android: { minSdkVersion: 26 } }],
    ],
    extra: { variant },
  };
  // Plugins can also be applied in code, which keeps their options typed.
  return withAndroidQueries(expoConfig, { packages: ['com.whatsapp', 'com.google.android.apps.maps'] });
};
```

Each variant gets its own bundle identifier, so all three can be installed side by side, and the same codebase generates three different native projects.

### A typed Android plugin

```typescript
// plugins/withAndroidQueries.ts
// Android 11+ hides other apps unless the manifest declares them in <queries>.
import { type ConfigPlugin, withAndroidManifest } from 'expo/config-plugins';

type Options = { packages: string[] };

const withAndroidQueries: ConfigPlugin<Options> = (config, { packages }) => {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error('withAndroidQueries: "packages" must be a non-empty array');
  }

  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    const queries = (manifest.queries ??= [{}]);
    const entry = queries[0];
    const existing = new Set((entry.package ?? []).map((p) => p.$['android:name']));

    for (const name of packages) {
      // Idempotent: never add the same package twice, even with --no-clean.
      if (!existing.has(name)) {
        entry.package = [...(entry.package ?? []), { $: { 'android:name': name } }];
        existing.add(name);
      }
    }
    return cfg;
  });
};

export default withAndroidQueries;
```

### A typed iOS plugin plus metadata on Android

```typescript
// plugins/withMapsSdk.ts
import {
  AndroidConfig,
  type ConfigPlugin,
  createRunOncePlugin,
  withAndroidManifest,
  withInfoPlist,
} from 'expo/config-plugins';

type Options = { iosApiKeyEnv: string; androidApiKeyEnv: string };

const withMapsSdk: ConfigPlugin<Options> = (config, options) => {
  const iosKey = process.env[options.iosApiKeyEnv];
  const androidKey = process.env[options.androidApiKeyEnv];
  if (!iosKey || !androidKey) {
    // Fail loudly instead of producing an app that crashes on the map screen. This line runs whenever the
    // config is evaluated, also for `expo start`; put the check inside a mod to run it only in prebuild.
    throw new Error('withMapsSdk: map API keys are missing from the environment');
  }

  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.MapsApiKey = iosKey; // a plain key-value set is naturally idempotent
    return cfg;
  });

  config = withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      'com.google.android.geo.API_KEY',
      androidKey,
    );
    return cfg;
  });

  return config;
};

// Applying it twice (for example once from a library and once locally) has no extra effect.
export default createRunOncePlugin(withMapsSdk, 'with-maps-sdk', '1.0.0');
```

### A guarded dangerous mod

```typescript
// plugins/withSdkSettingsFile.ts
// Copies a file into the iOS project folder. Prefer typed mods; this is the escape hatch.
import fs from 'node:fs';
import path from 'node:path';
import { type ConfigPlugin, withDangerousMod } from 'expo/config-plugins';

const withSdkSettingsFile: ConfigPlugin<{ source: string }> = (config, { source }) =>
  withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const projectRoot = cfg.modRequest.projectRoot;
      const iosRoot = cfg.modRequest.platformProjectRoot;
      const from = path.join(projectRoot, source);
      const to = path.join(iosRoot, cfg.modRequest.projectName ?? 'App', 'AcmeSdk-Info.plist');

      if (!fs.existsSync(from)) {
        throw new Error(`withSdkSettingsFile: ${from} does not exist`);
      }
      // Overwriting the same path is idempotent; appending to files is not.
      await fs.promises.copyFile(from, to);
      return cfg;
    },
  ]);

export default withSdkSettingsFile;
```

Copying the file is only half the job: a file that the build needs must also be added to the Xcode project, which is a `withXcodeProject` change. This is the kind of detail that makes teams wrap such plugins in tests.

### Development and production profiles in `eas.json`

```json
{
  "cli": { "appVersionSource": "remote" },
  "build": {
    "development": {
      "developmentClient": true,
      "distribution": "internal",
      "env": { "APP_VARIANT": "development" }
    },
    "staging": {
      "distribution": "internal",
      "channel": "staging",
      "env": { "APP_VARIANT": "staging" }
    },
    "production": {
      "channel": "production",
      "autoIncrement": true,
      "env": { "APP_VARIANT": "production" }
    }
  }
}
```

### Checking what a plugin generates

```bash
# Print the fully evaluated config, including what plugins added to it.
npx expo config --type public

# Show the config with the results of mods evaluated, without writing native folders.
npx expo config --type introspect

# Regenerate from scratch without installing pods or packages, then compare a key file
# with a copy saved before the plugin change.
cp android/app/src/main/AndroidManifest.xml /tmp/AndroidManifest.before.xml
npx expo prebuild --clean --no-install
diff -u /tmp/AndroidManifest.before.xml android/app/src/main/AndroidManifest.xml
```

## Pitfalls and interview traps

> [!TRAP]
> "Expo apps cannot use custom native code." That described the old managed workflow with Expo Go as the only runtime. With development builds, an Expo app can use any library and its own Swift, Kotlin or C++ modules, with or without CNG.

> [!TRAP]
> "We had to eject." There has been no eject command for years, and leaving CNG is reversible. A modern answer names the actual decision: generated versus hand-maintained native projects, and why.

> [!WARNING]
> Editing `ios/` or `android/` in a CNG project works until the next `npx expo prebuild` or the next EAS build without committed folders, and then silently disappears. Every native change must live in the app config, a config plugin or a local module.

> [!TRAP]
> "My plugin works locally but adds the entry twice in CI." Running prebuild with `--no-clean` on existing folders reapplies mods. A plugin that appends instead of "set if missing" is not idempotent. Write plugins as idempotent transforms and never pass `--no-clean` in CI.

> [!TRAP]
> "It works in Expo Go, so it will work in production." Expo Go ignores your native configuration and contains Expo's native code, not yours. Permissions text, URL schemes, entitlements, push notifications and any non-SDK native library must be tested in a development build or a release build.

> [!WARNING]
> Environment variables read in `app.config.ts` are evaluated at prebuild and build time, not at runtime. Secrets put in `extra` end up readable in the app binary. Only public configuration belongs there; secrets belong on a server (covered in the Security topic).

> [!SENIOR]
> I treat config plugins as production code: they live in a `plugins/` folder with an owner, they are written in TypeScript with typed options, they are idempotent by construction, they fail prebuild loudly on missing inputs, and a CI job runs `prebuild --clean --no-install` and snapshots the key generated files (manifest, Info.plist, entitlements) so a plugin or SDK upgrade that changes native output shows up in review.

## Interview questions

### Q1. What is Expo in 2026, and how is it different from "bare React Native"?

Expo is a framework around React Native: an SDK of native modules, a CLI, file-based routing with Expo Router, development builds, Continuous Native Generation, and hosted services under EAS. Each piece can be used on its own, including in apps created with the Community CLI.

So "bare" no longer means "without Expo". The meaningful distinction is whether you maintain the `ios` and `android` folders by hand or generate them with CNG from app config and config plugins. An Expo app can have committed, hand-edited native folders, and a Community CLI app can use Expo modules and EAS. The React Native team itself recommends starting new apps with a framework, which in practice means Expo.

### Q2. What is the difference between Expo Go and a development build?

Expo Go is a prebuilt app from the stores with React Native and the Expo SDK's native modules for one SDK version. It loads your JavaScript from Metro, so it is instant to start, but it contains none of your native code or native configuration.

A development build is your own app binary compiled with `expo-dev-client`: every native library you installed, your own modules, your bundle identifier, entitlements, permissions and plugins, plus a launcher, dev menu and inspection tools. You rebuild it only when native inputs change, and otherwise work in JavaScript with Fast Refresh. Expo Go is for learning and prototypes; development builds are how real teams develop.

### Q3. What are Expo Go's limitations, concretely?

It cannot run native code that is not part of the Expo SDK, so any third-party native library or local module is missing. It ignores native configuration and config plugins, so your permission strings, schemes, entitlements, icons and bundle identifier are not applied. The store version supports only the latest SDK, so a project on an older SDK cannot use the store app; for SDK 58 the new Expo Go supported only SDK 58, and for SDK 59 it is first available via the CLI (Android and iOS simulators) and via `eas go` for iOS devices until the stores update in January. Some features are simply unavailable, such as remote push notifications on Android since SDK 53.

The practical consequence: anything native, from push to deep links on your own domain, must be tested in a development build.

### Q4. Explain Continuous Native Generation.

CNG treats the native projects as generated build output instead of source code. You describe the app in a small set of inputs: the app config (`app.json` or `app.config.ts`), dependencies in `package.json` (which autolinking turns into native registrations), and config plugins. `npx expo prebuild` starts from the native template for your SDK version and applies those inputs to produce `ios` and `android` folders, which are not committed.

The benefits come from reproducibility: SDK upgrades become dependency bumps plus regeneration, libraries apply their own native setup through plugins, white-label variants come from one config, and pull requests change readable config instead of project files. The cost is that every native customisation must be expressible as config or a plugin.

### Q5. What does `npx expo prebuild --clean` do differently from `npx expo prebuild`?

Since SDK 57, nothing: both delete the native folders and regenerate them from the template, so the result depends only on your inputs. Before SDK 57 you needed `--clean` for that, and today you opt out with `--no-clean`. Then prebuild applies the config and plugins on top of the existing folders, which is faster but not guaranteed to produce the same output: plugins that are not idempotent, especially dangerous mods that insert text, can apply their change twice, and files removed from your config can remain.

So keep the clean default for upgrades, plugin changes and CI. Prebuild also warns about uncommitted git changes before cleaning, because in a project that commits native folders a clean run would discard manual edits.

### Q6. What is a config plugin, and what is a mod?

A config plugin is a synchronous function that receives the Expo config and returns a modified config. It can change the config object directly (for example add a permission string) and register mods. A mod is an asynchronous modifier for one native file type (`Info.plist`, entitlements, the Xcode project, `AndroidManifest.xml`, Gradle files, `MainApplication`), which runs only during prebuild's sync phase, after the template is copied and before files are written.

You register mods through mod plugin functions such as `withInfoPlist` or `withAndroidManifest`, which hand you the parsed file as `modResults` and write it back after all mods run. Plugins are listed in the `plugins` array, optionally with options, and libraries expose theirs from `app.plugin.js`.

### Q7. What makes a config plugin good or bad?

A good plugin is idempotent (applying it twice gives the same result), uses typed mods (plist objects, the parsed manifest, Gradle properties) rather than string edits, validates its options and fails prebuild with a clear message when inputs are missing, and is small and focused on one feature.

A bad plugin appends text to source files with regular expressions, uses dangerous mods when a typed mod exists, depends on the order of other plugins without saying so, silently does nothing on missing inputs, and breaks on the next SDK because it matched a line in the template that changed. I also look for plugins that read secrets from the environment and write them into the binary, which is a security issue rather than a style issue.

### Q8. What is `withDangerousMod`, and when is it acceptable?

It is a mod with raw file system access to the native project folder, for changes no typed mod covers: copying a file, editing a file type Expo has no parser for. It runs before other mods, it is rarely idempotent, and it couples you to the exact layout of the native template, so it must be retested on every SDK upgrade.

It is acceptable when there is genuinely no typed mod, the change is guarded (check whether it was already applied, check that target files exist), and the plugin has an owner and a test that snapshots the generated output. If a project accumulates many dangerous mods, that is a sign the project might be better off maintaining its native folders by hand.

### Q9. When would you not use CNG?

Brownfield apps, where React Native is embedded in an existing native app: the native app is the source of truth and CNG is not designed for it. Apps with heavy, unusual native customisation that would need many fragile string or dangerous mods: custom build phases, several app extensions sharing code, complex Gradle setups. And teams where native engineers own the native projects and prefer reviewing native code directly.

Even then I would still use Expo modules, development builds, EAS and Expo Router where they fit. The decision is only about who owns the native folders, and it can be revisited.

### Q10. A teammate says "we ejected from Expo last year". How do you respond in a design review?

I would ask what they mean in current terms, because `expo eject` was replaced by prebuild years ago. Usually it means they ran prebuild once and started committing and editing the native folders, which is the non-CNG mode. That is a valid choice, but it is reversible, and they still have access to the Expo SDK, dev client, Router and EAS.

Then I would ask why: if the reasons were "we needed a native library" or "we needed a permission string", those are solved inside CNG with development builds and plugins today, and going back to CNG would cut upgrade cost. If the reasons were brownfield or deep native customisation, the current setup is probably right.

### Q11. How do you add a custom native module in a CNG project without losing it on regeneration?

Put the native code outside `ios/` and `android/`. The usual way is a local Expo module created with `create-expo-module --local`, which lives in a `modules/` folder with its own Swift and Kotlin sources and is autolinked like a library. A Turbo Native Module in a local workspace package works the same way through autolinking. Prebuild regenerates the app projects, and autolinking wires the module back in.

If the module needs app-level native configuration (a manifest entry, an entitlement, a key in `Info.plist`), it ships a config plugin that applies it. The rule is: native code in modules, native settings in config and plugins, nothing hand-edited in generated folders.

### Q12. What is wrong with this plugin?

```typescript
import { withAppBuildGradle } from 'expo/config-plugins';

export default (config: any) =>
  withAppBuildGradle(config, (cfg) => {
    cfg.modResults.contents += `\ndependencies { implementation "com.acme:sdk:2.1.0" }\n`;
    return cfg;
  });
```

It appends to `build.gradle` unconditionally, so running prebuild with `--no-clean` adds the block again and again. It assumes the Gradle file is Groovy, not Kotlin DSL; checking `cfg.modResults.language` would catch that. It is untyped (`any` instead of `ConfigPlugin`), anonymous (no `with` name, so errors are hard to attribute), and hard-codes a version that should probably be an option. A better version checks whether the dependency line already exists before inserting, uses a typed option for the version, and, if the dependency belongs to a library, lives in that library's plugin. If the setting can be expressed through `expo-build-properties` or `withGradleProperties`, a typed mod is better still.

### Q13. How do upgrades differ between a CNG project and one with hand-maintained native folders?

With CNG, an SDK upgrade is mostly a JavaScript dependency change: run the Expo install command with the new SDK version and `--fix` to align library versions, read the changelog for breaking changes, update plugins that broke, run `expo-doctor`, then regenerate the native projects with `prebuild --clean` and build. The native template diff is applied by regeneration, not by you.

With hand-maintained folders you also have to merge the native template changes into your customised projects: new lines in `AppDelegate` or the new `SceneDelegate`, Gradle and Kotlin version bumps, build setting changes. The Upgrade Helper (or Expo's native project upgrade helper) shows the diff, and every customisation is a potential conflict. On a large app that is days of native work per React Native release, which is the main argument for CNG.

### Q14. How would you set up three app variants (dev, staging, production) installable side by side in an Expo project?

Make the app config dynamic with `app.config.ts` and read a variant from an environment variable. Each variant gets its own name, bundle identifier and package name, URL scheme, icon, and public configuration values in `extra`. Plugins can take variant-specific options. In `eas.json`, each build profile sets the variable and its update channel, and the development profile sets `developmentClient: true`.

Because the native projects are generated from the config, each variant produces a correctly configured native project with no flavours or schemes to maintain by hand. Remember that these values are fixed at build time; anything that must change without a rebuild belongs in remote config or in an OTA update.

### Q15. What should a CI pipeline check for a CNG project?

Beyond normal JavaScript checks: run `expo-doctor` to catch incompatible dependency versions, run `prebuild --clean --no-install` to make sure all plugins apply without errors, and snapshot key generated files (the manifest, `Info.plist`, entitlements, Gradle properties) so plugin or SDK changes that alter native output appear in code review. Compute a fingerprint of native inputs to decide whether a new native build is needed or whether an OTA update is compatible with existing binaries.

And at least one real native build per platform on changes to native inputs, because a plugin can produce valid-looking files that still fail to compile.

### Q16. How does Swift Package Manager change things for Expo projects in SDK 59?

New SDK 59 projects created with `create-expo-app` default to Swift Package Manager on iOS; existing and upgraded projects stay on CocoaPods unless they opt in. Prebuild uses SwiftPM when `ios.useCocoaPods` is `false`. Some Podfile-based options, such as `ios.useFrameworks`, are ignored under SwiftPM with a warning, and `expo-build-properties` adds `ios.swiftPackages` for linking your own Swift packages.

For a team that means auditing config plugins: anything using `withPodfile`, `withPodfileProperties` or a dangerous mod on the Podfile has no effect under SwiftPM and needs an alternative. Third-party libraries must support SwiftPM too. I would migrate on a branch, regenerate, compare build times and behaviour, and keep CocoaPods for a release if a critical SDK is not ready.

### Q17. Your company has a 6-year-old native app and wants to add React Native screens. Expo, CNG, or neither?

Not CNG: the native app is the source of truth, and CNG is not designed for brownfield projects. React Native is integrated into the existing Xcode and Gradle projects, typically as a separate package or framework that the native app depends on, and native engineers keep owning the app.

Expo can still help: Expo modules for capabilities such as image handling, file system or SQLite, `expo-dev-client` for a development experience in the host app, and EAS Update for shipping JavaScript fixes to the React Native part if the release process allows it. The decisions that matter more are how screens are hosted, how navigation and state cross the boundary, and who owns the React Native upgrade cadence, which are covered in the Brownfield Integration topic.

### Q18. What are the risks of CNG for a large team, and how do you mitigate them?

Three main risks. Plugin quality: plugins written quickly as string edits become fragile and break on SDK upgrades; mitigate with ownership, TypeScript, idempotency rules and generated-output snapshots in CI. Hidden native knowledge: engineers stop reading native projects and cannot debug native build failures; mitigate by having a small group own native configuration and by generating the folders locally when debugging. And third-party plugins: a library's plugin may change native output on a minor version; mitigate with lockfiles, Renovate grouping and the same snapshot checks.

The upside usually wins for product apps: upgrades that used to take a week of native merging take a day, and native configuration becomes reviewable.

## Problem solving

### Problem 1: Choose the setup

For each scenario, choose Expo Go, a development build with CNG, or hand-maintained native projects, and justify it in two sentences. (a) A three-day hackathon prototype with maps and camera. (b) A new consumer app with payments SDKs, push notifications and a share extension. (c) A ride-hailing native app adding one React Native settings flow. (d) A white-label fitness app shipped to 30 gym brands.

#### Solution

- **(a) Expo Go**, possibly moving to a development build later. Expo Go contains the camera module and `react-native-maps` (but not `expo-maps`, which needs a development build), nothing native is custom, and zero build time is the priority.
- **(b) Development build with CNG.** Payments and push need native configuration and libraries, which plugins and development builds handle; the share extension can be added by a plugin or a local target template, and CNG keeps upgrades cheap for a new codebase.
- **(c) Hand-maintained native projects (brownfield).** The native app owns the build; React Native is integrated into it. Expo modules, `expo-dev-client` and EAS Update may still be used for the React Native part.
- **(d) Development builds with CNG** and a dynamic `app.config.ts`. Each brand's name, identifiers, icons, colours and keys come from per-brand config, and CI generates 30 native projects from one codebase instead of maintaining 30 flavour configurations by hand.

### Problem 2: Write an idempotent iOS plugin

The app opens other apps (WhatsApp, Google Maps) with `Linking.canOpenURL`, which on iOS requires their schemes in `LSApplicationQueriesSchemes`. Write a plugin that adds schemes from options without duplicating existing entries.

#### Solution

```typescript
// plugins/withQueriesSchemes.ts
import { type ConfigPlugin, withInfoPlist } from 'expo/config-plugins';

type Options = { schemes: string[] };

const withQueriesSchemes: ConfigPlugin<Options> = (config, { schemes }) => {
  const invalid = schemes.filter((s) => !/^[a-z][a-z0-9+.-]*$/i.test(s));
  if (invalid.length > 0) {
    throw new Error(`withQueriesSchemes: invalid schemes ${invalid.join(', ')}`);
  }

  return withInfoPlist(config, (cfg) => {
    const current = new Set<string>(
      (cfg.modResults.LSApplicationQueriesSchemes as string[] | undefined) ?? [],
    );
    for (const scheme of schemes) current.add(scheme);
    // Sorted output keeps the generated Info.plist stable across runs and machines.
    cfg.modResults.LSApplicationQueriesSchemes = [...current].sort();
    return cfg;
  });
};

export default withQueriesSchemes;
```

Points to mention: it uses a typed mod, merges into a set so repeated runs give the same result, validates input, and produces deterministic output so generated-file snapshots do not flap. Usage: `["./plugins/withQueriesSchemes", { "schemes": ["whatsapp", "comgooglemaps"] }]`. The matching Android change is the `<queries>` plugin shown in the code examples.

### Problem 3: The disappearing native fix

A developer fixed an iOS crash by changing a build setting in Xcode. The fix worked locally, passed review (the `ios/` folder was not in the diff because it is ignored) and the crash came back in the next EAS build. Explain what happened and how to prevent it.

#### Solution

The project uses CNG: `ios/` is generated and ignored by git. The developer edited the generated project locally; the change never reached the repository, and EAS Build, finding no native folders, ran prebuild and generated a project without the fix.

Fix and prevention:

1. **Move the fix into the inputs.** If it is a supported setting, set it through `expo-build-properties` or the app config; otherwise write a small `withXcodeProject` plugin that sets the build setting idempotently.
2. **Verify the generated output.** Run `npx expo prebuild --clean --no-install` and confirm the setting appears in the generated project.
3. **Make it visible in review.** Add a CI step that regenerates and snapshots key native files, so a plugin change shows its effect in the pull request.
4. **Share the rule.** Document "never edit `ios/` or `android/` in this repo" in the contributing guide, and consider a pre-commit hint when those folders change locally.

## Recap

- Expo is a framework of separable parts: SDK modules, CLI, Router, development builds, CNG and EAS. "Bare" now means hand-maintained native folders, not "no Expo".
- Expo Go is a store app with a fixed set of native modules for the latest SDK only; it cannot run your native code or apply your native configuration. Use it to learn and prototype.
- Development builds (`expo-dev-client`) are your own app with all native code plus dev tools; rebuild only when native inputs change.
- CNG generates `ios` and `android` from the SDK template, app config, autolinked dependencies and config plugins; the folders are not committed. `prebuild` recreates them from scratch (the default since SDK 57); `--no-clean` layers changes on top.
- Config plugins modify config and register mods (`withInfoPlist`, `withAndroidManifest`, Gradle and Xcode mods); write them idempotent, typed and loud on bad input. Dangerous mods are a last resort.
- Custom native code fits CNG through local modules and autolinking; only hand-edits to generated folders conflict with it.
- Hand-maintained native projects suit brownfield apps and heavy native customisation; the rest of Expo still applies.
- "Eject" is obsolete; leaving or adopting CNG is a reversible engineering decision.
- SDK 59 makes Swift Package Manager the default for new iOS projects; audit Podfile-based plugins before switching.
