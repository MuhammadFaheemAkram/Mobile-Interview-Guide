---
title: Build Configuration, Environments & Signing
summary: How a React Native app is configured for development, staging and production, where environment values really live, app variants in Expo and bare projects, release builds, iOS and Android signing, and versioning that survives CI and OTA.
level: senior
tags: [react-native, expo, eas, environments, app-variants, flavors, schemes, signing, keystore, versioning, build]
checked: 2026-12-23
---

## Overview

Every real app ships more than one build. Developers run a debug build against a local or development backend, QA installs a staging build next to production on the same phone, and the store gets a signed release build that points at production. Getting this right is unglamorous, but it is where many production incidents start: a staging API key in a store build, a release build signed with a debug keystore, two variants that cannot be installed side by side, a build number that collides on upload.

In React Native the problem has one extra layer. A native app has native configuration (Info.plist, entitlements, AndroidManifest, Gradle) and native signing. A React Native app has all of that **plus a JavaScript bundle**, which is built by Metro, compiled to Hermes bytecode in release, and may later be replaced over the air. So the same question, "which environment is this build talking to?", can be answered in three places: native config baked into the binary, values inlined into the JavaScript bundle at bundle time, and runtime config fetched from a server. Senior interviews probe whether you know which values belong where and what happens to each when you ship an OTA update.

Interviewers ask about this to check three things: that you understand build-time versus runtime configuration (and that nothing in the bundle is secret), that you can set up variants and signing in both Expo and bare React Native projects, and that you can design versioning and signing for a team where CI, not a laptop, produces every release.

> [!NOTE]
> **Coming from Flutter or iOS:** Flutter flavors plus `--dart-define` or `--dart-define-from-file` map closely to React Native variants plus `EXPO_PUBLIC_*` variables or `react-native-config`: in both cases values are compiled into the app and are public. iOS schemes, build configurations and xcconfig files still exist in a React Native app and work exactly as you know them; React Native only adds the JavaScript side and the bundling build phase.

## How it works under the hood

### Three independent axes

Teams often blur three different things. Keep them separate and most configuration questions become simple.

| Axis | Values | What it controls | Where it is decided |
| --- | --- | --- | --- |
| Build type | Debug, Release | Dev mode, Metro vs embedded bundle, Hermes bytecode, minification, debuggability | Xcode configuration, Gradle build type |
| Environment | Development, staging, production | Which backend, analytics project, feature flag key, Sentry environment | Env variables at bundle time, native config, runtime config |
| Distribution | Dev client, internal, store | Who can install it, which signing identity and profile | Signing setup, EAS `distribution`, Play track, TestFlight group |

A **staging release build distributed internally** is a perfectly normal combination: release performance and Hermes bytecode, staging backend, ad hoc or internal signing. If your setup can only produce "debug = dev, release = prod", you cannot test release behaviour against staging, which is exactly where startup, minification (R8) and bytecode issues show up.

### Debug and release builds in React Native

A **debug build** gets your JavaScript from the Metro dev server. On launch it connects, downloads the bundle over HTTP, and runs it with `__DEV__ === true`: React's development warnings, LogBox, Fast Refresh and the dev menu are active, and React Native DevTools can attach. A debug build is slow by design and must never be used to judge performance.

A **release build** embeds the bundle. During the native build, a build step runs Metro in production mode, compiles the output to **Hermes bytecode** (`.hbc`), and copies the bytecode and the assets into the app:

- On iOS, the "Bundle React Native code and images" build phase in Xcode runs the React Native bundling script for every configuration without `Debug` in its name. (A debug build for a physical iPhone also gets a development bundle, as a fallback when Metro is not reachable.)
- On Android, the React Native Gradle plugin adds a bundle task (for example `createBundleReleaseJsAndAssets`) to release variants, configured from the `react { }` block in `android/app/build.gradle`.

`__DEV__` is `false`, development-only code is removed, and the app starts without any server. Since React Native 0.84 Hermes V1 is the default engine and iOS uses precompiled core binaries by default, which makes clean iOS builds much faster. In Expo SDK 58, R8 minification is enabled by default for Android release builds, so libraries that use reflection may need keep rules: test release builds of every variant, not only debug.

```mermaid
flowchart LR
  A["Source files"] --> B["Metro bundles in production mode"]
  B --> C["Env values inlined"]
  C --> D["JS bundle"]
  D --> E["Hermes compiler"]
  E --> F["Bytecode file and assets"]
  F --> G["Copied into .app or .aab"]
  G --> H["Signed release binary"]
```

### Where configuration lives

| Kind of value | Example | Where it should live | Changes with an OTA update? |
| --- | --- | --- | --- |
| Native identity | Bundle ID, application ID, display name, icon, URL scheme, associated domains | Native config: app config in Expo, Info.plist, entitlements, Gradle and manifest in bare | No, needs a new binary |
| Native SDK keys | Maps API key in the manifest, Firebase `GoogleService-Info.plist` | Native config per variant | No |
| Public JS config | API base URL, Sentry DSN, analytics write key, feature flag client key | Bundle-time env variables (`EXPO_PUBLIC_*`, `react-native-config`) | Yes, the new bundle carries new values |
| Operational config | Kill switches, rollout percentages, minimum supported version | Remote config or feature flag service, fetched at runtime | Not needed |
| Secrets | Payment provider secret key, signing keys, service account JSON | Server side or CI secret store only, never in the app | Never in the app |

The rule a senior engineer states clearly: **anything shipped in the app is public**. The JavaScript bundle can be extracted from any IPA or APK. Hermes bytecode is not encryption: it can be disassembled, and string constants are readable. Covered in depth in the Security topic.

### How environment variables reach JavaScript

There is no real process environment in a running React Native app. `process.env.SOMETHING` only works because a build tool **replaces the expression with a string literal** while bundling.

- **Expo CLI** reads `.env` files and inlines every variable whose name starts with `EXPO_PUBLIC_` wherever the code says `process.env.EXPO_PUBLIC_NAME`. The access must be static: `process.env[name]` or destructuring `const { EXPO_PUBLIC_API_URL } = process.env` is not replaced. Variables without the prefix are available to `app.config.ts` and build tooling but not to app code.
- Since Expo SDK 58, Expo CLI sets `NODE_ENV` itself (`development` or `production`) from the command, and that decides which `.env.<mode>` file is loaded. Debug builds use development; every other build, including a custom `Staging` configuration, uses production. So "staging" must not be modelled as a `NODE_ENV` value: it is your own variable, set per build profile.
- **EAS environment variables** live on Expo's servers in the `development`, `preview` and `production` environments (custom environment names need a paid plan). Each variable has a visibility: **plain text** (visible everywhere), **sensitive** (masked in build and workflow logs, readable in the CLI) or **secret** (never readable outside EAS servers, for tokens a build job needs, such as a private npm token). A build profile picks its environment with the `environment` key, `eas update --environment production` uses the same set for updates, and `eas env:pull` writes non-secret values into a local file (`.env.local` by default).
- **Bare React Native** projects often use `react-native-config`, which reads a `.env` file at native build time and exposes the values to JavaScript, to Gradle (`resValue`, `buildConfigField`) and to Info.plist. Which file is used is selected per flavor or per scheme.

> [!WARNING]
> "Secret" visibility protects a value inside the build machine. The moment build code inlines it into the bundle (for example by naming it `EXPO_PUBLIC_STRIPE_SECRET`), it is in every copy of the app. Visibility is about who can read the variable on EAS, not about the app.

### App variants

To install development, preview and production builds on the same device, each variant needs its own **bundle identifier** on iOS and **application ID** on Android, and usually its own name and icon so testers can tell them apart. Anything tied to the identifier must also be per variant: push notification certificates and topics, Firebase apps, associated domains, Google sign-in client IDs, keychain access groups.

**In Expo with Continuous Native Generation**, the native projects are generated from `app.config.ts`, so variants are just code: read a variable such as `APP_VARIANT` set by the EAS build profile, and return a different `ios.bundleIdentifier`, `android.package`, `name` and icon. Because the identifiers change per variant, the fingerprint's `relaxed` preset (which ignores the bundle identifier, package name and icons) exists for projects that build several variants from one native project; covered in the OTA Updates and Release Strategy topic.

**In bare React Native**, you use the native mechanisms directly:

- Android: `productFlavors` in a flavor dimension, combined with build types, produce variants such as `stagingRelease`. `applicationIdSuffix` gives each flavor its own ID, and per-flavor source sets (`src/staging/res`, `src/staging/google-services.json`) hold resources. The React Native CLI selects one with `npx react-native run-android --mode stagingDebug` (older CLI versions called the option `--variant`); because the flavor changes the application ID, add `--appIdSuffix staging`, or the CLI installs the app but cannot launch it.
- iOS: add build configurations (`Debug-Staging`, `Release-Staging`), give each an xcconfig file that sets `PRODUCT_BUNDLE_IDENTIFIER`, display name and any `$(VARIABLE)` used in Info.plist, and create a shared scheme per environment. Run with `npx react-native run-ios --scheme MyApp-Staging --mode Release-Staging`. CocoaPods treats every configuration it is not told about as a release one, so map the debug ones in the `Podfile` (`project 'MyApp', 'Debug-Staging' => :debug`), or the pods in your staging debug build are compiled like release code. Swift Package Manager goes by the name, so keep `Debug` in the name of every debug configuration.

### Signing on iOS

Signing on iOS works exactly as in a native app: a distribution certificate (private key plus Apple's certificate), an App ID per bundle identifier (including every extension), entitlements, and a provisioning profile per identifier and distribution method (development, ad hoc, App Store). A React Native project adds nothing new, except that an Expo project may never contain an Xcode project in git, so signing has to be configured outside it.

- **EAS-managed credentials**: `eas credentials` and the first `eas build` can create and store the certificate and profiles on Expo's servers, using your Apple account or an App Store Connect API key. Build machines download them for each build. This is the closest equivalent to Xcode Cloud's cloud-managed signing.
- **Local credentials**: a `credentials.json` file points to a `.p12` and profiles you provide, with `credentialsSource: "local"` in the build profile, for teams that must control keys themselves.
- **Bare projects outside EAS**: the usual fastlane `match` setup, covered in the CI/CD with EAS, fastlane and GitHub Actions topic.

### Signing on Android

Android has two keys, and confusing them is a classic interview trap.

- The **app signing key** signs what users install. With **Play App Signing** (required for new apps since app bundles became mandatory in 2021), Google holds this key, builds optimised APKs from your `.aab` and signs them.
- The **upload key** is yours. You sign the `.aab` with it, Google verifies the upload with it, then re-signs with the app signing key. If the upload key leaks or is lost, the account owner can request an upload key reset in Play Console; if you had held the app signing key yourself and lost it, you could never update the app again.

A keystore file holds the upload key with a store password, an alias and a key password. The React Native template ships a **debug keystore** in `android/app` and, to make first release builds easy, its `release` build type initially points at the debug signing config. You must replace that before publishing. Store the release keystore and passwords outside git: in `~/.gradle/gradle.properties` locally, and as CI secrets (the keystore base64-encoded) in CI. EAS can generate and store an upload keystore for you in the same way it handles iOS credentials.

### Versioning

Each platform has two numbers, and only one of them is for humans.

| | User-facing version | Build number |
| --- | --- | --- |
| iOS | `CFBundleShortVersionString`, for example 5.12.0 | `CFBundleVersion`, unique and increasing for each upload within a version |
| Android | `versionName`, for example 5.12.0 | `versionCode`, a positive integer that must increase for every upload to Play (maximum 2100000000) |
| Expo app config | `version` | `ios.buildNumber`, `android.versionCode` |

Build numbers should come from CI, never from hand edits, because two branches will collide. EAS can own them: set `"appVersionSource": "remote"` in the `cli` section of `eas.json` and `"autoIncrement": true` in the production build profile, and EAS stores the last build number per platform and increments it on every build (`eas build:version:set` and `eas build:version:sync` manage it). The marketing version stays in the app config and changes when you cut a release.

Versions also interact with OTA updates. An update targets a **runtime version**, not a marketing version. With the `appVersion` runtime policy, bumping `version` changes the runtime version; with the `fingerprint` policy in Expo SDK 58, version fields are no longer part of the fingerprint, so a version bump alone does not require a native rebuild. Covered in the OTA Updates and Release Strategy topic.

```mermaid
flowchart TD
  A["eas build --profile production"] --> B["Read eas.json profile"]
  B --> C["Load EAS environment variables"]
  C --> D["Evaluate app.config.ts with APP_VARIANT"]
  D --> E["Prebuild native projects"]
  E --> F["Increment remote build number"]
  F --> G["Download signing credentials"]
  G --> H["Native build with bundling phase"]
  H --> I["Signed .ipa or .aab"]
```

## Code examples

### Expo: variants from one app config

```typescript
// app.config.ts
import type { ConfigContext, ExpoConfig } from 'expo/config';

// Set per build profile in eas.json ("env": { "APP_VARIANT": "preview" }).
type Variant = 'development' | 'preview' | 'production';
const variant = (process.env.APP_VARIANT ?? 'development') as Variant;

const ids: Record<Variant, { suffix: string; name: string; icon: string }> = {
  development: { suffix: '.dev', name: 'Rides Dev', icon: './assets/icon-dev.png' },
  preview: { suffix: '.preview', name: 'Rides Preview', icon: './assets/icon-preview.png' },
  production: { suffix: '', name: 'Rides', icon: './assets/icon.png' },
};

export default ({ config }: ConfigContext): ExpoConfig => {
  const v = ids[variant];
  return {
    ...config,
    name: v.name,
    slug: 'rides',
    version: '5.12.0', // marketing version; build numbers come from EAS (remote)
    icon: v.icon,
    scheme: variant === 'production' ? 'rides' : `rides-${variant}`, // deep link scheme per variant
    ios: {
      bundleIdentifier: `com.example.rides${v.suffix}`,
      // Each variant has its own Firebase app; the file path is not secret.
      googleServicesFile: `./firebase/${variant}/GoogleService-Info.plist`,
      associatedDomains:
        variant === 'production' ? ['applinks:rides.example.com'] : ['applinks:staging.rides.example.com'],
    },
    android: {
      package: `com.example.rides${v.suffix}`,
      googleServicesFile: `./firebase/${variant}/google-services.json`,
    },
    runtimeVersion: { policy: 'fingerprint' },
    updates: { url: 'https://u.expo.dev/00000000-0000-0000-0000-000000000000' },
    extra: {
      eas: { projectId: '00000000-0000-0000-0000-000000000000' },
      variant, // readable at runtime through expo-constants, handy for diagnostics
    },
  };
};
```

### Expo: build profiles in eas.json

```json
{
  "cli": {
    "version": ">= 24.0.0",
    "appVersionSource": "remote"
  },
  "build": {
    "base": {
      "node": "22.13.0"
    },
    "development": {
      "extends": "base",
      "developmentClient": true,
      "distribution": "internal",
      "environment": "development",
      "channel": "development",
      "env": { "APP_VARIANT": "development" }
    },
    "preview": {
      "extends": "base",
      "distribution": "internal",
      "environment": "preview",
      "channel": "preview",
      "env": { "APP_VARIANT": "preview" },
      "android": { "buildType": "apk" }
    },
    "production": {
      "extends": "base",
      "environment": "production",
      "channel": "production",
      "autoIncrement": true,
      "env": { "APP_VARIANT": "production" }
    }
  },
  "submit": {
    "production": {}
  }
}
```

The `env` block holds non-sensitive values that select a variant; real configuration values live in EAS environments, chosen by `environment`. The `channel` ties each build to an OTA channel.

### A typed, validated config module

Reading `process.env` all over the codebase makes it impossible to see which values an environment needs. Read them once, validate them, and fail fast at startup.

```typescript
// src/config/env.ts
import { z } from 'zod';

// Each access must be a static property read so Expo CLI can inline it at bundle time.
const raw = {
  apiUrl: process.env.EXPO_PUBLIC_API_URL,
  sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
  environment: process.env.EXPO_PUBLIC_APP_ENV,
  flagsClientKey: process.env.EXPO_PUBLIC_FLAGS_CLIENT_KEY,
};

const schema = z.object({
  apiUrl: z.url(),
  sentryDsn: z.string().min(1),
  environment: z.enum(['development', 'staging', 'production']),
  flagsClientKey: z.string().min(1), // a client key, designed to be public
});

const parsed = schema.safeParse(raw);

if (!parsed.success) {
  // Crash loudly in every build: a release build with a missing URL is worse than no build.
  throw new Error(`Invalid app configuration: ${parsed.error.message}`);
}

export const env = Object.freeze(parsed.data);
export type Env = typeof env;
```

```bash
# .env.development  (committed: non-secret values only)
EXPO_PUBLIC_APP_ENV=development
EXPO_PUBLIC_API_URL=https://api.dev.example.com

# Production and preview values live in EAS environments, not in git:
eas env:set --name EXPO_PUBLIC_API_URL --value https://api.example.com \
  --environment production --visibility plaintext
eas env:set --name NPM_TOKEN --value "$NPM_TOKEN" \
  --environment production --visibility secret   # used by the build, never inlined
eas env:pull --environment preview                # write .env.local for debugging preview
```

> [!TIP]
> Add a lint rule (for example `no-restricted-syntax` on `MemberExpression` with `process.env`) that forbids reading `process.env` outside `src/config/env.ts`. The config module then documents every value an environment needs, and code review catches a new secret before it ships.

### Bare Android: flavors and release signing

```groovy
// android/app/build.gradle (excerpt)
apply plugin: "com.android.application"
apply plugin: "org.jetbrains.kotlin.android"
apply plugin: "com.facebook.react"

react {
    // Variants listed here load JS from Metro; every other variant gets an embedded,
    // Hermes-compiled bundle. The default is ["debug", "debugOptimized"], which matches no
    // variant once flavors exist, so list the flavored debug variants explicitly.
    debuggableVariants = ["devDebug", "stagingDebug", "prodDebug"]
}

android {
    namespace "com.example.rides"
    defaultConfig {
        applicationId "com.example.rides"
        versionCode System.getenv("VERSION_CODE") ? System.getenv("VERSION_CODE").toInteger() : 1
        versionName "5.12.0"
    }

    signingConfigs {
        debug {
            storeFile file("debug.keystore")
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
        release {
            // Gradle properties: ~/.gradle/gradle.properties locally; on CI, -P flags or
            // ORG_GRADLE_PROJECT_RIDES_UPLOAD_... environment variables.
            if (project.hasProperty("RIDES_UPLOAD_STORE_FILE")) {
                storeFile file(RIDES_UPLOAD_STORE_FILE)
                storePassword RIDES_UPLOAD_STORE_PASSWORD
                keyAlias RIDES_UPLOAD_KEY_ALIAS
                keyPassword RIDES_UPLOAD_KEY_PASSWORD
            }
        }
    }

    flavorDimensions "environment"
    productFlavors {
        dev {
            dimension "environment"
            applicationIdSuffix ".dev"
            // Replaces app_name from src/main/res/values/strings.xml for this flavor.
            resValue "string", "app_name", "Rides Dev"
        }
        staging {
            dimension "environment"
            applicationIdSuffix ".staging"
            resValue "string", "app_name", "Rides Staging"
        }
        prod {
            dimension "environment"
            resValue "string", "app_name", "Rides"
        }
    }

    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Never ship with signingConfigs.debug, which the template uses as a placeholder.
            signingConfig signingConfigs.release
            minifyEnabled true
            shrinkResources true
            proguardFiles getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro"
        }
    }
}
```

```bash
# Create an upload key once; keep the file and passwords in a password manager and CI secrets.
keytool -genkeypair -v -storetype PKCS12 -keystore rides-upload.keystore \
  -alias rides-upload -keyalg RSA -keysize 2048 -validity 10000

# Build the staging release bundle and the production store bundle.
cd android
./gradlew bundleStagingRelease
VERSION_CODE=51200017 ./gradlew bundleProdRelease
```

With `react-native-config`, each flavor picks its env file by setting a Gradle property before the plugin is applied, for example `project.ext.envConfigFiles = [stagingrelease: ".env.staging", prodrelease: ".env.production"]` followed by `apply from: project(':react-native-config').projectDir.getPath() + "/dotenv.gradle"`. Check the library's README for the exact form in the version you use, since keys are lowercased variant names.

### Bare iOS: configurations and xcconfig

```text
// ios/Config/Staging.xcconfig
#include? "Pods/Target Support Files/Pods-Rides/Pods-Rides.release-staging.xcconfig"

PRODUCT_BUNDLE_IDENTIFIER = com.example.rides.staging
APP_DISPLAY_NAME = Rides Staging
ASSOCIATED_DOMAIN = staging.rides.example.com
// Info.plist uses $(APP_DISPLAY_NAME); entitlements use applinks:$(ASSOCIATED_DOMAIN)
```

```ruby
# ios/Podfile (excerpt): tell CocoaPods which custom configurations are debug; it treats unknown ones as release.
project 'Rides',
  'Debug-Staging' => :debug,
  'Release-Staging' => :release

target 'Rides' do
  config = use_native_modules!
  use_react_native!(:path => config[:reactNativePath])
end
```

### Reading the variant at runtime for diagnostics

```tsx
// src/diagnostics/BuildInfo.tsx
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';
import { Text, View } from 'react-native';
import { env } from '../config/env';

// A hidden screen QA and support can open: it answers "which build is this?" in seconds.
export function BuildInfo() {
  const rows: Array<[string, string]> = [
    ['Variant', String(Constants.expoConfig?.extra?.variant ?? 'unknown')],
    ['Environment', env.environment],
    ['Version', `${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})`],
    ['Runtime version', Updates.runtimeVersion ?? 'none'],
    ['Channel', Updates.channel ?? 'none'],
    ['Update', Updates.isEmbeddedLaunch ? 'embedded' : (Updates.updateId ?? 'none')],
  ];
  return (
    <View style={{ padding: 16, gap: 8 }}>
      {rows.map(([label, value]) => (
        <Text key={label} selectable>
          {label}: {value}
        </Text>
      ))}
    </View>
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> "We keep the API secret in `.env`, so it is not in the code." If JavaScript reads it, it is inlined into the bundle and readable by anyone who unzips the app. `.env` keeps it out of **git**, not out of the **app**. Real secrets stay on your server; the app gets short-lived, user-scoped tokens.

> [!TRAP]
> "`process.env` works, so I can build the variable name dynamically." Inlining is a text replacement on static member expressions. `process.env[`EXPO_PUBLIC_${key}`]` and destructuring from `process.env` work in development, where Expo CLI also puts the values on `process.env`, and return `undefined` in a release build. Read each variable with a static property access in one module.

> [!TRAP]
> "Staging is `NODE_ENV=staging`." `NODE_ENV` controls React's development mode and tooling, and since Expo SDK 58 Expo CLI sets it itself from the command. A staging release build is `NODE_ENV=production` with your own `APP_ENV=staging`. Mixing the two leads to staging builds that run React in development mode, or production builds that load the wrong `.env` file.

> [!WARNING]
> The React Native template signs release builds with the debug keystore until you change it. A store upload will be rejected, but an internally distributed APK signed with the public debug key can be replaced by anyone with that key. Fail the build in CI if a release variant uses `signingConfigs.debug`.

> [!TRAP]
> "If we lose the Android keystore we just make a new one." With Play App Signing you lost the **upload key**, and the account owner can request a reset. Without Play App Signing you lost the **app signing key**, and no update signed with another key will ever install over the existing app. That is why Play App Signing is the default and why keystores live in a password manager and CI secrets, not on one laptop.

> [!TRAP]
> "Variants only need a different bundle ID." Push notifications, universal links and app links, Firebase, Google and Apple sign-in, keychain sharing and in-app purchase products are all bound to the identifier. A variant that changes only the ID installs side by side and then silently fails to receive pushes or open links.

> [!WARNING]
> Changing native configuration (identifiers, permissions, Info.plist keys, entitlements, plugins) cannot be delivered over the air. If a value lives in native config, a new binary is required. Teams that move a value from native config into `EXPO_PUBLIC_*` should do it deliberately, knowing it will now change with updates.

> [!TRAP]
> "We added flavors and now every debug build takes minutes longer." The React Native Gradle plugin decides per variant whether to bundle JavaScript into the app using `debuggableVariants`, which defaults to `["debug", "debugOptimized"]`. With flavors the variants are named `devDebug` or `stagingDebug`, which do not match, so the plugin runs the full production bundling and Hermes compilation for every debug build. List the flavored debug variants explicitly.

> [!TRAP]
> "We bump `versionCode` by hand in the release PR." Two release branches or a hotfix and a train will collide, and Play rejects an upload whose `versionCode` is not higher than every previous one. Let EAS remote versioning, the CI run number or a timestamp-derived integer generate it.

## Interview questions

### Q1. What is the difference between a debug build and a release build in React Native?

A debug build gets my JavaScript from the Metro dev server. It starts, connects, downloads the bundle and runs it with `__DEV__` set to true, so React's development checks, LogBox, Fast Refresh, the dev menu and DevTools all work. It is deliberately slow, so I never judge performance on it.

A release build embeds the bundle. A build phase on iOS and a Gradle task on Android run Metro in production mode, compile the code to Hermes bytecode and copy the bytecode and assets into the binary. `__DEV__` is false, development-only branches are stripped, and on Android R8 shrinks the native side too (on by default in Expo SDK 58). The practical consequences: release builds start faster, behave differently when code relies on development-only behaviour, and can fail in ways debug builds never show, such as missing keep rules for reflection. So CI should build and smoke-test a release variant, not just run debug.

### Q2. How do environment variables work in a React Native app?

There is no process environment on the device. `process.env.X` works only because the bundler replaces that expression with a string literal while it builds the bundle. In Expo, the CLI loads `.env` files and inlines variables prefixed with `EXPO_PUBLIC_` into app code; other variables are only visible to `app.config.ts` and build tools. In bare projects, `react-native-config` reads a `.env` file during the native build and exposes values to JavaScript, Gradle and Info.plist.

Two consequences follow. First, every value is fixed when the bundle is built, so changing it requires a new bundle, either a new binary or an OTA update. Second, every value is public, because it is a literal inside the bundle. So I use bundle-time variables for public configuration like API base URLs and client keys, native config for identity, remote config for anything operational, and the server for secrets.

### Q3. How would you set up development, staging and production for an Expo app?

I separate build type, environment and distribution. In `app.config.ts` I read an `APP_VARIANT` variable and return a different bundle identifier, package, name, icon, URL scheme and Firebase config for each variant, so all three install side by side. In `eas.json` I create `development` (a development client, internal distribution), `preview` (release build, internal distribution, staging backend) and `production` (store distribution, auto-incremented build number) profiles. Each profile sets `APP_VARIANT`, an EAS `environment` that holds its `EXPO_PUBLIC_*` values, and a `channel` for OTA updates.

In code, one validated config module reads the variables, so a missing value crashes on launch instead of silently calling production from staging. A hidden build info screen shows variant, version, runtime version, channel and update ID, which saves hours in QA and support.

### Q4. How would you do the same in a bare React Native project?

The native platforms already have the tools. On Android I add a flavor dimension with `dev`, `staging` and `prod` flavors, each with `applicationIdSuffix`, its own `app_name` resource and its own source set for files such as `google-services.json`; combined with debug and release build types that gives variants like `stagingRelease`. On iOS I add `Debug-Staging` and `Release-Staging` build configurations, an xcconfig per configuration for the bundle identifier, display name and associated domains, a shared scheme per environment, and I map the debug ones in the Podfile, because CocoaPods treats every configuration it does not know as a release one. For JavaScript values I use `react-native-config`, with the env file selected per variant or scheme. The trade-off versus Expo is maintenance: every new identifier-bound feature has to be configured in both native projects by hand, which is exactly what config plugins and Continuous Native Generation automate.

### Q5. Something is in an `EXPO_PUBLIC_` variable with "secret" visibility on EAS. Is it safe?

No. Visibility controls who can read the variable on Expo's servers: secret means it is not readable on the website or in the CLI and is masked in logs. But if app code reads `process.env.EXPO_PUBLIC_...`, the build inlines the value into the bundle, and anyone can extract it from the IPA or APK. Secret visibility is for values the build job needs, such as a private registry token, that are never shipped. For anything that must stay secret, the app calls my backend, which holds the secret and returns a scoped, short-lived token.

### Q6. Explain iOS signing for a React Native app. Is anything different from a native app?

Nothing fundamental. I need a distribution certificate with its private key, an App ID for every bundle identifier including extensions such as a notification service extension or widget, the right entitlements, and a provisioning profile per identifier and distribution method. What differs is where it is configured. With Expo and Continuous Native Generation the Xcode project is generated, so signing is configured outside it: EAS can create and store the certificate and profiles and download them on each build, or I can provide them through `credentials.json`. In a bare project I treat it like any native app and use fastlane `match` with read-only access in CI. Either way, no build depends on a developer's local keychain.

### Q7. What is the difference between the upload key and the app signing key on Android?

With Play App Signing, Google keeps the app signing key and uses it to sign the APKs it generates from my app bundle. I sign the `.aab` with an upload key; Google checks the upload against that key and then re-signs. The difference matters in an incident. If the upload key leaks or is lost, the account owner requests an upload key reset in Play Console and registers a new key, and users are unaffected. If an app was published without Play App Signing and its signing key is lost, no future build can update the installed app, because Android only installs updates signed with the same key. So Play App Signing is the default, the upload keystore lives in a password manager and in CI secrets, and nobody keeps the only copy on their laptop.

### Q8. Where should these values live: bundle identifier, API base URL, maps API key, kill switch for checkout, payment provider secret key?

The bundle identifier is native identity, so it lives in the app config or native project and changes only with a new binary. The API base URL is public JavaScript configuration, so a bundle-time variable per environment works, and it can change with an OTA update. A maps API key read by the native SDK lives in native config per variant (manifest meta-data or Info.plist), restricted in the provider's console by bundle ID and signing certificate fingerprint, because it is public anyway. A kill switch must change without any release, so it is a remote config or feature flag value fetched at runtime with a safe default. The payment provider secret key never goes into the app: the backend uses it, and the app only sees ephemeral, per-payment client secrets.

### Q9. How do you manage version numbers and build numbers?

The marketing version, `version` in the app config or `versionName` and `CFBundleShortVersionString` natively, is a human decision made when a release is cut, usually `major.minor.patch` with minor bumped per train and patch for hotfixes. The build number, `versionCode` and `CFBundleVersion`, must be unique and increasing for store uploads, so CI generates it. With EAS I set `appVersionSource` to `remote` and `autoIncrement` on the production profile, and EAS keeps the counter. Without EAS I use the CI run number, the latest store build number plus one from the store APIs, or a timestamp-derived integer. After upload, CI tags the commit with version and build so any crash maps back to source. I also keep in mind that OTA updates match on runtime version, not on these numbers.

### Q10. A tester says the staging app opens production deep links and its pushes never arrive. What is wrong?

Almost certainly the variant changed the bundle identifier but not everything bound to it. Universal links on iOS need the staging app's App ID in the `apple-app-site-association` file of the staging domain, and the staging entitlements must list that domain; on Android, app links need the staging package and its signing certificate fingerprint in `assetlinks.json`. If the staging build declares the production domain, both apps claim the same links. Pushes fail because the push credentials (APNs key setup per bundle ID, or a Firebase app per package) are registered for production only, or the backend sends staging pushes to the production topic. I would fix the configuration per variant in the app config or flavors and add a checklist of identifier-bound features for every new variant.

### Q11. How does `__DEV__` differ from your own environment variable?

`__DEV__` describes the build type: it is true when the JavaScript runs in development mode, which is a debug build talking to Metro, and false in release bundles. It gates development tooling and lets Metro drop development-only code. My `APP_ENV` describes which backend and services the build uses. A staging release build has `__DEV__` false and `APP_ENV` staging. Using `__DEV__` to choose the backend is a common mistake: it makes it impossible to test a release build against staging, and it means the first time release-only behaviour meets the production backend is in the store.

### Q12. Why does a release build sometimes crash when the debug build works?

The common causes are all things debug builds skip. Minification and R8 on Android can remove or rename classes a library loads by reflection, so it needs keep rules. Hermes bytecode compilation fails or behaves differently for code that relies on `Function.prototype.toString` or on development-only globals. Code inside `if (__DEV__)` that the app accidentally depends on disappears. Missing environment values are `undefined` because the release profile did not load the same `.env` file. Native config may differ per configuration, such as a missing Info.plist key in the release xcconfig. I reproduce with a local release build of the same variant, read the native crash log, and make "build and launch a release variant" part of CI so it does not happen in the store.

### Q13. What does Continuous Native Generation change about build configuration?

With CNG the `ios` and `android` folders are outputs, not sources. They are generated by `expo prebuild` from the app config and config plugins, and usually not committed. So all native configuration, including variants, identifiers, entitlements, permissions, Gradle properties and Podfile tweaks, is expressed in `app.config.ts` and plugins, which are reviewable TypeScript. Variants become a function of an environment variable instead of three hand-maintained Xcode configurations and Gradle flavors. The cost is that unusual native changes need a config plugin, and engineers must stop editing generated files. The Expo versus bare trade-off is covered in the Expo vs Bare, CNG and Config Plugins topic.

### Q14. What would you check when a store upload is rejected because of the version or signature?

For Android: is `versionCode` higher than every previously uploaded code for that app, on any track, and is the bundle signed with the registered upload key (compare the SHA-1 or SHA-256 fingerprint shown in Play Console with `keytool -list -v` on our keystore)? A wrong key usually means CI used the debug keystore or another project's keystore. For iOS: is the build number unique for that version, is the bundle identifier and team right, is the profile an App Store profile for that exact identifier, and does every extension have its own profile? I fix the source of truth (EAS credentials, match store or CI secret) rather than patching one machine.

### Q15. How do you stop configuration drift between environments?

Make configuration explicit and checked. All JavaScript values go through one schema-validated module, so a missing value fails at startup in every environment. The list of required variables is code, and CI can verify that each EAS environment or `.env` file defines them. Native differences are generated from one function of the variant instead of three hand-edited projects. Runtime config has typed defaults in the app so a missing flag is safe. And every build exposes its variant, version, runtime version, channel and update ID on a diagnostics screen and in crash reports, so drift shows up as data instead of a guess.

### Q16. A senior question: your company has eight white-label apps built from one codebase. How do you structure configuration?

I treat each brand as data. A brand definition (TypeScript, validated) holds identifiers, names, colours, icons, store metadata and feature switches, and `app.config.ts` reads a `BRAND` and `APP_VARIANT` pair to produce the native config. Assets live in per-brand folders. EAS build profiles or a CI matrix iterate over brands, each with its own credentials and EAS environment. For OTA, each brand has its own channel per environment, and because the brands share native code, the fingerprint's `relaxed` preset can keep one runtime version across brands that differ only in identifiers and icons, after I have verified that nothing else differs. The senior concerns are the matrix explosion (eight brands times three environments times two platforms is 48 builds, so only build what changed), credential ownership (one person or team owns the signing inventory), and making a new brand a pull request rather than a project.

### Q17. A senior question: how would you migrate a bare app with hand-maintained flavors and schemes to Expo's CNG?

Incrementally and verifiably. First, add `expo` and run the app with Expo modules while the native folders are still committed, which proves the dependency set works. Then write `app.config.ts` that reproduces the current native config, including variants, and generate native projects into a scratch folder with `expo prebuild`; diff them against the committed projects and close each difference with config, an existing plugin or a small custom config plugin. When the diff is only noise, delete the committed native folders and let builds run prebuild. I keep signing unchanged during the migration, move it to EAS credentials or keep match as a separate step, and compare release builds of every variant (size, startup, permissions, entitlements) before and after. The team impact is the real work: people must stop editing `ios/` and `android/`, so the rule goes into code review and CI.

### Q18. A senior question: who should own signing keys and how do you make that safe?

Signing identity is an organisational asset, not a developer's file. I would have one owner team, a documented inventory of certificates, profiles, upload keystores and API keys with expiry dates, and storage in one managed place: EAS credentials, a match store with encryption, or a secrets manager, with access limited to release automation and two named people. CI gets read-only access through scoped tokens: App Store Connect API keys with the narrowest role, a Google Play service account limited to the app. Keys are rotated when someone with access leaves, and certificate expiry is on a calendar months ahead. For Android, Play App Signing removes the catastrophic case. The result is that any engineer can produce a release through CI, and no engineer can produce one from a laptop.

## Problem solving

### Problem 1: Find the leaks in this config module

A pull request adds this file. List every problem and rewrite it.

```typescript
// src/config.ts
const ENV = __DEV__ ? 'staging' : 'production';

export const config = {
  apiUrl: process.env[`EXPO_PUBLIC_API_URL_${ENV.toUpperCase()}`],
  stripeSecretKey: process.env.EXPO_PUBLIC_STRIPE_SECRET_KEY,
  sentryDsn: process.env.SENTRY_DSN,
  isStaging: ENV === 'staging',
};
```

#### Solution

Problems:

1. `__DEV__` chooses the environment, so a release build can never talk to staging and a debug build can never talk to production. Environment and build type are different axes.
2. The dynamic `process.env[...]` access is not inlined by Expo CLI, so `apiUrl` is `undefined` in a release build. It works in development, which hides the mistake.
3. A Stripe **secret** key in the app is a security incident: it is public the moment the build ships. Only the publishable key belongs on the client, and payments should use server-created payment intents.
4. `SENTRY_DSN` has no `EXPO_PUBLIC_` prefix, so it is not available to app code and is `undefined`.
5. Nothing validates the values, so the failure shows up later as network errors.

```typescript
// src/config/env.ts
import { z } from 'zod';

const schema = z.object({
  environment: z.enum(['development', 'staging', 'production']),
  apiUrl: z.url(),
  sentryDsn: z.string().min(1),
  stripePublishableKey: z.string().startsWith('pk_'), // publishable keys are designed to be public
});

export const env = Object.freeze(
  schema.parse({
    environment: process.env.EXPO_PUBLIC_APP_ENV, // set per EAS environment, not derived from __DEV__
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
    sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
    stripePublishableKey: process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  }),
);
```

The secret key moves to the backend, and the leaked key must be rolled in the provider's dashboard, because removing it from the next build does not remove it from builds already distributed.

### Problem 2: Design variants for a ride-hailing app

You need four installable builds: a development client for engineers, a QA build against staging, a beta build against production for employees, and the store build. The app uses push notifications, universal links on `rides.example.com`, Google sign-in and Firebase. Describe identifiers, profiles and what each feature needs.

#### Solution

| Build | Identifier | Backend | Distribution | OTA channel |
| --- | --- | --- | --- | --- |
| Development client | `com.example.rides.dev` | Development or local | Internal, development profile | `development` |
| QA | `com.example.rides.qa` | Staging | Internal (ad hoc on iOS, APK or internal track on Android) | `qa` |
| Employee beta | `com.example.rides` | Production | TestFlight internal and Play internal testing track | `beta` |
| Store | `com.example.rides` | Production | App Store and Play production | `production` |

The beta shares the store identifier on purpose: it must exercise production push, links and sign-in configuration, and it upgrades to the store build. It differs only in channel, so a risky update can go to `beta` first.

Per identifier-bound feature:

- Push: an APNs key works for all bundle IDs in the team, but the backend must know which bundle ID (topic) to send to; Firebase needs one app per package with its own config file per variant.
- Universal links and app links: the `.dev` and `.qa` apps claim `staging.rides.example.com`, whose association files list their IDs and certificate fingerprints; the production apps claim `rides.example.com`. Never let two variants claim the same domain.
- Google sign-in: an OAuth client per bundle ID and per signing certificate (the Android debug, upload and Play app signing certificates all need SHA-1 entries).

In Expo this is one `app.config.ts` switch on `APP_VARIANT` plus four build profiles, each with `environment` and `channel`; in bare React Native it is four Android flavors and four iOS configuration and scheme pairs.

### Problem 3: CI fails with "Keystore was tampered with, or password was incorrect"

The Android release job broke after a secrets cleanup. Locally the build works. How do you debug and fix it without exposing secrets?

#### Solution

The message means Gradle opened a keystore file and the store password does not match it, or the file is corrupt. (This is the wording for an old JKS keystore; for PKCS12, `keytool`'s default, it is "Failed to read key ... keystore password was incorrect".) Steps:

1. Check what CI actually receives, without printing it: verify the decoded keystore file exists and has the expected size and SHA-256 (compute the hash locally and compare it with `sha256sum` output in CI, which is not a secret).
2. Base64 handling is the most common cause: a secret pasted with a trailing newline or wrapped lines. Decode with `base64 --decode` (or `base64 -d`) from a single-line secret created with `base64 -w 0` on Linux or `base64 -i file` on macOS.
3. Check variable names: after the cleanup, `RIDES_UPLOAD_STORE_PASSWORD` may now be empty and Gradle may fall back to another property, or the alias and key password may be swapped.
4. Confirm it is the upload keystore, not the debug one: `keytool -list -v -keystore file` locally shows the SHA-1, which must match the upload certificate in Play Console.

```bash
# CI step: decode and verify without printing secret values
echo "$RIDES_UPLOAD_KEYSTORE_BASE64" | base64 --decode > android/app/rides-upload.keystore
sha256sum android/app/rides-upload.keystore     # compare with the known hash
test -n "$RIDES_UPLOAD_STORE_PASSWORD" || { echo "store password missing"; exit 1; }
cd android && ./gradlew bundleProdRelease \
  -PRIDES_UPLOAD_STORE_FILE=rides-upload.keystore \
  -PRIDES_UPLOAD_STORE_PASSWORD="$RIDES_UPLOAD_STORE_PASSWORD" \
  -PRIDES_UPLOAD_KEY_ALIAS="$RIDES_UPLOAD_KEY_ALIAS" \
  -PRIDES_UPLOAD_KEY_PASSWORD="$RIDES_UPLOAD_KEY_PASSWORD"
```

The lasting fix is a preflight step that validates every signing input with clear messages, and one documented source of truth for the keystore (EAS credentials or a secrets manager), so the next cleanup cannot silently break releases.

## Recap

- Keep three axes separate: build type (debug or release), environment (development, staging, production) and distribution (dev client, internal, store). A staging release build must be possible.
- Debug builds load JavaScript from Metro with `__DEV__` true; release builds embed a bundle compiled to Hermes bytecode by a build phase on iOS and a Gradle task on Android.
- `process.env` values are inlined at bundle time: only static `EXPO_PUBLIC_*` reads reach app code in Expo, and every inlined value is public. Secrets stay on the server.
- Since Expo SDK 58, Expo CLI sets `NODE_ENV` itself; model staging with your own variable and EAS environments, whose visibility (plain text, sensitive, secret) protects values on EAS, not in the app.
- Variants need a distinct identifier plus per-variant push, links, Firebase and sign-in configuration. Expo does it in `app.config.ts` from `APP_VARIANT`; bare projects use flavors, configurations, xcconfig and schemes.
- iOS signing is the same as native; with CNG it is managed by EAS credentials or provided through `credentials.json`, and bare projects use match.
- Android has an upload key (yours, resettable) and an app signing key (held by Play App Signing). Never ship with the template's debug signing config.
- Build numbers come from CI or EAS remote versioning; marketing versions are human decisions; OTA compatibility follows the runtime version, not these numbers.
