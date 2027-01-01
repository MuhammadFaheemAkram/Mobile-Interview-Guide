---
title: CI/CD Pipelines
summary: Pipeline stages, GitHub Actions and Codemagic for Flutter, fastlane signing and store uploads, beta distribution, release trains, staged rollouts, Shorebird code push, secrets, speed and quality gates.
level: senior
tags: [flutter, ci-cd, github-actions, codemagic, fastlane, shorebird, release, monorepo]
checked: 2026-12-23
---

## Overview

At 09:20 the product manager writes: "5.2 crashes when I open my orders. Please roll back to 5.1." The backend team did exactly that with the server last week, and it took four minutes. The app is different. The rollout on Google Play can stop at 20 percent, but those phones keep 5.2, because neither store sends an old version back to a device. Even the old code needs a new build with a higher version number, and a review. The manager asks the right question: "What should we have had ready yesterday?"

The answer is most of this page. You build for two platforms with different toolchains (one only on macOS), sign with credentials that must never leak, upload to two stores with reviews, and you **cannot roll back** a binary once users installed it. A good pipeline makes releases boring: every merge is analysed and tested in minutes, every release candidate is built, signed and distributed the same way, and production rollouts are gradual and reversible through flags.

Senior interviews ask you to design such a pipeline, cut its running time, handle signing and secrets, and explain how release trains, staged rollouts and code push fit together.

## How it works under the hood

### Pipeline stages

```mermaid
flowchart LR
  A["Pull request"] --> B["Format and analyze"]
  B --> C["Unit, widget and golden tests"]
  C --> D["Build check: debug or unsigned"]
  D --> E["Merge to main"]
  E --> F["Build signed release candidates"]
  F --> G["Upload symbols"]
  G --> H["Beta: Firebase App Distribution, TestFlight, Play internal"]
  H --> I["Release train cut and QA"]
  I --> J["Store submission"]
  J --> K["Staged rollout with monitoring"]
```

| Stage | Runs on | Goal | Typical budget |
| --- | --- | --- | --- |
| Static checks | Linux | `dart format`, `flutter analyze`, custom lints | 1 to 2 min |
| Tests | Linux, sharded | Unit, widget, goldens (pinned Linux image) | 3 to 8 min |
| Build check | Linux for Android, macOS for iOS (sometimes only nightly) | Native build still compiles | 5 to 15 min |
| Release build | Linux and macOS | Signed AAB and IPA, symbols archived | 10 to 25 min |
| Distribution | Any | Testers and stores receive the build | Minutes, then store processing |

Linux runners are cheaper and faster to start; macOS runners are needed for anything Xcode. A common optimisation is to run iOS builds only on main, on release branches, or when files under `ios/` or plugin dependencies change.

### Distribution channels

| Channel | Platform | Use |
| --- | --- | --- |
| Firebase App Distribution | Android and iOS (ad hoc or enterprise) | Fast internal builds for QA, any branch |
| TestFlight | iOS | Internal testers (no review) and external testers (beta review) |
| Play internal testing | Android | Up to a limited set of internal testers, available within minutes |
| Play closed and open testing | Android | Larger beta groups |
| Production with staged rollout | Both | Gradual release: Play percentage rollout, App Store phased release over seven days |

### Release trains

A **release train** ships on a fixed schedule (for example weekly or every two weeks): the release branch is cut at a set time, whatever is merged and ready goes, unfinished work stays behind flags. It replaces "release when feature X is ready" with predictable cadence, smaller diffs per release, and easier incident analysis. Hotfixes are cherry-picked onto the release branch and shipped as a patch version.

### Code push with Shorebird

**Shorebird** lets you publish over-the-air **patches** to the Dart code of a released build. You create a release with `shorebird release` (which builds the binary you submit to the stores), then later `shorebird patch` to ship changed Dart code to users of that release. On iOS patched Dart code runs in Shorebird's interpreter; on Android it runs natively.

| Can be patched | Cannot be patched (needs a store release) |
| --- | --- |
| Dart code, including pure Dart packages | Native code: Kotlin, Java, Swift, Objective-C, plugin native code |
| Flutter assets declared in `pubspec.yaml` (on Android and iOS releases built with Flutter 3.50.2 or newer, within size limits), including updates to fonts already in the release | Native resources: launcher icons, splash screens, `Info.plist` and manifest changes |
|  | New font families or weights, the Flutter version itself |

Store policy: Google Play's rules exempt code that runs in a virtual machine or interpreter, and Apple's Developer Program License Agreement, section 3.3.1(B), allows downloaded interpreted code that does not change the app's primary purpose, bypass OS security or create a storefront. App Review guideline 2.5.2 is stricter: no downloaded code that introduces or changes features. In practice, use patches for bug fixes and small changes, not for shipping new features that would need review.

## Code examples

### GitHub Actions: pull request checks

```yaml
# .github/workflows/ci.yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

concurrency:
  # Cancel superseded pull request runs to save minutes, but let runs on main finish.
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  checks:
    runs-on: ubuntu-24.04 # Pinned: golden images depend on the environment
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v7

      - uses: subosito/flutter-action@v2
        with:
          channel: stable
          flutter-version: 3.50.2
          cache: true # Caches the Flutter SDK and the pub cache between runs

      - run: flutter pub get
      - run: dart format --output=none --set-exit-if-changed .
      - run: flutter analyze --fatal-infos
      - run: flutter test --coverage --reporter=github

      - name: Coverage must not drop
        run: ./tool/check_coverage.sh coverage/lcov.info 78

      - name: Upload golden failures
        if: failure()
        uses: actions/upload-artifact@v7
        with:
          name: golden-failures
          path: '**/test/**/failures/'
```

### GitHub Actions: release builds

```yaml
# .github/workflows/release.yaml
name: Release

on:
  push:
    tags: ['v*'] # Tag v4.12.0 on the release branch starts a release build

jobs:
  android:
    runs-on: ubuntu-latest
    environment: production # Protected environment: required reviewers, scoped secrets
    strategy:
      matrix:
        flavor: [staging, prod]
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: '17'
          cache: gradle
      - uses: subosito/flutter-action@v2
        with:
          channel: stable
          flutter-version: 3.50.2
          cache: true

      - name: Write signing files from secrets
        env:
          KEYSTORE_BASE64: ${{ secrets.ANDROID_UPLOAD_KEYSTORE_BASE64 }}
          KEY_PROPERTIES: ${{ secrets.ANDROID_KEY_PROPERTIES }}
        run: |
          echo "$KEYSTORE_BASE64" | base64 --decode > android/app/upload.jks
          echo "$KEY_PROPERTIES" > android/key.properties

      - name: Build app bundle
        run: |
          flutter build appbundle --release --flavor ${{ matrix.flavor }} \
            --dart-define-from-file=config/${{ matrix.flavor }}.json \
            --build-number=${{ github.run_number }} \
            --obfuscate --split-debug-info=build/symbols

      - uses: actions/upload-artifact@v7
        with:
          name: android-${{ matrix.flavor }}
          path: |
            build/app/outputs/bundle/${{ matrix.flavor }}Release/*.aab
            build/symbols/

      - uses: ruby/setup-ruby@v1 # Installs fastlane from android/Gemfile
        with:
          ruby-version: '3.3'
          bundler-cache: true
          working-directory: android

      - name: Upload to Play internal track
        if: matrix.flavor == 'prod'
        env:
          PLAY_JSON_KEY: ${{ secrets.PLAY_SERVICE_ACCOUNT_JSON }}
        run: bundle exec fastlane android internal
        working-directory: android

  ios:
    runs-on: macos-latest
    environment: production
    steps:
      - uses: actions/checkout@v7
      - uses: subosito/flutter-action@v2
        with:
          channel: stable
          flutter-version: 3.50.2
          cache: true
      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: '3.3'
          bundler-cache: true
          working-directory: ios

      - name: Sign, build and upload to TestFlight
        env:
          MATCH_PASSWORD: ${{ secrets.MATCH_PASSWORD }}
          MATCH_GIT_BASIC_AUTHORIZATION: ${{ secrets.MATCH_GIT_BASIC_AUTHORIZATION }}
          ASC_KEY_ID: ${{ secrets.ASC_KEY_ID }}
          ASC_ISSUER_ID: ${{ secrets.ASC_ISSUER_ID }}
          ASC_KEY_CONTENT: ${{ secrets.ASC_KEY_CONTENT_BASE64 }}
          BUILD_NUMBER: ${{ github.run_number }}
        run: bundle exec fastlane ios beta
        working-directory: ios

      # The runner is deleted after the job: keep the symbols for this exact build.
      - uses: actions/upload-artifact@v7
        with:
          name: ios-symbols
          path: |
            build/symbols/ios/
            build/ios/archive/*.xcarchive/dSYMs/
```

### fastlane: match, pilot and supply

```ruby
# ios/fastlane/Fastfile
default_platform(:ios)

platform :ios do
  lane :beta do
    setup_ci # Temporary keychain on CI machines

    api_key = app_store_connect_api_key(
      key_id: ENV["ASC_KEY_ID"],
      issuer_id: ENV["ASC_ISSUER_ID"],
      key_content: ENV["ASC_KEY_CONTENT"],
      is_key_content_base64: true
    )

    # Installs the App Store certificate and profile from the encrypted match storage.
    match(type: "appstore", app_identifier: "com.example.rides", readonly: true, api_key: api_key)

    # sh runs inside ios/fastlane, so ../.. is the repository root.
    sh("cd ../.. && flutter build ipa --release --flavor prod " \
       "--dart-define-from-file=config/prod.json " \
       "--build-number=#{ENV['BUILD_NUMBER']} " \
       "--obfuscate --split-debug-info=build/symbols/ios " \
       "--export-options-plist=ios/ExportOptions-prod.plist")

    # pilot: upload to TestFlight without blocking the CI job on processing.
    upload_to_testflight(
      api_key: api_key,
      ipa: Dir[File.expand_path("../../build/ios/ipa/*.ipa", __dir__)].first,
      skip_waiting_for_build_processing: true
    )
  end
end
```

```ruby
# android/fastlane/Fastfile
default_platform(:android)

platform :android do
  lane :internal do
    # supply: upload the bundle to the internal testing track.
    upload_to_play_store(
      track: "internal",
      aab: File.expand_path("../../build/app/outputs/bundle/prodRelease/app-prod-release.aab", __dir__),
      json_key_data: ENV["PLAY_JSON_KEY"],
      skip_upload_metadata: true,
      skip_upload_images: true,
      skip_upload_screenshots: true
    )
  end

  lane :promote_to_production do |options|
    # Staged rollout: start small, raise later with the same lane.
    upload_to_play_store(
      track: "internal",
      track_promote_to: "production",
      rollout: options[:rollout] || "0.05",
      json_key_data: ENV["PLAY_JSON_KEY"],
      skip_upload_changelogs: false
    )
  end
end
```

`match`, `pilot` (`upload_to_testflight`) and `supply` (`upload_to_play_store`) are the three fastlane actions most Flutter teams use.

### Codemagic

```yaml
# codemagic.yaml
workflows:
  ios-release:
    name: iOS release
    instance_type: mac_mini_m2
    max_build_duration: 60
    integrations:
      app_store_connect: Rides ASC key   # Named API key configured in Codemagic
    environment:
      flutter: 3.50.2
      xcode: latest
      ios_signing:
        distribution_type: app_store
        bundle_identifier: com.example.rides
      groups:
        - shared_config
    triggering:
      events:
        - tag
      tag_patterns:
        - pattern: 'v*'
    scripts:
      - name: Install dependencies
        script: flutter pub get
      - name: Tests
        script: flutter test
      - name: Apply signing profiles
        script: xcode-project use-profiles
      - name: Build IPA
        script: |
          flutter build ipa --release --flavor prod \
            --dart-define-from-file=config/prod.json \
            --build-number=$BUILD_NUMBER \
            --export-options-plist=/Users/builder/export_options.plist
    artifacts:
      - build/ios/ipa/*.ipa
      - /tmp/xcodebuild_logs/*.log
    publishing:
      app_store_connect:
        auth: integration
        submit_to_testflight: true
```

Codemagic's strength for Flutter is managed signing (it can fetch or create certificates and profiles through the App Store Connect API) and macOS machines ready for Flutter, at the cost of another vendor and less flexibility than a general CI.

### Beta distribution with Firebase App Distribution

```bash
# Authenticate with a service account or workload identity, never a personal token.
# An APK is simplest here: an AAB needs the same package published on Google Play and linked to Firebase.
firebase appdistribution:distribute build/app/outputs/flutter-apk/app-staging-release.apk \
  --app "$FIREBASE_ANDROID_APP_ID_STAGING" \
  --groups "qa-team,product" \
  --release-notes "Build ${BUILD_NUMBER} from ${GIT_SHA}"
```

### Shorebird release and patch

```bash
# Build the store binary through Shorebird. Extra flutter flags go after --.
shorebird release android --flavor prod -- --dart-define-from-file=config/prod.json
shorebird release ios --flavor prod -- --dart-define-from-file=config/prod.json

# Later: fix a Dart bug and patch release 4.12.0+4120 without a store update.
# Without --track=staging the patch goes straight to users on the stable track.
shorebird patch android --flavor prod --track=staging --release-version 4.12.0+4120 -- --dart-define-from-file=config/prod.json

# Try the staged patch on a device, then promote it to users.
shorebird preview --flavor prod --track staging --release-version 4.12.0+4120
shorebird patches set-track --flavor prod --release-version 4.12.0+4120 --patch-number 1 --track stable
```

### Monorepo: test only what changed

```yaml
# Step in a GitHub Actions job using melos on a pub workspace (melos is a root dev_dependency).
# actions/checkout needs fetch-depth: 0, otherwise origin/main is missing and the diff fails.
- name: Test changed packages and their dependents
  run: |
    # Dependents are added after the other filters, so every package needs a test folder.
    dart run melos exec --diff=origin/main...HEAD --include-dependents --dir-exists=test -- flutter test
```

Filter names differ slightly between melos versions; check the CLI help for your version. A path filter at job level (for example skipping the iOS job when nothing under `ios/` or the plugin graph changed) saves the most expensive minutes.

## Pitfalls and interview traps

> [!TRAP]
> "Shorebird means we can ship anything without store review." Patches only change Dart code and pubspec assets; native code, plugin upgrades with native changes, permissions, icons and the Flutter version still need a store release. Store rules also forbid changing the app's primary purpose through downloaded code. Code push is a hotfix tool, not a way around review.

> [!TRAP]
> "We roll back the release if something goes wrong." A mobile binary cannot be rolled back on users' devices. You can halt a rollout so no new users get it (on Play, even a release already at 100%), but those who installed it keep it. Real rollback tools are remote feature flags and kill switches, server-side changes, code push patches for Dart bugs, and a forced update for severe cases.

> [!WARNING]
> Secrets printed in logs: `set -x` in a script, `echo` of a variable, or a tool's verbose mode can dump keystore passwords or API keys into CI logs that many people can read. Mask secrets, avoid verbose flags in signing steps, and scope release secrets to protected environments that only run on protected branches or tags.

> [!WARNING]
> Pull request workflows from forks should not receive secrets. Running signing or deployment on untrusted code (for example through `pull_request_target` with a checkout of the fork) lets anyone exfiltrate them. Keep release jobs on tags and protected branches only.

> [!TRAP]
> "Our CI is slow because Flutter builds are slow." Usually the cause is the pipeline: no caching, running iOS builds for every pull request, running the whole monorepo suite for a one-line change, or golden tests regenerating fonts each time. Measure per step before blaming the toolchain.

## Interview questions

### Q1. Walk me through a CI/CD pipeline for a Flutter app.

On every pull request: format check, `flutter analyze` with strict lints, unit, widget and golden tests on Linux, a coverage ratchet, and a fast Android build check; iOS build checks run when iOS-relevant files change and always on main. On merge to main: the same checks, then signed builds of the internal flavor distributed through Firebase App Distribution. On the release train cut: a release branch, signed release candidates for both platforms with obfuscation, symbols uploaded to the crash reporter, uploads to TestFlight and Play internal testing, QA sign-off, store submission and a staged rollout monitored through crash-free rate and key metrics. Everything is scripted, so a release is a tag, not a person's laptop.

### Q2. How do you handle iOS code signing in CI?

The simplest reliable approach is **fastlane match**: certificates and provisioning profiles are stored encrypted in a private Git repository or cloud bucket, CI decrypts them with a secret passphrase in read-only mode, installs them into a temporary keychain (`setup_ci`), and builds. Authentication to Apple uses an **App Store Connect API key** rather than a personal Apple ID, so there are no two-factor prompts and access can be revoked independently. Managed services like Codemagic or Xcode Cloud handle this for you. Rules: no signing material in the repo in plain text, release secrets only available to protected branches and tags, and a documented process for rotating certificates before they expire.

### Q3. And Android signing?

Use **Play App Signing**: Google holds the app signing key, and you sign uploads with an upload key. The upload keystore and its passwords are stored as CI secrets (base64 for the file), written to disk during the job, referenced from `build.gradle.kts` through `key.properties`, and deleted with the runner. If the upload key leaks or is lost, it can be reset through Play Console, which is much less severe than losing the app signing key. The Play service account used for uploads has the minimum permissions needed.

### Q4. Explain release trains and staged rollouts.

A **release train** ships on a fixed schedule: the branch is cut at a known time, whatever is merged and behind flags ships, and fixes for the candidate are cherry-picked. It keeps releases small and predictable and decouples feature readiness from release dates. A **staged rollout** releases a build to a percentage of users first: Play supports explicit percentages that you raise over time, and the App Store's **phased release** increases automatic updates over seven days and can be paused. You watch crash-free users, ANRs, key business metrics and support tickets at each step, and halt if anything regresses. Together they reduce the blast radius of every release.

### Q5. What is Shorebird and what are its limits?

**Shorebird** is code push for Flutter. You build store binaries with `shorebird release`, and later publish `shorebird patch` updates that replace the Dart code (and, for recent releases, pubspec assets) of that release on users' devices: the patch downloads in the background and applies on the next launch. On iOS patched code runs in an interpreter to comply with Apple's rules. Limits: no native code changes, no native resources like icons or `Info.plist` entries, no new font families, no Flutter version change; a patch applies to one specific release. Policy-wise, patches must not change the app's primary purpose or bring new features past App Review. I treat it as a hotfix channel for Dart bugs, with the same review and testing as a normal release, and I still ship a regular store release that includes the fix.

### Q6. How do you manage secrets in a mobile CI pipeline?

Store them in the CI's secret store or a secrets manager, never in the repository. Scope them: release signing and store credentials only in a protected environment that runs on tags or protected branches, with required reviewers where possible; pull request jobs from forks get no secrets. Prefer short-lived credentials: OIDC or workload identity federation to cloud providers instead of long-lived JSON keys, App Store Connect API keys instead of Apple ID passwords. Never echo secrets, avoid verbose logging in signing steps, and rotate on a schedule and immediately when someone leaves. And remember that anything compiled into the app, including dart-define values, is not a secret at all.

### Q7. How do you make a Flutter pipeline fast?

Measure each step, then: cache the Flutter SDK, pub cache and Gradle (and SwiftPM or CocoaPods artifacts on macOS); run independent stages in parallel jobs; shard tests; in a monorepo, test only changed packages and their dependents and run the full suite on main; run expensive iOS builds only when needed; cancel superseded pull request runs with `concurrency`; use larger or self-hosted Apple silicon runners for iOS; avoid rebuilding the same artefact twice, for example by building once and promoting the same binary through tracks. A target I like is under 10 minutes for pull request feedback.

> [!SENIOR]
> Treat the pipeline as a product with service levels: time to feedback on a pull request, release lead time, change failure rate and time to restore. Own it like production code with reviews and dashboards. The biggest wins are usually organisational: a release train everyone trusts, flags so unfinished work can merge, and a culture where a red main branch is fixed or reverted within minutes.

### Q8. What quality gates do you put in CI?

Formatting (`dart format --set-exit-if-changed`), static analysis with a strict lint set such as `very_good_analysis` or `flutter_lints` plus project rules, custom lint rules for architecture boundaries (with `custom_lint` or analyzer plugins), all tests green, a **coverage ratchet** on changed code rather than a fixed global number, golden tests for the design system, an app size budget compared to main, a dependency check for new packages needing approval, and for releases, a smoke test of the built artefact on devices. Gates must be fast and reliable; a gate that flakes gets bypassed.

### Q9. How do you distribute beta builds to testers?

Internal QA gets builds from every merge or on demand through **Firebase App Distribution**, which supports Android and iOS ad hoc builds and tester groups. iOS stakeholders and larger groups use **TestFlight**: internal testers receive builds without review, external testers after a beta review. Android uses **Play internal testing** for quick installs through the Play Store, then closed or open tracks for wider betas. Each build carries release notes generated from commits or tickets, and a visible build number and environment banner in non-production flavors so bug reports reference the right build.

### Q10. What do you do when a bad release reaches production?

Stop the bleeding first: halt the staged rollout on Play and pause the phased release on the App Store. Then mitigate without a new binary where possible: turn off the feature with a remote flag, fix or roll back on the server, or ship a Shorebird patch if the bug is in Dart code. Prepare a hotfix release from the release branch with the fix cherry-picked, request expedited review on iOS if necessary, and roll it out quickly but still staged. For severe issues such as security or data corruption, use a forced update through a minimum supported version check. Afterwards, a blameless post-mortem: why did tests, beta and early rollout not catch it?

### Q11. How does CI work in a Flutter monorepo with many packages?

A pub workspace resolves all packages together, and melos runs commands across them. Pull requests run analysis and tests only for packages changed since the base branch plus their dependents, which melos filters support, and job-level path filters skip platform builds that cannot be affected. Main runs everything. Each package has an owner, and shared tooling (lint configuration, test harness, golden environment) lives in a package everyone depends on. Caching must be per workspace lockfile. The trap is letting "affected only" hide integration breakage, so a full nightly run and the main branch run remain mandatory.

### Q12. GitHub Actions, Codemagic, Bitrise or Xcode Cloud: how do you choose?

It depends on where the code lives, the team's skills and iOS needs. **GitHub Actions** is flexible and close to the code, with macOS runners available, but you assemble signing and caching yourself, usually with fastlane. **Codemagic** is Flutter-focused: preinstalled toolchains, managed iOS signing and simple YAML, at the cost of vendor lock-in. **Bitrise** is mobile-focused with many prebuilt steps. **Xcode Cloud** is deeply integrated with App Store Connect but iOS-only. For a team already on GitHub with some DevOps capacity, Actions plus fastlane is a solid default; for a small team that wants iOS signing handled, Codemagic saves time.

## Problem solving

### Problem 1: Design a pipeline for a 40-engineer Flutter team

The team ships a rider app and a driver app from one monorepo, has weekly releases, and complains that pull request CI takes 35 minutes and releases depend on one engineer's laptop. Propose a design.

#### Solution

- **Pull requests (target under 10 minutes)**: one Linux job for format and analyze; tests for changed packages and dependents only, sharded across four runners; goldens in a pinned container; Android debug build only when Android or plugin files change; iOS build skipped unless iOS-relevant paths change. Cache Flutter, pub and Gradle; cancel superseded runs.
- **Main**: full analysis and test suite; internal flavor builds of both apps signed in CI and sent to Firebase App Distribution; nightly integration tests on a device farm.
- **Releases**: a scheduled job cuts `release/x.y` weekly; tags trigger signed builds for both apps and platforms with obfuscation, symbol upload and TestFlight and Play internal uploads through fastlane, using match and an App Store Connect API key. No laptop involved.
- **Rollout**: Play staged rollout and App Store phased release, with automated checks on crash-free users that alert the release owner; kill switches for new features; Shorebird available for Dart hotfixes.
- **Ownership**: a small platform team owns the pipeline and its dashboards; each package has CODEOWNERS; flaky tests are quarantined with owners.

## Recap

- Stages: static checks, tests, build check, signed release builds, symbols, beta, store, staged rollout.
- Linux for most jobs; macOS only for iOS, and only when needed.
- fastlane `match` for iOS signing, `pilot` for TestFlight, `supply` for Play; App Store Connect API keys over Apple ID logins.
- Play App Signing with an upload key; signing files written from secrets at build time.
- Release trains give a predictable cadence; staged rollouts limit blast radius.
- Shorebird patches Dart code and pubspec assets only; native changes need a store release.
- You cannot roll back a binary: halt rollouts, use flags, server fixes, patches or forced updates.
- Scope secrets to protected environments, prefer short-lived credentials, never trust fork pull requests with secrets.
- Speed comes from caching, parallelism, sharding, affected-only testing and skipping unneeded iOS builds.
