---
title: CI/CD with EAS, fastlane & GitHub Actions
summary: Pipeline stages for a React Native app, EAS Build, Submit and Workflows with fingerprint-based build-or-update decisions, fastlane lanes for bare projects, GitHub Actions with caching for Node, Gradle and iOS, preview builds and updates on pull requests, secrets, and how it compares with Xcode Cloud and Codemagic.
level: senior
tags: [react-native, ci-cd, eas-build, eas-submit, eas-workflows, fastlane, github-actions, fingerprint, release]
checked: 2026-12-23
---

## Overview

A React Native pipeline carries three toolchains at once: Node and TypeScript for the JavaScript, Gradle and the Android SDK for Android, Xcode with CocoaPods or Swift Package Manager for iOS. It needs macOS machines and signing secrets like any iOS pipeline, it ships through two stores, and it has one capability native pipelines do not: for many changes it can **skip the native build entirely** and ship an over-the-air update. A senior pipeline is built around that last point. It decides, per commit, whether the native layer changed; if it did, it builds and submits binaries; if not, it publishes a JavaScript update to the builds already in users' hands.

Interviewers ask about CI/CD to see whether you can design the whole path from pull request to users: which checks run on every change and how fast, how preview builds reach QA and product, how signing works on a fresh machine, where secrets live, how a release is cut and submitted, and how the team avoids paying for macOS minutes it does not need. You should know one hosted mobile service well (EAS), one automation tool (fastlane) and one general CI (GitHub Actions), and be able to compare them with what you used before.

> [!NOTE]
> **Coming from Flutter or iOS:** EAS Build and Submit play the role Xcode Cloud plays for iOS and Codemagic plays for Flutter: hosted machines that know how to build and sign mobile apps. fastlane is the same fastlane, with the same `match`, `gym`, `pilot` and `supply`. What is new is the build-or-update decision: Flutter only has it if you add Shorebird, and native iOS never has it.

> [!NOTE]
> **New names:** by November 2026 Expo had renamed its services. EAS is now Expo Services, and EAS Build, Submit, Update and Workflows are Expo Build, Expo Submit, Expo Update and Expo Workflows. The `eas` commands, `eas-cli`, `eas.json` and the `EAS_` variables keep their names. This guide mostly uses the older names, because most teams and interviewers still say them.

## How it works under the hood

### Pipeline stages

```mermaid
flowchart LR
  A["Pull request"] --> B["Typecheck, lint, unit tests"]
  B --> C["Fingerprint native layer"]
  C -->|"native unchanged"| D["Preview update for QA"]
  C -->|"native changed"| E["Preview build for QA"]
  D --> F["Merge to main"]
  E --> F
  F --> G["Fingerprint again"]
  G -->|"matching build exists"| H["OTA update to channel"]
  G -->|"no matching build"| I["Store build and submit"]
  I --> J["TestFlight and Play internal"]
  J --> K["Review and staged rollout"]
```

| Stage | Tooling | Runs on | Typical budget |
| --- | --- | --- | --- |
| Install | `npm ci`, `yarn install --immutable` or `pnpm install --frozen-lockfile` with a cache | Every job | Under 1 minute with cache |
| Static checks | `tsc --noEmit`, ESLint, Prettier check, `expo-doctor` or dependency checks | Every PR, Linux | 1 to 3 minutes |
| Unit and component tests | Jest with `@react-native/jest-preset` or `jest-expo`, React Native Testing Library | Every PR, Linux, sharded | 2 to 8 minutes |
| Fingerprint | `@expo/fingerprint` or the EAS `fingerprint` job | Every PR and main push | Seconds |
| Native build | EAS Build, or Gradle and `xcodebuild` (often via fastlane) | When native changed, on main, on release | 8 to 30 minutes per platform |
| End-to-end | Maestro or Detox against a release build | Smoke set on PRs that touch flows, full suite nightly | 10 to 40 minutes |
| OTA publish | `eas update` or another OTA tool | Main and release branches when native is unchanged | 1 to 3 minutes |
| Submit | EAS Submit, fastlane `pilot`, `deliver` and `supply` | Release builds | Minutes plus store processing |

The ordering is deliberate. Everything that only needs Node runs on cheap Linux machines and fails fast. macOS minutes are spent only on iOS native work, and only when needed. Source maps and native symbols are uploaded in the same job that produced them, because a crash you cannot symbolicate is a crash you cannot fix (covered in the Observability and Release Quality topic).

### What is different about React Native CI

- **Three caches**, each keyed by its own lockfile: the package manager cache keyed by `package-lock.json`, `yarn.lock` or `pnpm-lock.yaml`; Gradle caches keyed by Gradle files and the wrapper version; CocoaPods keyed by `Podfile.lock` (or Swift Package Manager checkouts keyed by `Package.resolved`). Since React Native 0.84, precompiled iOS core binaries are the default, which removes most of the time iOS builds used to spend compiling React Native itself.
- **Two kinds of change.** A commit that only touches TypeScript, images or translations does not need a native build at all. The **fingerprint** (a hash of everything that can affect the native runtime: native files, native dependency versions, config plugins, relevant app config) tells CI which kind of commit it is. The same fingerprint is what EAS uses as the runtime version with the `fingerprint` policy, so "no native change" and "an OTA update is compatible" are one decision. Covered in depth in the OTA Updates and Release Strategy topic.
- **Generated native projects.** With Continuous Native Generation, the `ios` and `android` folders are produced by `expo prebuild` in CI. Builds are reproducible from the app config, but every CI path that builds natively must run prebuild with the same environment variables as the build profile, or the native project differs from what was fingerprinted.
- **JavaScript artefacts need symbols too.** Release bundles are compiled to Hermes bytecode, so crash reports need source maps uploaded for every binary and every OTA update.

### EAS Build

EAS Build is Expo's hosted build service. It works for Expo projects and for bare React Native projects (it runs the native build either way).

1. The CLI (`eas build --platform ios --profile production`) packs the repository, respecting `.easignore` or `.gitignore`, and uploads it.
2. A fresh VM (macOS for iOS, Linux for Android) restores the project, installs the Node version and package manager from the profile, and installs dependencies. Optional npm script hooks run at fixed points: `eas-build-pre-install`, `eas-build-post-install`, `eas-build-on-success`, `eas-build-on-error`, `eas-build-on-complete`.
3. It loads variables from the profile's EAS environment and `env` block, evaluates the app config and, for projects without committed native folders, runs prebuild.
4. It resolves the build number (remote versioning increments it), downloads signing credentials, and runs Gradle or `xcodebuild`, which also bundle the JavaScript and compile Hermes bytecode.
5. It uploads the artefact and logs. With SDK 58 and later it also uploads the embedded bundle so the first OTA update can be a small patch against it.

Useful details for interviews:

- **Profiles** in `eas.json` describe each kind of build (`developmentClient`, `distribution: "internal"` or `"store"`, `channel`, `environment`, `autoIncrement`, platform options such as `android.buildType: "apk"` or `ios.simulator: true`) and can `extends` each other.
- **`eas build --local`** runs the same steps on your own machine or CI runner, useful for debugging or for teams that cannot send source code to a third party.
- **`eas build --auto-submit`** chains EAS Submit after a successful build.
- **Credentials** are managed by EAS or provided locally, as described in the Build Configuration, Environments and Signing topic.

### EAS Submit

EAS Submit uploads a finished build to the stores: to App Store Connect (then TestFlight) using an App Store Connect API key, and to Google Play using a Google service account JSON key with access to the app. The `submit` section of `eas.json` sets per-profile options such as the App Store Connect app ID, or the Play track (`internal`, `alpha`, `beta`, `production`) and release status. Like fastlane, it is a thin, reliable wrapper around the store APIs; the value is not having to maintain that wrapper yourself.

### EAS Workflows

EAS Workflows is Expo's CI for mobile releases. Workflow files live in `.eas/workflows/*.yml` next to `eas.json`, are triggered by GitHub events (`push`, `pull_request` with branch, tag and path filters, `schedule`, manual dispatch and others) or run with `eas workflow:run`, and are made of jobs. Most jobs are **pre-packaged types** with `params`:

| Job type | What it does |
| --- | --- |
| `fingerprint` | Computes Android and iOS fingerprints (outputs `android_fingerprint_hash`, `ios_fingerprint_hash`); only for projects that do not commit `android` and `ios` |
| `get-build` | Looks for an existing build matching filters such as `fingerprint_hash`, `profile` and `platform`; outputs its `build_id` if found |
| `build` | Runs EAS Build for a platform and profile; outputs `build_id`, `fingerprint_hash` and more |
| `repack` | Takes an existing build and replaces its JavaScript bundle, producing a new installable binary without a native compile |
| `submit`, `testflight` | Submits a build to the stores, or to TestFlight groups with a changelog |
| `update` | Publishes an EAS Update to a branch or channel, optionally with `rollout_percentage` and Sentry source map upload |
| `update-rollout` | Changes the rollout percentage of a published update |
| `maestro` | Runs Maestro flows against a build (alpha at the time of writing) |
| `require-approval` | Pauses until a person approves |
| `slack`, `github-comment` | Notifications |

Jobs depend on each other with `needs` (run only if the dependencies succeeded) or `after` (run when they finished, even if they failed), and run conditionally with `if: ${{ ... }}`, reading earlier jobs' outputs such as `needs.get_android_build.outputs.build_id`. Custom jobs run your own `steps` when no pre-packaged job fits.

The flagship pattern is **fingerprint, get-build, then build or update**: compute the fingerprint, look for a production build with that fingerprint, and either build and submit (no match: native changed) or publish an OTA update (match: only JavaScript changed). The same pattern on pull requests gives QA either a fresh development build or just an update to load into the existing one.

```mermaid
sequenceDiagram
  participant GH as GitHub
  participant WF as EAS Workflows
  participant FP as Fingerprint job
  participant GB as Get-build job
  participant B as Build and submit
  participant U as Update job
  GH->>WF: push to main
  WF->>FP: compute hashes
  FP-->>WF: android and ios fingerprint
  WF->>GB: find production build with that fingerprint
  alt build found
    GB-->>WF: build_id
    WF->>U: publish OTA update to production
  else no build
    GB-->>WF: empty build_id
    WF->>B: build, then submit to stores
  end
```

### fastlane in a React Native project

fastlane works in React Native exactly as in native projects, usually with one `Fastfile` and a `platform :ios` and a `platform :android` block, run from the repository root or from each native folder. Typical lanes:

- iOS: `setup_ci`, `app_store_connect_api_key`, `match` (read-only), `build_app` (gym), `upload_to_testflight` (pilot), `upload_to_app_store` (deliver). The lane details are the same as in a native iOS app and are covered in the iOS track's CI/CD topic.
- Android: `gradle` (assemble or bundle a variant with signing properties), `google_play_track_version_codes` (to compute the next `versionCode`), `upload_to_play_store` (supply: track, release status, rollout fraction, metadata), `validate_play_store_json_key`.

fastlane is the natural choice for **bare** projects on any CI, for teams that already know it from native work, and for store metadata and screenshot management. It is not needed if EAS Build and Submit do the job.

### GitHub Actions for React Native

GitHub Actions is general-purpose CI. For React Native it is usually the home of the JavaScript checks even when EAS does the native work, and it can do the native work too.

- Run typecheck, lint and Jest on `ubuntu-latest`. Use `actions/setup-node` with its built-in package manager cache.
- Android builds also run on Linux: `actions/setup-java` for the JDK your React Native version requires, `gradle/actions/setup-gradle` for Gradle caching, and the Android SDK that hosted runners already include.
- iOS builds need `macos-*` runners, which cost several times more per minute. Cache CocoaPods by `Podfile.lock`, or Swift Package Manager checkouts by `Package.resolved` (Swift Package Manager is the default for new React Native 0.89 CLI apps and new Expo SDK 59 projects).
- `concurrency` groups cancel superseded runs on the same branch.
- To drive EAS from Actions, `expo/expo-github-action` installs `eas-cli` and authenticates with an `EXPO_TOKEN` secret; then any `eas` command runs non-interactively.

### Preview builds and updates for pull requests

Product managers and QA should test a pull request without a developer's laptop. Two mechanisms:

- **Preview update**: publish an EAS Update to a branch named after the Git branch. Anyone with the development or preview build can open that branch (for example from the Expo dashboard or a QR code) and get the PR's JavaScript in seconds. Only works when the PR does not change the native layer.
- **Preview build**: when the fingerprint changed, build an internal distribution binary (APK, ad hoc IPA, or simulator build) and post its install link on the PR. On iOS, ad hoc builds need the tester's device UDID registered, which is the usual friction point.

Expo calls the combination "continuous deployment of development builds": the fingerprint decides whether a new development build is needed, and otherwise the PR only produces an update.

### Secrets in a React Native pipeline

| Secret | Used by | Where it lives |
| --- | --- | --- |
| `EXPO_TOKEN` (robot account token) | Any job that calls `eas` | CI secret, scoped to the jobs that need it |
| App Store Connect API key (`.p8`, key ID, issuer ID) | EAS credentials, EAS Submit, fastlane | EAS credentials or CI secret |
| match passphrase and store access | fastlane `match` | CI secret |
| Android upload keystore and passwords | Gradle signing | EAS credentials or CI secret (base64) |
| Google Play service account JSON | EAS Submit, fastlane `supply` | EAS or CI secret, limited to the app |
| Private npm registry token | Dependency install | EAS secret-visibility variable or CI secret |
| Crash reporter auth token | Source map and dSYM upload | CI secret or EAS sensitive variable |

The rules are the same as any pipeline: secrets are scoped to protected branches or environments with reviewers, never exposed to pull requests from forks, never echoed, and rotated when people with access leave. The React Native-specific rule is the one from the previous topic: none of these is ever inlined into the JavaScript bundle.

### Choosing a setup

| | EAS (Build, Submit, Workflows) | GitHub Actions plus fastlane | Bitrise or Codemagic | Xcode Cloud |
| --- | --- | --- | --- | --- |
| Native builds | Hosted, React Native aware, prebuild built in | You maintain runners, caches, Xcode versions | Hosted mobile CI with React Native steps | Hosted, iOS only; needs Node set up in `ci_post_clone.sh` |
| Signing | Managed credentials or local | match, keystores as secrets | Built-in signing management | Cloud-managed for iOS |
| OTA integration | Native: fingerprint, get-build, update jobs | Call `eas update` or another OTA CLI | Call the OTA CLI; some offer their own OTA product | None |
| Control and cost | Less machine control, usage pricing | Full control, macOS minutes are the main cost | Per-plan pricing, many integrations | Compute-hour budget, Apple-only |
| Best fit | Expo projects, small to large teams that want little CI ownership | Bare projects, monorepos with web and backend in the same CI | Teams already on them, multi-framework shops | Rarely the only CI for React Native |

A common senior answer is hybrid: GitHub Actions for JavaScript checks and orchestration (it already runs the monorepo's other projects), EAS for native builds, submission and updates, and fastlane only where store metadata management or a special case needs it.

> [!NOTE]
> **Coming from Flutter or iOS:** Codemagic's `codemagic.yaml` and Xcode Cloud workflows correspond to EAS Workflows files: triggers, an environment, build and publish steps. Shorebird's `shorebird release` and `shorebird patch` correspond to `eas build` and `eas update`, and Shorebird also tracks which release a patch targets. The concepts transfer directly; the commands do not.

## Code examples

### eas.json with submit profiles

```json
{
  "cli": { "version": ">= 24.0.0", "appVersionSource": "remote" },
  "build": {
    "base": { "node": "22.13.0" },
    "development": {
      "extends": "base",
      "developmentClient": true,
      "distribution": "internal",
      "environment": "development",
      "channel": "development"
    },
    "preview": {
      "extends": "base",
      "distribution": "internal",
      "environment": "preview",
      "channel": "preview",
      "android": { "buildType": "apk" }
    },
    "production": {
      "extends": "base",
      "environment": "production",
      "channel": "production",
      "autoIncrement": true
    }
  },
  "submit": {
    "production": {
      "ios": {
        "ascAppId": "1234567890"
      },
      "android": {
        "track": "internal",
        "releaseStatus": "completed"
      }
    }
  }
}
```

The App Store Connect API key and the Google service account key are stored as EAS credentials or provided by path from CI secrets, never committed.

### EAS Workflow: deploy to production

```yaml
# .eas/workflows/deploy-production.yml
name: Deploy to production

on:
  push:
    branches: ['main']

jobs:
  fingerprint:
    name: Fingerprint
    type: fingerprint
    environment: production

  get_android_build:
    name: Find Android build with this fingerprint
    needs: [fingerprint]
    type: get-build
    params:
      platform: android
      profile: production
      fingerprint_hash: ${{ needs.fingerprint.outputs.android_fingerprint_hash }}

  get_ios_build:
    name: Find iOS build with this fingerprint
    needs: [fingerprint]
    type: get-build
    params:
      platform: ios
      profile: production
      fingerprint_hash: ${{ needs.fingerprint.outputs.ios_fingerprint_hash }}

  # Native layer changed: no build has this fingerprint yet.
  build_android:
    name: Build Android
    needs: [get_android_build]
    if: ${{ !needs.get_android_build.outputs.build_id }}
    type: build
    params:
      platform: android
      profile: production

  build_ios:
    name: Build iOS
    needs: [get_ios_build]
    if: ${{ !needs.get_ios_build.outputs.build_id }}
    type: build
    params:
      platform: ios
      profile: production

  submit_android:
    name: Submit Android to Play internal track
    needs: [build_android]
    type: submit
    params:
      build_id: ${{ needs.build_android.outputs.build_id }}

  testflight_ios:
    name: Send iOS build to TestFlight
    needs: [build_ios]
    type: testflight
    params:
      build_id: ${{ needs.build_ios.outputs.build_id }}
      internal_groups: ['QA']

  # Only JavaScript changed: a compatible store build exists, ship an update to it.
  update_android:
    name: Publish Android update
    needs: [get_android_build]
    if: ${{ needs.get_android_build.outputs.build_id }}
    type: update
    params:
      channel: production
      platform: android
      rollout_percentage: 10      # start small, raise after checking crash-free rate
      message: 'Main ${{ github.sha }}'

  update_ios:
    name: Publish iOS update
    needs: [get_ios_build]
    if: ${{ needs.get_ios_build.outputs.build_id }}
    type: update
    params:
      channel: production
      platform: ios
      rollout_percentage: 10
      message: 'Main ${{ github.sha }}'
```

Two things a reviewer should notice. Each platform decides independently, because a change in an iOS-only config plugin changes only the iOS fingerprint. And the update starts as a 10% rollout, so a bad JavaScript change reaches a tenth of users before someone raises it with `eas update:edit` or an `update-rollout` job. Until that rollout is finished or reverted, the next merge with the same fingerprint cannot publish: only one rollout can be active per branch, platform and runtime version, so the update job stops with an error unless the CLI is told to end the active rollout (`--force-end-active-rollout`).

> [!WARNING]
> Publishing every merge to production as an OTA update is continuous delivery to users, with no QA step. Many teams publish merges to a `staging` or `beta` channel automatically and promote to `production` from a release branch, a tag, or after a `require-approval` job. Decide this as a release policy, not as a side effect of a YAML file.

### EAS Workflow: preview update for every branch

```yaml
# .eas/workflows/preview-update.yml
name: Preview update

on:
  push:
    branches: ['**', '!main']   # ** also matches names with a slash, such as feature/basket

jobs:
  publish_preview_update:
    name: Publish preview update
    type: update
    environment: preview
    params:
      branch: ${{ github.ref_name }}   # one EAS branch per Git branch
      message: 'Preview ${{ github.sha }}'
```

Testers with a preview or development build open the EAS branch for the pull request and get its JavaScript immediately. If the fingerprint of the branch differs from the installed build, the update will not be offered to it, which is correct: that PR needs a new build.

### GitHub Actions: checks on Linux, EAS for native

```yaml
# .github/workflows/ci.yml
name: CI

on:
  pull_request:
  push:
    branches: [main]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  checks:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx tsc --noEmit
      - run: npx eslint . --max-warnings 0
      - run: npx expo-doctor          # dependency versions that match the SDK
      - run: npx jest --ci --shard=${{ matrix.shard }}/3 --reporters=default --reporters=jest-junit
    strategy:
      matrix:
        shard: [1, 2, 3]

  fingerprint-diff:
    # Tell reviewers whether this PR needs a native build.
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - name: Compare fingerprints with the base branch
        run: |
          # Check out the base commit in a separate folder so files added by the PR do not leak in.
          git worktree add ../base ${{ github.event.pull_request.base.sha }}
          (cd ../base && npm ci)
          HEAD_HASH=$(node scripts/fingerprint-hash.mjs .)
          BASE_HASH=$(node scripts/fingerprint-hash.mjs ../base)
          if [ "$HEAD_HASH" != "$BASE_HASH" ]; then
            echo "::warning::This PR changes the native layer. It needs a new build and cannot ship as an OTA update."
          fi

  eas-build:
    if: github.event_name == 'push'
    needs: checks
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - uses: expo/expo-github-action@v8
        with:
          eas-version: latest
          token: ${{ secrets.EXPO_TOKEN }}   # robot account token, not a personal one
      # Builds run on EAS machines; this runner only starts them.
      - run: eas build --platform all --profile production --non-interactive --no-wait
```

```javascript
// scripts/fingerprint-hash.mjs: print the project fingerprint hash for the folder given.
import path from 'node:path';
import { createFingerprintAsync } from '@expo/fingerprint';

// An absolute path: with "." the same project gets another hash than through "../base".
const projectRoot = path.resolve(process.argv[2] ?? '.');
// Same library EAS uses; options and presets come from fingerprint.config.js if present.
const fingerprint = await createFingerprintAsync(projectRoot);
console.log(fingerprint.hash);
```

The fingerprint comparison is a simple version of what the EAS `fingerprint` job does; `eas fingerprint:compare` gives a readable diff of which sources changed. Note that the expensive iOS work never touches a `macos` runner here.

### GitHub Actions: bare Android release with Gradle caching

```yaml
# .github/workflows/android-release.yml (excerpt)
jobs:
  android:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    environment: play-internal            # protection rules gate the secrets below
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - uses: actions/setup-java@v4
        with:
          distribution: zulu
          java-version: '17'              # the JDK your React Native and Gradle versions require
      - uses: gradle/actions/setup-gradle@v4   # caches Gradle dependencies and build cache
      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: '3.3'
          bundler-cache: true
      - name: Restore upload keystore
        run: echo "$UPLOAD_KEYSTORE_BASE64" | base64 --decode > android/app/upload.keystore
        env:
          UPLOAD_KEYSTORE_BASE64: ${{ secrets.UPLOAD_KEYSTORE_BASE64 }}
      - name: Build and upload to Play internal testing
        run: bundle exec fastlane android internal
        env:
          UPLOAD_STORE_PASSWORD: ${{ secrets.UPLOAD_STORE_PASSWORD }}
          UPLOAD_KEY_ALIAS: ${{ secrets.UPLOAD_KEY_ALIAS }}
          UPLOAD_KEY_PASSWORD: ${{ secrets.UPLOAD_KEY_PASSWORD }}
          PLAY_JSON_KEY: ${{ secrets.PLAY_JSON_KEY }}
          SENTRY_AUTH_TOKEN: ${{ secrets.SENTRY_AUTH_TOKEN }}
```

### Fastfile for both platforms

```ruby
# fastlane/Fastfile
PACKAGE = "com.example.rides"

platform :android do
  desc "Build the prod release bundle and upload it to the internal track"
  lane :internal do
    validate_play_store_json_key(json_key_data: ENV.fetch("PLAY_JSON_KEY"))

    # Next versionCode = highest code on any track + 1, so parallel branches never collide.
    codes = %w[internal alpha beta production].flat_map do |track|
      google_play_track_version_codes(
        package_name: PACKAGE, track: track, json_key_data: ENV.fetch("PLAY_JSON_KEY")
      )
    end
    next_code = (codes.max || 0) + 1

    ENV["VERSION_CODE"] = next_code.to_s   # read by defaultConfig in android/app/build.gradle
    gradle(
      project_dir: "android",
      task: "bundle",
      flavor: "prod",
      build_type: "Release",
      properties: {
        "RIDES_UPLOAD_STORE_FILE" => "upload.keystore",
        "RIDES_UPLOAD_STORE_PASSWORD" => ENV.fetch("UPLOAD_STORE_PASSWORD"),
        "RIDES_UPLOAD_KEY_ALIAS" => ENV.fetch("UPLOAD_KEY_ALIAS"),
        "RIDES_UPLOAD_KEY_PASSWORD" => ENV.fetch("UPLOAD_KEY_PASSWORD")
      }
    )

    upload_to_play_store(
      package_name: PACKAGE,
      track: "internal",
      aab: lane_context[SharedValues::GRADLE_AAB_OUTPUT_PATH],
      json_key_data: ENV.fetch("PLAY_JSON_KEY"),
      skip_upload_metadata: true,
      skip_upload_images: true,
      skip_upload_screenshots: true
    )
  end

  desc "Promote internal to production as a staged rollout"
  lane :promote do |options|
    upload_to_play_store(
      package_name: PACKAGE,
      track: "internal",
      track_promote_to: "production",
      rollout: options.fetch(:rollout, "0.05"),   # 5% of users first
      json_key_data: ENV.fetch("PLAY_JSON_KEY"),
      skip_upload_changelogs: false
    )
  end
end

platform :ios do
  before_all { setup_ci if ENV["CI"] }

  desc "Archive and send to TestFlight internal testers"
  lane :beta do
    api_key = app_store_connect_api_key(
      key_id: ENV.fetch("ASC_KEY_ID"),
      issuer_id: ENV.fetch("ASC_ISSUER_ID"),
      key_content: ENV.fetch("ASC_KEY_P8_BASE64"),
      is_key_content_base64: true
    )
    match(type: "appstore", readonly: true, api_key: api_key)
    increment_build_number(
      xcodeproj: "ios/Rides.xcodeproj",
      build_number: latest_testflight_build_number(api_key: api_key) + 1
    )
    build_app(
      workspace: "ios/Rides.xcworkspace",
      scheme: "Rides",
      configuration: "Release",
      export_method: "app-store"
    )
    upload_to_testflight(api_key: api_key, skip_waiting_for_build_processing: true)
  end
end
```

The Android lane computes the next `versionCode` from Play itself and passes it in the `VERSION_CODE` environment variable, which `defaultConfig.versionCode` reads (see the Build Configuration, Environments and Signing topic), so no file is edited.

### EAS Build hooks and an npm script for source maps

```json
{
  "scripts": {
    "eas-build-post-install": "node scripts/generate-licenses.mjs",
    "eas-build-on-success": "node scripts/notify-build.mjs",
    "eas-build-on-error": "node scripts/notify-build.mjs --failed",
    "typecheck": "tsc --noEmit",
    "lint": "eslint . --max-warnings 0",
    "test": "jest"
  }
}
```

EAS runs these scripts by name at the matching point of the build, with the build's environment variables available. Keep them fast and idempotent, and never print secret values from them.

## Pitfalls and interview traps

> [!TRAP]
> "Every pull request builds both apps." That is the most expensive possible pipeline: 20 to 40 minutes of macOS and Linux time per push, most of it rebuilding a native layer that did not change. Fingerprint first, then build only what changed and ship JavaScript-only changes as preview updates.

> [!TRAP]
> "The fingerprint matched, so the OTA update is safe." The fingerprint proves the **native interface** is unchanged. It does not prove the JavaScript works: an update can still crash on launch, break a flow or call a backend endpoint older builds never had. Updates need the same tests and a staged rollout as binaries.

> [!WARNING]
> Workflows triggered by `pull_request_target` in GitHub Actions run with the base repository's secrets while checking out code you may then build from a fork. Combining that trigger with a checkout of the PR head and a step that has `EXPO_TOKEN` or signing secrets lets anyone with a fork publish updates or exfiltrate keys. Since 2 December 2026 GitHub blocks the trigger by default in public repositories, so do not allow it again to get a preview job working. Use `pull_request` for untrusted code and keep secret-using jobs on protected branches.

> [!TRAP]
> "We use a developer's Expo account token in CI." When that person leaves, releases break, and the token has every permission they had. Use a robot account token with the narrowest role, stored as a CI secret, and rotate it.

> [!TRAP]
> "Caching `node_modules` made CI fast." Caching `node_modules` directly breaks when native build artefacts, postinstall output or the Node version differ, and hides lockfile drift. Cache the package manager's download cache keyed by the lockfile and run a frozen install; it is nearly as fast and always correct.

> [!WARNING]
> Running `expo prebuild` in CI with different environment variables than the build profile (for example without `APP_VARIANT`) produces a different native project than the one EAS fingerprinted and built. The symptom is "the fingerprint says no native change, but the update crashes the store build". Fingerprint and build with the same environment.

> [!TRAP]
> "Source maps are uploaded for store builds, so we are covered." Every OTA update is a new bundle with new source maps. If the update job does not upload them (for example the EAS `update` job's `upload_sentry_sourcemaps` parameter or a post-publish step), every JavaScript crash after the first update is unreadable.

## Interview questions

### Q1. Walk me through a CI/CD pipeline for a React Native app.

On every pull request, a Linux job installs dependencies from the lockfile with a cache, runs the TypeScript compiler, ESLint and Jest in shards, and checks dependency versions. A second step computes the fingerprint of the native layer and compares it with the base branch. If nothing native changed, the PR publishes a preview OTA update to a branch named after it, so QA can load it into the existing preview build. If native changed, it builds an internal preview binary and comments the install link, and I may run a Maestro smoke set against it.

On merge to main, the same fingerprint decides what ships. If a production build with that fingerprint exists, the pipeline publishes an update to a staging or beta channel, and promotion to production happens from a release branch with a staged rollout. If no build matches, it builds production binaries with an auto-incremented build number, uploads source maps and dSYMs, and submits to TestFlight and the Play internal track; from there the release goes through review and staged store rollouts. Secrets live in protected CI environments or EAS credentials, and nothing secret is ever inlined into the bundle.

### Q2. What is the fingerprint and why does CI care?

It is a hash of everything that can affect the native runtime of the app: native project files or the config that generates them, the versions of native dependencies and autolinked modules, config plugins and the relevant parts of the app config. Two builds with the same fingerprint have the same native interface, so JavaScript built for one runs on the other.

CI cares because the fingerprint turns "do we need a native build?" from a judgement call into a check. If the fingerprint matches an existing build, we skip 20 minutes of native compilation and ship an update; if it changed, we must build and go through the stores. And when the runtime version policy is `fingerprint`, the same hash decides which builds receive which updates, so the pipeline's decision and the update compatibility rule can never disagree.

### Q3. How does EAS Build work, and when would you not use it?

The CLI uploads the project, a fresh VM installs Node and dependencies, loads environment variables for the profile, evaluates the app config, runs prebuild if the native folders are generated, sets the build number, downloads signing credentials and runs Gradle or `xcodebuild`, which bundle the JavaScript and compile Hermes bytecode. Hooks such as `eas-build-post-install` let me run my own steps.

I would not use it, or would use `eas build --local` on my own runners, when policy forbids sending source code to a third party, when we need special hardware or network access during the build, when build volume makes self-hosted machines clearly cheaper and someone will own them, or when a large brownfield native app has build steps EAS cannot express. For most Expo and many bare apps it removes a large amount of CI maintenance, especially iOS signing and Xcode upgrades.

### Q4. Explain EAS Workflows and the fingerprint, get-build, build-or-update pattern.

EAS Workflows are YAML files in `.eas/workflows` triggered by GitHub events, made of jobs such as `fingerprint`, `get-build`, `build`, `submit`, `update` and `maestro`, connected with `needs`, `after` and `if` conditions that read previous jobs' outputs.

The pattern: a `fingerprint` job computes the Android and iOS hashes. A `get-build` job per platform searches for a build of the production profile with that hash. If it returns a `build_id`, only JavaScript changed, so an `update` job publishes an OTA update to the channel. If it returns nothing, a `build` job creates a new binary and a `submit` or `testflight` job sends it to the stores. Each platform decides independently. The result is that engineers never decide by hand whether a change "needs a store release"; the pipeline knows.

### Q5. When would you choose GitHub Actions with fastlane over EAS?

For a bare React Native app inside a larger monorepo where backend and web already run on GitHub Actions and the team wants one CI system, one place for secrets and full control over caching and machines. Also when a native team already maintains fastlane lanes, match and store metadata, when the app has unusual native build steps, or when cost at high build volume favours self-hosted runners. The price is ownership: Xcode upgrades, runner images, CocoaPods or Swift Package Manager caching, signing on fresh machines and store API changes are now ours. A hybrid is common: Actions for checks and orchestration, EAS for native builds and updates, fastlane for metadata and screenshots.

### Q6. How do you keep React Native CI fast and cheap?

Measure first, then cut by stage. Run everything that only needs Node on Linux and fail fast before any macOS job starts. Cache the package manager download cache by lockfile, Gradle with the official setup action, and CocoaPods or Swift Package Manager checkouts by their lock files. Cancel superseded runs with concurrency groups. Shard Jest. Fingerprint so that JavaScript-only PRs never build natively and ship as preview updates instead. Build iOS only when the iOS fingerprint changed, and do it on EAS or on Apple silicon machines rather than slow hosted runners. Keep end-to-end tests to a smoke set on PRs and the full suite nightly. React Native's own precompiled iOS binaries since 0.84 and Expo's prebuilt Android libraries in SDK 58 already removed a large part of native compile time, so upgrades are also a performance lever.

### Q7. How do you give QA and product a build for every pull request?

Two paths, chosen by the fingerprint. If the PR does not change the native layer, publish an EAS Update to a branch named after the Git branch; testers who have the preview or development build open that branch from a link or QR code and run the PR's code in seconds. If the PR changes native code, build an internal distribution binary, an APK for Android and an ad hoc build for registered iOS devices or a simulator build for designers, and post the install link on the PR. A comment bot keeps one up-to-date comment per PR with both the update link and the build link. Preview branches are deleted when the PR closes so the dashboard stays clean.

### Q8. What is wrong with this workflow?

```yaml
on: pull_request_target
jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - run: npm ci
      - run: npx eas-cli update --channel production --auto --non-interactive
        env:
          EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}
```

Three serious problems. First, `pull_request_target` runs with the repository's secrets, and the job checks out and runs code from the PR head, which may come from a fork: `npm ci` runs install scripts from that untrusted code, and the next step loads its app config and Metro config with `EXPO_TOKEN` in the environment, so anyone can steal the token. Second, it publishes every pull request to the **production** channel, so unreviewed code reaches every user's next launch. Third, there is no fingerprint check, so a PR that changes native code would publish an update that crashes store builds if the runtime version is set manually. The fix is `pull_request` without secrets for untrusted code, preview updates to a per-branch EAS branch from a trusted workflow, and production publishing only from protected branches with a rollout.

### Q9. How does signing work for React Native in CI?

For iOS it is the same as native: a fresh machine needs the distribution certificate, private key and provisioning profiles. With EAS the credentials are stored on Expo's servers and downloaded per build, and the build uses an App Store Connect API key, not a personal Apple ID. With fastlane, `setup_ci` creates a temporary keychain and `match` in read-only mode installs the identity from an encrypted store. For Android, the upload keystore is either stored in EAS credentials or kept base64-encoded in a CI secret, decoded into the workspace, and passed to Gradle with passwords as properties. In both cases no build depends on a laptop, CI has read-only access, and the private keys are never in the repository.

### Q10. How do you number builds when several branches build in parallel?

The number must be monotonic across everything ever uploaded, so it cannot come from the branch. Options: EAS remote versioning with `autoIncrement`, which keeps one counter per platform on Expo's servers; asking the stores, as in fastlane's `latest_testflight_build_number` plus one and the maximum of `google_play_track_version_codes` across tracks plus one; or a timestamp-derived integer, which is monotonic by construction but must fit Android's `versionCode` limit of 2100000000. Commit counts fail because squash merges and parallel branches produce duplicates. Whatever the source, CI tags the commit with version and build after upload.

### Q11. What gates do you put in a React Native pipeline?

Merge gates: typecheck with no errors, ESLint with zero warnings on changed files, Jest green, a coverage floor on core modules, dependency checks such as `expo-doctor`, and a bundle size budget for the JavaScript bundle. Release gates: release builds of every variant compile and launch, the end-to-end smoke suite passes on real or emulated devices, no new crash signatures in internal builds, startup time within budget on a reference device, store metadata and privacy declarations complete. OTA gates: the update was tested on a build with the same runtime version, it starts as a percentage rollout, and source maps were uploaded. Each gate has an owner and a documented way to fix it, otherwise it becomes noise.

### Q12. Where do the secrets live, and which secrets does the app itself get?

The pipeline's secrets, the Expo robot token, App Store Connect API key, match passphrase, Android keystore and passwords, Play service account and crash reporter token, live in EAS credentials, EAS secret-visibility variables or the CI's secret store, scoped to protected branches and environments with reviewers, and unavailable to forks. The app itself gets no secrets at all: everything inlined into the bundle or the native config is public. If a third-party SDK needs a key, it must be a client key designed to be public and restricted by bundle ID and signing certificate in the provider's console.

### Q13. How do you run end-to-end tests in CI for React Native?

Against a release build, because debug builds load JavaScript from Metro and are too slow and different. Detox is gray-box: it is compiled into a test build, synchronises with the JavaScript thread and the network, and needs a dedicated build per platform. Maestro is black-box: YAML flows drive any installed build, so it fits a pipeline that already produces preview builds, and EAS Workflows has a `maestro` job for it. On PRs I run a short smoke set only when the PR touches critical flows; the full suite runs nightly and on release branches. Flaky tests are quarantined with an owner. Covered in depth in the End-to-End Testing with Detox and Maestro topic.

### Q14. How does this compare with Xcode Cloud and fastlane for a native iOS app, or Codemagic for Flutter?

The stages are the same: checks, build, sign, test, distribute, review, staged rollout. Xcode Cloud gives zero-setup signing and tight TestFlight integration but only builds Apple platforms, so a React Native team would still need Android elsewhere and would have to install Node in `ci_post_clone.sh`. Codemagic is the closest analogue to EAS for Flutter: hosted mobile machines, signing management, YAML workflows, and it also builds React Native. fastlane is identical everywhere. The real difference is the OTA path: in React Native the pipeline routinely ships JavaScript-only changes without a store build, so it needs a fingerprint step and an update job, which a native iOS pipeline never has and a Flutter pipeline has only with Shorebird.

### Q15. A build passed on EAS but the update published from GitHub Actions crashes it on launch. What happened?

The update was built against a different native layer than the binary. Likely causes: the runtime version is a manual string that nobody bumped when a native dependency changed; the update was published from a branch whose native dependencies differ; or GitHub Actions evaluated the app config with different environment variables (no `APP_VARIANT`, a different `--environment`), so plugins, identifiers or JavaScript config differ. I would compare the fingerprint of the build with the update's source using `eas fingerprint:compare`, roll back the update immediately, and fix the process: use the `fingerprint` runtime policy, publish updates from the same workflow and environment as builds, and block publishing when the fingerprint does not match a known build.

### Q16. A senior question: design the CI/CD for a 30-engineer React Native team with a weekly release train.

Main is always releasable; unfinished work is behind flags. Every PR gets Linux checks under ten minutes, a fingerprint verdict, and a preview update or build. Merges to main publish to a `staging` channel automatically and the internal staging builds pick them up. On Monday the release manager (rotating) cuts `release/5.12`; the pipeline fingerprints it. If the native layer changed since the last store release, it builds production binaries, submits them to TestFlight and Play internal, and after regression they go to review with Apple's phased release and a Play staged rollout. If the native layer did not change, the release is an OTA update to the `production` channel with a 5% rollout raised over two days against crash-free and business metrics. Hotfixes are cherry-picked to the release branch and follow the same fingerprint rule. Ownership: a platform team owns the workflows, runners, credentials and budgets; feature teams own their tests. Metrics: PR feedback time, main green rate, lead time to users, update adoption, crash-free rate per update.

### Q17. A senior question: your CI bill doubled in six months. How do you bring it down?

First get data: minutes and cost per job, per platform, per trigger. The usual culprits are iOS builds on every PR, no cancellation of superseded runs, missing or broken caches (a cache key that includes the run number never hits), full end-to-end suites on every push, and duplicated work between GitHub Actions and EAS. Fixes in order of payoff: fingerprint gating so native builds only happen when native changed; concurrency cancellation; correct cache keys; moving checks to Linux; nightly instead of per-PR for slow suites; and upgrading React Native and Expo to get precompiled binaries. Then put a budget and a dashboard in place so cost regressions are visible in the week they happen, not six months later.

### Q18. A senior question: you are moving a bare app from Bitrise and fastlane to EAS. How do you de-risk it?

Run both in parallel. First, make EAS build the app as it is (EAS builds bare projects), with the same signing identity: import the existing certificate, profiles and upload keystore into EAS credentials rather than creating new ones, so the binaries are interchangeable. Compare artefacts from both systems for size, entitlements, permissions, version numbers and startup time. Move distribution next: EAS Submit to TestFlight and the internal track for a few releases while the old pipeline remains the fallback. Only then move OTA (if any) and adopt Workflows. The ready-made `fingerprint` job does not support committed native folders, so a bare app computes the hash in a script with `@expo/fingerprint`. Keep fastlane for things EAS does not replace, such as screenshots and metadata. The team-level work is documentation and a clear switch-over date, plus deleting the old pipeline afterwards so nobody maintains two.

## Problem solving

### Problem 1: Cut a 45-minute pipeline to under 15

A team's PR pipeline runs on `macos-latest` for everything: `npm install`, lint, Jest, an iOS simulator build, an Android build and the full Detox suite on both platforms. It takes 45 minutes and costs a lot. Redesign it.

#### Solution

1. Move install, typecheck, lint and Jest to `ubuntu-latest` with `actions/setup-node` caching and `npm ci`; shard Jest three ways. About 4 to 6 minutes, and it fails fast.
2. Add a fingerprint step comparing the PR with its base. If the native layer is unchanged (most PRs), skip both native builds and publish a preview update instead. About 1 minute.
3. When the native layer changed, build Android on Linux with Gradle caching, and iOS on EAS or a faster Apple silicon runner, in parallel, using a release configuration for testing.
4. Replace the full Detox suite on PRs with a smoke set of five critical flows, run only when relevant paths change; run the full suite nightly and on release branches.
5. Add `concurrency` with `cancel-in-progress` for PRs.

Typical result: JavaScript-only PRs finish in about 6 to 8 minutes on Linux with zero macOS minutes; native PRs finish in about 15 to 20 minutes with parallel platform builds. Track the median and 90th percentile weekly so it does not regress.

### Problem 2: Write the release-branch workflow

Write an EAS workflow that runs on pushes to `release/*`: it waits for approval, then for each platform either submits a new build or publishes an update to the `production` channel at 5%, and finally posts to Slack whatever happened.

#### Solution

```yaml
# .eas/workflows/release.yml
name: Release

on:
  push:
    branches: ['release/*']

jobs:
  approve:
    name: Release manager approval
    type: require-approval

  fingerprint:
    needs: [approve]
    type: fingerprint
    environment: production

  get_ios:
    needs: [fingerprint]
    type: get-build
    params:
      platform: ios
      profile: production
      fingerprint_hash: ${{ needs.fingerprint.outputs.ios_fingerprint_hash }}

  get_android:
    needs: [fingerprint]
    type: get-build
    params:
      platform: android
      profile: production
      fingerprint_hash: ${{ needs.fingerprint.outputs.android_fingerprint_hash }}

  build_ios:
    needs: [get_ios]
    if: ${{ !needs.get_ios.outputs.build_id }}
    type: build
    params:
      platform: ios
      profile: production

  build_android:
    needs: [get_android]
    if: ${{ !needs.get_android.outputs.build_id }}
    type: build
    params:
      platform: android
      profile: production

  submit_ios:
    needs: [build_ios]
    type: submit
    params:
      build_id: ${{ needs.build_ios.outputs.build_id }}

  submit_android:
    needs: [build_android]
    type: submit
    params:
      build_id: ${{ needs.build_android.outputs.build_id }}

  update_ios:
    needs: [get_ios]
    if: ${{ needs.get_ios.outputs.build_id }}
    type: update
    params:
      channel: production
      platform: ios
      rollout_percentage: 5
      message: 'Release ${{ github.ref_name }}'

  update_android:
    needs: [get_android]
    if: ${{ needs.get_android.outputs.build_id }}
    type: update
    params:
      channel: production
      platform: android
      rollout_percentage: 5
      message: 'Release ${{ github.ref_name }}'

  notify:
    # after: runs when these finish, whether they succeeded, failed or were skipped.
    after: [submit_ios, submit_android, update_ios, update_android]
    type: slack
    params:
      webhook_url: ${{ env.SLACK_RELEASE_WEBHOOK }}
      message: 'Release ${{ github.ref_name }}: iOS submit ${{ after.submit_ios.status }}, Android submit ${{ after.submit_android.status }}, iOS update ${{ after.update_ios.status }}, Android update ${{ after.update_android.status }}'
```

Points to explain: approval comes before any paid work; each platform takes its own path; the update starts at 5% and someone raises it after checking metrics; `after` is used for the notification so failures are reported too. The webhook URL is an EAS environment variable with sensitive or secret visibility, not a literal in the file.

### Problem 3: Decide what ships for each change

For each change on a release branch, say whether it needs a store build or can ship as an OTA update, assuming the `fingerprint` runtime policy: (a) a copy change in a translation file, (b) upgrading `react-native-reanimated` from 4.7 to 4.8, (c) adding the camera permission text to `app.config.ts`, (d) a new screen built only from existing components, (e) bumping `version` from 5.12.0 to 5.12.1 in Expo SDK 58, (f) a `patch-package` patch to a native file inside a library.

#### Solution

| Change | Ships as | Why |
| --- | --- | --- |
| (a) Translation copy | OTA update | JavaScript asset only; fingerprint unchanged |
| (b) Reanimated minor upgrade | Store build | Native module version changed; the fingerprint changes and old binaries must not receive JS that expects the new native code |
| (c) Permission text | Store build | Lives in Info.plist and the manifest; native config cannot change over the air |
| (d) New screen from existing components | OTA update | Pure JavaScript, as long as it uses no native module the build lacks |
| (e) Version bump in SDK 58 | OTA update, but usually paired with a store release | Since SDK 58 the `balanced` fingerprint preset ignores version fields, so the runtime version does not change |
| (f) Patch to native code in a library | Store build, and verify the fingerprint saw it | With the `balanced` preset, native modules are hashed by name and version, so the edit inside `node_modules` is invisible. The fingerprint does hash the project's `patches/` folder, where `patch-package` writes, but not patches kept elsewhere (Yarn's `.yarn/patches`, a monorepo root); add those as extra sources and check with `eas fingerprint:compare` |

Case (f) is the trap: the automatic decision is only as good as what the fingerprint hashes, so a senior engineer knows its blind spots.

## Recap

- A React Native pipeline has three toolchains and one extra capability: shipping JavaScript-only changes as OTA updates without a store build.
- Run Node-only work (typecheck, lint, Jest) on Linux, fail fast, cache by lockfile, cancel superseded runs; spend macOS minutes only on iOS native work.
- The fingerprint hashes everything that can affect the native runtime; CI uses it to choose between building and updating, and with the `fingerprint` policy it is also the runtime version.
- EAS Build runs install, prebuild, versioning, signing and the native build on fresh VMs; EAS Submit uploads to the stores; EAS Workflows chains `fingerprint`, `get-build`, `build`, `submit`, `update`, `maestro` and approval jobs.
- fastlane works as in native apps and fits bare projects and metadata management; GitHub Actions is the usual home for checks and orchestration.
- Preview updates (native unchanged) and preview builds (native changed) give QA something to install for every PR.
- Secrets live in EAS credentials or protected CI environments, never in forks' reach and never in the bundle; use robot tokens and API keys, not personal accounts.
- Every binary and every OTA update needs its source maps (and every binary its dSYMs) uploaded, or crashes become unreadable.
