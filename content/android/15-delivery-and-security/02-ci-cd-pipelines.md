---
title: CI/CD Pipelines
summary: "How to design an Android pipeline from pull request to Play: stages and budgets, Gradle caching and configuration cache on CI, static analysis, unit, screenshot and instrumented tests on emulators, signing and upload with Gradle Play Publisher or fastlane, secrets, reproducible builds, branching and versioning automation."
level: senior
tags: [android, kotlin, ci-cd, github-actions, gradle, fastlane, gradle-play-publisher, detekt, ktlint, testing, release]
checked: 2026-12-23
---

## Overview

An Android pipeline has a different cost profile from an iOS one. It runs on cheap Linux machines, signing is a keystore and four secrets, and the last mile is an HTTP API (the Google Play Developer API). The expensive parts are elsewhere: **Gradle** (configuration time, compilation of many modules, R8), and **instrumented tests**, which need an emulator, hardware acceleration and patience with flakiness.

Senior and lead interviews ask you to design the pipeline as a system: which checks block a merge, how long a developer waits, how caching works and where it lies, how a release build is made reproducible and traceable, who can upload to Play, and how a team of 40 avoids stepping on each other. A good answer names concrete tools (GitHub Actions or another CI, `gradle/actions/setup-gradle`, Android Lint, detekt, ktlint, Roborazzi or Paparazzi, Gradle Managed Devices or Firebase Test Lab, Gradle Play Publisher or fastlane) and the trade-offs between them.

This page covers pipeline stages, Gradle on CI, static analysis, tests, signing and upload, secrets, reproducibility, branching and versioning. Signing, App Bundles & Play Delivery owns keys and bundles; Release Management & Staged Rollouts owns tracks, rollouts and the release train; the Testing section owns how to write the tests themselves; Gradle, KTS & Version Catalogs owns Gradle internals.

## How it works under the hood

### Pipeline stages

```mermaid
flowchart LR
  A["Pull request"] --> B["Wrapper validation and format check"]
  B --> C["Lint, detekt, ktlint"]
  B --> D["Unit tests and Robolectric"]
  B --> E["Screenshot tests"]
  C --> F["Assemble debug and test APKs"]
  D --> F
  E --> F
  F --> G["Instrumented smoke tests on emulators"]
  G --> H["Merge to main"]
  H --> I["Release bundle with R8, signed with upload key"]
  I --> J["Archive AAB, mapping and symbols"]
  I --> K["Upload to internal track"]
  K --> L["Promote to testing and production tracks"]
```

| Stage | Typical tool | Trigger | Budget for a medium app |
| --- | --- | --- | --- |
| Wrapper validation, format | `gradle/actions/wrapper-validation`, ktlint or Spotless | Every PR | Under 1 minute |
| Static analysis | Android Lint, detekt, Compose lint rules | Every PR, affected modules | 2 to 6 minutes |
| Unit tests | JUnit with MockK or fakes, Robolectric | Every PR | 2 to 8 minutes |
| Screenshot tests | Roborazzi, Paparazzi or Compose Preview Screenshot Testing | Every PR | 2 to 6 minutes |
| Instrumented tests | Gradle Managed Devices, emulator runner, Firebase Test Lab | Smoke set on PR, full suite nightly and on release branches | 8 to 30 minutes |
| Release build | `bundleRelease` with R8 full mode | Main, release branches, tags | 5 to 20 minutes |
| Upload | Gradle Play Publisher, fastlane `supply`, Play Developer API | After a release build | 1 to 3 minutes plus Play processing |

Two principles shape the table. **Fail fast and cheap**: format and lint run before anything expensive, and a superseded run is cancelled. **Pay for what changed**: in a modular app, only affected modules are linted and tested on a PR; the full matrix runs on main and nightly.

### Gradle on CI

A CI machine is ephemeral, so every advantage a developer's laptop has (a warm daemon, a populated Gradle user home, a local build cache) must be recreated deliberately.

| Layer | What it stores | How CI gets it |
| --- | --- | --- |
| Gradle distribution | The Gradle version from the wrapper | Cached Gradle user home (`~/.gradle/wrapper`) |
| Dependency cache | Downloaded JARs and AARs, POMs | Cached Gradle user home (`~/.gradle/caches/modules-2`) |
| Transforms cache | Jetified, desugared, dexed dependency artifacts | Cached Gradle user home (`~/.gradle/caches/<gradle-version>/transforms`) |
| Build cache | Outputs of cacheable tasks keyed by their inputs (compiled classes, dex, lint results) | Local cache in the user home, or a **remote build cache** shared by CI and developers |
| Configuration cache | The serialised task graph after configuration | Local to the machine; reused when build scripts and inputs are unchanged |

`gradle/actions/setup-gradle` saves and restores the Gradle user home between runs, with sensible defaults: it writes the cache from the default branch and only reads it on pull requests, so a PR cannot poison the cache that main relies on. It also adds a build summary and can publish build scans.

The **build cache** is the biggest lever. With `org.gradle.caching=true`, a task whose inputs (sources, classpath, compiler flags, relevant environment) hash to a key already in the cache is not run: its outputs are downloaded. A remote cache (Develocity, or a self-hosted HTTP cache node) lets a PR reuse what main already compiled. Typical policy: **CI on main writes, everyone else reads**, so a developer's unusual local state never pollutes the shared cache.

The **configuration cache** skips the configuration phase when nothing that affects it changed. On CI it mostly helps jobs that run several Gradle invocations on the same machine, and it enforces build-script hygiene (environment variables and files read at configuration time become cache inputs, so a value that changes every run causes a miss; reading them lazily through `providers` avoids that). It has been stable since Gradle 8.1, Gradle 9 makes it the preferred mode, and AGP 9 projects should be compatible with it.

> [!NOTE]
> Caches only help if task inputs are stable. Absolute paths, timestamps in `BuildConfig`, a version code computed from the current time on every build, or a Git hash read at configuration time all change cache keys and silently turn a 2-minute cached build back into a 15-minute clean one. Build scans show which inputs differ between two runs.

JVM settings matter more on CI than locally, because runners have fixed memory. A typical `gradle.properties` for CI raises `org.gradle.jvmargs` (for example `-Xmx6g`), sets the Kotlin daemon's heap if it runs out, enables `org.gradle.parallel` and `org.gradle.caching`, and runs with `--no-daemon` only for one-shot invocations where a daemon would add nothing. AGP 9 requires JDK 17 or newer to run, so the job pins a JDK with `actions/setup-java`, and the project declares a Java toolchain so compilation does not depend on whatever JDK the runner has.

### Static analysis

| Tool | What it checks | CI behaviour |
| --- | --- | --- |
| Android Lint | Android-specific correctness: API level misuse, missing permissions, manifest issues, resource problems, security checks, Compose rules from AndroidX | `lintDebug` per module or with `checkDependencies`; a **baseline** file freezes existing issues so only new ones fail. `lintVital` runs automatically on release builds and fails on fatal issues. |
| detekt | Kotlin code smells and complexity: long methods, nested blocks, magic numbers, coroutine misuse rules | Config file plus baseline; SARIF output can annotate the PR |
| ktlint or Spotless | Formatting per the Kotlin style guide | Check on CI, auto-format in a pre-commit hook so style never reaches review |
| Compose lint rules | Composable naming, modifier parameter order, unstable parameters, remember misuse | Run as part of Android Lint |
| Dependency analysis | Unused or misdeclared dependencies (`api` versus `implementation`) | Weekly or on build changes, keeps the module graph honest |

Each tool earns its place only if its output is acted on. A baseline is the pragmatic way to adopt a tool on a large codebase: freeze today's findings, fail on new ones, and burn the baseline down over time with an owner.

### Tests on CI

**Local JVM tests** (unit tests and Robolectric) are the backbone: fast, parallel per module, cacheable. `testDebugUnitTest` across modules with Gradle's parallelism is usually the best value in the pipeline.

**Screenshot tests** run on the JVM with Roborazzi (on Robolectric) or Paparazzi (on layoutlib), so they need no emulator. The pipeline either records golden images on main and verifies on PRs, or stores goldens in the repository (Git LFS) and verifies everywhere. Rendering must be deterministic: fixed fonts, a pinned SDK for rendering, animations off.

**Instrumented tests** need a device. Options:

| Option | How it works | Strengths | Costs |
| --- | --- | --- | --- |
| Emulator on the CI runner | Boot an emulator (with KVM) and run `connectedDebugAndroidTest`, often through a community action | Simple, cheap on Linux runners with hardware acceleration | Boot time, flakiness, one device per job unless sharded |
| Gradle Managed Devices | AGP downloads a system image and manages emulators itself; tasks such as `pixel6Api34DebugAndroidTest` | Declared in Gradle, same on laptops and CI, ATD (Automated Test Device) images are slimmed for tests, built-in sharding | Still needs KVM and memory; images must be cached |
| Firebase Test Lab | Upload app and test APKs, run on Google's physical and virtual devices with `gcloud firebase test android run` | Real devices, many models and API levels in parallel | Per-device cost, network round trip, quotas |
| Device farm (other vendors) | Similar to Test Lab | Device coverage | Cost, integration work |

Sharding splits a suite across devices: AndroidJUnitRunner supports `-e numShards N -e shardIndex i`, Gradle Managed Devices can shard with a property, and tools such as Flank shard Test Lab runs by historical timing. **Android Test Orchestrator** runs each test in its own instrumentation instance, which isolates crashes and shared state at the cost of speed.

> [!TIP]
> GitHub-hosted Linux runners support hardware acceleration for the Android emulator once the job grants the runner user access to `/dev/kvm`. Without KVM the emulator falls back to software emulation and is too slow to be useful.

### Signing and upload

Release signing on CI is simpler than on iOS: the job decodes the upload keystore from a secret into a temporary file, passes passwords through environment variables, and Gradle signs the bundle. Nothing is installed system-wide and nothing persists after the job.

Upload goes through the **Google Play Developer API** (the publishing part, `androidpublisher`). Its unit of work is an **edit**: a transaction against the app's store state.

```mermaid
sequenceDiagram
  participant CI as CI job
  participant API as PlayDeveloperAPI
  participant PC as PlayConsole
  CI->>API: edits.insert, open an edit
  CI->>API: edits.bundles.upload, the signed AAB
  API-->>CI: versionCode accepted
  CI->>API: edits.tracks.update, internal track, status completed
  CI->>API: edits.commit
  API->>PC: Release created, Play processes and re-signs splits
  PC-->>CI: Release visible to internal testers after processing
```

Only one edit per app should be open at a time: opening a second one, or committing any other change, invalidates the first, which is why upload jobs for one app must be serialised (a CI `concurrency` group). Authentication is a **Google Cloud service account** that has been invited to Play Console with only the permissions it needs (for example "Release to testing tracks", and production only for a protected job).

| Tool | What it is | Strengths | Watch out for |
| --- | --- | --- | --- |
| Gradle Play Publisher (GPP) | Gradle plugin `com.github.triplet.play` with tasks such as `publishReleaseBundle` and `promoteReleaseArtifact` | Lives in the build, knows variants, release notes and listings in `src/<variant>/play/` | Must keep up with AGP major versions; check compatibility before an AGP upgrade |
| fastlane `supply` (`upload_to_play_store`) | Ruby action in a lane | Same tool as the iOS pipeline in mixed teams, metadata and screenshots management | Ruby toolchain on CI, separate from Gradle |
| A CI marketplace action | Thin wrapper over the API | Minimal setup | Less control, third-party code with access to your Play credentials |
| Direct API calls | Google API client library | Full control | You maintain it |

After upload, keep the artefacts that let you trace and debug a release: the AAB, the R8 `mapping.txt`, native debug symbols, the baseline profile and test reports, named by version code and commit. The bundle already carries the mapping and symbols for Play Console, but crash reporters such as Crashlytics need their own upload (the Crashlytics Gradle plugin does it as part of the release build).

### Secrets

| Secret | Used by | Scope |
| --- | --- | --- |
| Upload keystore (base64) and passwords | Release signing | Release jobs on protected branches only |
| Play service account credentials | Upload and promotion | Upload jobs only; production promotion behind an approval |
| Crash reporter token, Maps or other SDK tokens for release | Release build | Release jobs only |
| Remote build cache credentials | All Gradle jobs | Read-only for PRs, write for main |

Rules that come up in interviews:

- **Forks and untrusted PRs never see secrets.** On GitHub, `pull_request` workflows from forks get no secrets. Avoid `pull_request_target` with a checkout of the PR's code, which runs untrusted code with your secrets.
- **Scope by environment.** GitHub environments (or the equivalent in other CI systems) attach secrets to protected branches and can require a reviewer before a job runs, which is a natural gate for production promotion.
- **Least privilege for the workflow token**: set `permissions:` explicitly, read-only by default.
- **Prefer short-lived credentials.** Workload identity federation lets a CI job exchange its OIDC token for a short-lived Google Cloud token that impersonates the service account, so no long-lived JSON key sits in the CI secret store.
- **Pin third-party actions** to a commit SHA, because a moved tag can change what code runs with your secrets.
- **Secrets the app needs at runtime are not pipeline secrets.** Anything compiled into the APK is extractable. API keys in the app are identifiers with server-side restrictions, not secrets (Android Security covers this).

### Reproducible and traceable builds

A release build should be explainable from its tag alone: same source, same toolchain, same dependencies, same output.

| Source of drift | Control |
| --- | --- |
| Gradle version | Wrapper committed, `distributionSha256Sum` set in `gradle-wrapper.properties`, wrapper JAR validated in CI |
| JDK | Java toolchain declared in the build; CI pins the runtime JDK |
| Dependency versions | Version catalog with exact versions, no `+` or `latest.release`; dependency locking for transitive versions where it matters |
| Dependency integrity | Gradle dependency verification (`gradle/verification-metadata.xml` with checksums and signatures) |
| Android SDK components | Pinned `compileSdk`, build tools from AGP; CI image updates are deliberate |
| Version code | Derived from the version and build number, never from the clock |
| Generated values | No timestamps or machine names in `BuildConfig` or resources |

Traceability means every uploaded version code maps back to a commit: the CI tags the commit (`android/5.12.0-51200007`), stores artefacts under the version code, and the crash reporter receives the mapping for that exact build. When a crash arrives from version code 51200007, anyone can check out the tag, reproduce the build and deobfuscate the trace.

> [!SENIOR]
> Supply-chain questions are now part of senior interviews. The answer has layers: verify the Gradle wrapper and dependency checksums, pin CI actions, restrict who can change the pipeline, produce provenance for release artefacts (which commit, which workflow, which runner), and keep release signing in a job that cannot be triggered by untrusted code.

### Branching and versioning

```mermaid
flowchart LR
  A["Short-lived feature branches"] -->|"PR, all checks green"| B["main, always releasable"]
  B -->|"train day: cut"| C["release/5.12"]
  B -->|"fixes land on main first"| D["Cherry-pick to release branch"]
  D --> C
  C -->|"tag android/5.12.0"| E["Upload to internal track"]
  C -->|"hotfix"| F["release/5.12 patch 5.12.1"]
```

**Trunk-based development**: everyone merges small changes to `main` daily, behind feature flags when incomplete, so `main` is always releasable and merges never pile up. **Release branches** are cut from `main` on a schedule (the release train) and receive only cherry-picked fixes that landed on `main` first. Long-lived feature branches and GitFlow's `develop` branch add merge pain and delay integration, which is why most large mobile teams moved away from them.

Versioning automation:

- `versionName` comes from one source of truth: a `version.properties` file bumped by the release cut, or the release tag.
- `versionCode` is derived (see Signing, App Bundles & Play Delivery for schemes), with the build number from CI.
- Release notes for Play come from files (`src/main/play/release-notes/<locale>/default.txt` for GPP, or `fastlane/metadata/android/<locale>/changelogs/<versionCode>.txt` for fastlane) generated from merged PR titles or conventional commits and edited by the release manager. Play limits release notes to 500 characters per language.
- The cut itself is a scripted job: create the branch, bump `main` to the next version, open the release tracking issue.

## Code examples

### Pull request workflow on GitHub Actions

```yaml
# .github/workflows/android-pr.yml
name: Android PR

on:
  pull_request:
    paths: ["android/**", ".github/workflows/android-*.yml"]

concurrency:
  group: android-pr-${{ github.ref }}
  cancel-in-progress: true          # a new push cancels the previous run

permissions:
  contents: read                    # least privilege for the workflow token

defaults:
  run:
    working-directory: android

jobs:
  checks:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      # Tags shown for readability; pin to full commit SHAs in a real repository.
      - uses: actions/checkout@v7

      - uses: gradle/actions/wrapper-validation@v6

      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: "17"        # AGP 9 requires JDK 17 or newer to run Gradle

      - uses: gradle/actions/setup-gradle@v6
        with:
          # Restore the Gradle user home; only main writes it, PRs read it.
          cache-read-only: ${{ github.ref != 'refs/heads/main' }}

      - name: Format and static analysis
        run: ./gradlew ktlintCheck detekt lintDebug --continue

      - name: Unit and screenshot tests
        run: ./gradlew testDebugUnitTest verifyRoborazziDebug --continue

      - name: Assemble debug and test APKs
        run: ./gradlew assembleDebug assembleDebugAndroidTest

      - name: Upload reports
        if: always()
        uses: actions/upload-artifact@v7
        with:
          name: reports-${{ github.run_number }}
          path: |
            android/**/build/reports/**
            android/**/build/outputs/roborazzi/**
            android/**/build/test-results/**/*.xml
          retention-days: 14
```

`--continue` runs every check even when one fails, so a developer sees all problems in one round. The upload step uses `if: always()` because failing runs are the ones whose reports you need.

### Instrumented tests on an emulator

```yaml
# Second job in the same workflow
  instrumented-smoke:
    needs: checks
    runs-on: ubuntu-latest
    timeout-minutes: 40
    strategy:
      fail-fast: false
      matrix:
        shard: [0, 1]               # two shards of the smoke suite
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: "17"

      - uses: gradle/actions/setup-gradle@v6
        with:
          cache-read-only: true

      - name: Enable KVM for hardware-accelerated emulators
        run: |
          echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' \
            | sudo tee /etc/udev/rules.d/99-kvm4all.rules
          sudo udevadm control --reload-rules
          sudo udevadm trigger --name-match=kvm

      - name: Run smoke tests on a Gradle Managed Device
        run: >
          ./gradlew pixel6Api34DebugAndroidTest
          -Pandroid.testoptions.manageddevices.emulator.gpu=swiftshader_indirect
          -Pandroid.testInstrumentationRunnerArguments.annotation=com.example.testing.Smoke
          -Pandroid.testInstrumentationRunnerArguments.numShards=2
          -Pandroid.testInstrumentationRunnerArguments.shardIndex=${{ matrix.shard }}

      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: instrumented-${{ matrix.shard }}
          path: android/**/build/outputs/androidTest-results/**
```

The smoke set is selected with a custom `@Smoke` annotation; the full suite runs nightly on more devices or on Firebase Test Lab. `swiftshader_indirect` renders on the CPU, which is slower but avoids GPU driver problems on headless machines.

### Gradle Managed Devices definition

```kotlin
// build-logic convention plugin, applied to app and feature modules with instrumented tests
android {
    testOptions {
        managedDevices {
            localDevices {
                create("pixel6Api34") {
                    device = "Pixel 6"
                    apiLevel = 34
                    // ATD images strip apps and services not needed for tests, so they boot faster.
                    systemImageSource = "aosp-atd"
                }
                create("pixel6Api36") {
                    device = "Pixel 6"
                    apiLevel = 36
                    systemImageSource = "google"
                }
            }
            groups {
                create("nightly") {
                    targetDevices.add(localDevices["pixel6Api34"])
                    targetDevices.add(localDevices["pixel6Api36"])
                }
            }
        }
        execution = "ANDROIDX_TEST_ORCHESTRATOR" // isolate each test in its own instrumentation
    }
}

dependencies {
    androidTestUtil(libs.androidx.test.orchestrator)
}
```

`./gradlew nightlyGroupDebugAndroidTest` runs the suite on both devices. The same command works on a laptop, which removes "it only fails on CI" arguments about device setup.

### CI properties and the remote build cache

```text
# android/gradle.properties (committed, safe defaults for everyone)
org.gradle.jvmargs=-Xmx6g -XX:+UseParallelGC -Dfile.encoding=UTF-8
org.gradle.parallel=true
org.gradle.caching=true
org.gradle.configuration-cache=true
kotlin.daemon.jvmargs=-Xmx3g
android.useAndroidX=true
```

```kotlin
// android/settings.gradle.kts
val isCi = providers.environmentVariable("CI").isPresent
val isMain = providers.environmentVariable("GITHUB_REF").orNull == "refs/heads/main"

buildCache {
    local {
        isEnabled = !isCi             // CI machines are fresh; rely on the remote cache there
    }
    remote<HttpBuildCache> {
        url = uri("https://gradle-cache.example.com/cache/")
        isPush = isCi && isMain        // only trusted main builds write to the shared cache
        credentials {
            username = providers.environmentVariable("GRADLE_CACHE_USER").orNull
            password = providers.environmentVariable("GRADLE_CACHE_PASSWORD").orNull
        }
    }
}
```

Any environment variable read at configuration time, here or with `System.getenv`, becomes a configuration cache input, so a changed value causes a miss. The benefit of `providers` is that a value passed on unread to a task is only read at execution time and does not invalidate the cache.

### Release workflow: sign, upload, archive

```yaml
# .github/workflows/android-release.yml
name: Android release

on:
  push:
    branches: ["release/**"]
  workflow_dispatch:

concurrency:
  group: android-play-upload        # one Play edit at a time for this app
  cancel-in-progress: false

permissions:
  contents: write                   # to push the release tag

jobs:
  internal:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    environment: play-internal      # secrets scoped to this environment and protected branches
    env:
      # Job level, so the build and the tag step compute the same version code. A re-run keeps the same number,
      # and run_number never resets: size the build digits of the version code scheme for that.
      BUILD_NUMBER: ${{ github.run_number }}
    defaults:
      run:
        working-directory: android
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0            # tags and changelog need history

      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: "17"

      - uses: gradle/actions/setup-gradle@v6
        with:
          cache-read-only: true

      - name: Decode the upload keystore and Play credentials
        run: |
          echo "$UPLOAD_KEYSTORE_BASE64" | base64 --decode > "$RUNNER_TEMP/upload.p12"
          echo "$PLAY_JSON_BASE64" | base64 --decode > "$RUNNER_TEMP/play.json"
          echo "UPLOAD_KEYSTORE_PATH=$RUNNER_TEMP/upload.p12" >> "$GITHUB_ENV"
          echo "PLAY_CREDENTIALS_PATH=$RUNNER_TEMP/play.json" >> "$GITHUB_ENV"
        env:
          UPLOAD_KEYSTORE_BASE64: ${{ secrets.UPLOAD_KEYSTORE_BASE64 }}
          PLAY_JSON_BASE64: ${{ secrets.PLAY_SERVICE_ACCOUNT_JSON_BASE64 }}

      - name: Build, sign and upload to the internal track
        env:
          UPLOAD_KEYSTORE_PASSWORD: ${{ secrets.UPLOAD_KEYSTORE_PASSWORD }}
          UPLOAD_KEY_ALIAS: ${{ secrets.UPLOAD_KEY_ALIAS }}
          UPLOAD_KEY_PASSWORD: ${{ secrets.UPLOAD_KEY_PASSWORD }}
        run: ./gradlew :app:bundleRelease :app:publishReleaseBundle

      - name: Keep the bundle, mapping and symbols
        uses: actions/upload-artifact@v7
        with:
          name: release-${{ github.run_number }}
          path: |
            android/app/build/outputs/bundle/release/*.aab
            android/app/build/outputs/mapping/release/mapping.txt
            android/app/build/outputs/native-debug-symbols/release/*.zip
          retention-days: 90         # CI copy only; a later step also copies them to long-term storage

      - name: Tag the commit
        run: |
          VERSION=$(./gradlew -q :app:printVersion)
          git -c user.name="ci-bot" -c user.email="ci-bot@users.noreply.example.com" \
            tag -a "android/$VERSION" -m "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
          git push origin "android/$VERSION"
```

`printVersion` is a small custom task that prints `versionName-versionCode`. The JSON key shown here is the simplest setup; with workload identity federation the job would instead request `id-token: write` and exchange its OIDC token for short-lived credentials, so no key is stored at all. The keystore lives in `$RUNNER_TEMP`, outside the workspace, so it is never included in uploaded artefacts, and the runner is discarded after the job.

### Gradle Play Publisher configuration

```toml
# gradle/libs.versions.toml
[versions]
playPublisher = "4.1.2"   # check the plugin's supported AGP versions before upgrading AGP

[plugins]
play-publisher = { id = "com.github.triplet.play", version.ref = "playPublisher" }
```

```kotlin
// app/build.gradle.kts
import com.github.triplet.gradle.androidpublisher.ReleaseStatus

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.play.publisher)
}

play {
    // A service account JSON decoded from a CI secret into a temporary file. With
    // useApplicationDefaultCredentials = true instead, workload identity federation can
    // replace the JSON key entirely.
    providers.environmentVariable("PLAY_CREDENTIALS_PATH").orNull?.let {
        serviceAccountCredentials.set(file(it))
    }
    track.set("internal")
    defaultToAppBundles.set(true)
    releaseStatus.set(ReleaseStatus.COMPLETED)
}
```

```text
# Release notes picked up by GPP for the internal track
app/src/main/play/release-notes/en-US/internal.txt
app/src/main/play/release-notes/en-US/default.txt
```

```bash
# Promote the build already on internal to production at 5%, without rebuilding.
./gradlew :app:promoteReleaseArtifact \
  --from-track internal --promote-track production \
  --release-status inProgress --user-fraction 0.05
```

Promotion moves the **same** version code between tracks. Never rebuild for production: the binary your testers validated is the one users should get.

### The same pipeline with fastlane

```ruby
# android/fastlane/Fastfile
default_platform(:android)

platform :android do
  desc "Build the release bundle and upload it to the internal track"
  lane :internal do
    gradle(
      task: "bundle",
      build_type: "Release",
      project_dir: "."               # the build reads BUILD_NUMBER from the environment
    )
    upload_to_play_store(
      track: "internal",
      aab: lane_context[SharedValues::GRADLE_AAB_OUTPUT_PATH],
      json_key_data: ENV.fetch("PLAY_SERVICE_ACCOUNT_JSON"),
      release_status: "completed",
      skip_upload_metadata: true,
      skip_upload_images: true,
      skip_upload_screenshots: true
    )
  end

  desc "Promote an internal build to production as a staged rollout"
  lane :production do |options|
    upload_to_play_store(
      track: "internal",
      track_promote_to: "production",
      version_code: options.fetch(:version_code),
      rollout: "0.05",                 # 5 percent; release status becomes inProgress
      json_key_data: ENV.fetch("PLAY_SERVICE_ACCOUNT_JSON"),
      skip_upload_aab: true,
      skip_upload_apk: true,
      skip_upload_metadata: true,
      skip_upload_images: true,
      skip_upload_screenshots: true
    )
  end
end
```

Teams that already run fastlane for iOS often choose it for Android too, so release managers use one tool and one mental model. Teams that are Android-only usually prefer GPP, because it needs no Ruby toolchain and understands build variants.

### Static analysis wired through a convention plugin

```kotlin
// build-logic/convention/src/main/kotlin/AndroidQualityConventionPlugin.kt
import com.android.build.api.dsl.CommonExtension
import dev.detekt.gradle.extensions.DetektExtension
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.kotlin.dsl.configure

class AndroidQualityConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("dev.detekt")   // 2.0, still a pre-release; 1.23.x (io.gitlab.arturbosch.detekt) predates Kotlin 2.1+ and AGP 9
        pluginManager.apply("org.jlleitschuh.gradle.ktlint")

        extensions.configure<DetektExtension> {
            buildUponDefaultConfig.set(true)
            config.setFrom(rootProject.file("config/detekt/detekt.yml"))
            baseline.set(file("detekt-baseline.xml"))   // per module, existing findings frozen
            parallel.set(true)
        }

        pluginManager.withPlugin("com.android.base") {
            extensions.configure(CommonExtension::class.java) {
                lint.apply {                         // AGP 9 removed the block methods from CommonExtension
                    baseline = file("lint-baseline.xml")
                    warningsAsErrors = false
                    abortOnError = true
                    checkReleaseBuilds = true        // lintVital on release
                    sarifReport = true               // annotate PRs
                    disable += "GradleDependency"    // dependency updates are handled by Renovate
                }
            }
        }
    }
}
```

One plugin applied to every module means one place to change rules, and new modules get the same checks automatically. The baseline files are committed and shrink over time; a CI check can fail if a baseline grows.

### Affected-module checks in a large repository

```bash
#!/usr/bin/env bash
# scripts/affected-tasks.sh: print Gradle task paths for modules touched by this PR.
set -euo pipefail

BASE_REF="${1:-origin/main}"
CHANGED=$(git diff --name-only "$BASE_REF"...HEAD)

# Build-wide inputs change everything: run the full suite.
if echo "$CHANGED" | grep -qE '^(gradle/|build-logic/|(build|settings)\.gradle\.kts|gradle\.properties)'; then
  echo "testDebugUnitTest lintDebug"
  exit 0
fi

# Map each changed file to its module path, for example feature/checkout -> :feature:checkout.
# "|| true": grep exits 1 when nothing matches (a docs-only PR), which pipefail would turn into a failure.
MODULES=$(echo "$CHANGED" \
  | { grep -E '^(app|core|feature)/' || true; } \
  | awk -F/ '{ if ($1 == "app") print ":app"; else print ":" $1 ":" $2 }' \
  | sort -u)

for module in $MODULES; do
  printf '%s:testDebugUnitTest %s:lintDebug ' "$module" "$module"
done
echo
```

This simple version tests only the changed modules. Production setups also include modules that **depend on** the changed ones (reverse dependencies from the Gradle project graph), which tools such as an affected-module detector plugin compute. The build cache makes the rest cheap anyway: unaffected modules' tasks come from the cache.

## Pitfalls and interview traps

> [!TRAP]
> **"We cache the whole `~/.gradle` directory with a key of the commit SHA."** Every commit misses the cache, and caching everything (including daemon logs and the build cache) makes archives huge and slow to restore. Use `setup-gradle`, which keys on build files and restores the closest match, and let PRs read but not write.

> [!TRAP]
> **"We rebuild the release for production after QA approved the internal build."** A rebuild can differ (a dependency resolved differently, a changed environment), and QA did not test it. Build once, upload once, then **promote** the same version code from internal to closed, open and production.

> [!WARNING]
> Two upload jobs running at once against the same app open competing Play edits: one invalidates the other, whose commit then fails, sometimes after a long build. Serialise uploads per app with a concurrency group, and never run uploads from PR builds.

> [!TRAP]
> **"Flaky instrumented tests? Turn on retries."** Retries hide real race conditions and make the suite slower. Track pass rates per test, quarantine flaky tests with an owner and a deadline, fix the usual causes (waiting with `Thread.sleep` instead of idling or `waitUntil`, animations on, shared state between tests, real network), and keep blocking checks to a stable smoke set.

> [!WARNING]
> `pull_request_target` with `actions/checkout` of the PR head gives code from a fork access to your secrets and a write token. Use `pull_request` for untrusted code, and if a privileged workflow must react to PRs, make it read only metadata, never execute the PR's code.

> [!TRAP]
> **"Our version code is the Unix timestamp in minutes."** It changes on every build, breaks task caching for anything that reads it and does not tie the build to a commit. Date-style timestamps with minutes (`yyMMddHHmm`) are already over the 2,100,000,000 limit. Derive it from the version and a CI build number.

> [!TRAP]
> **"The pipeline secret store makes the API key in the app safe."** Anything injected into `BuildConfig` or resources ships in the APK and can be extracted in minutes. The pipeline protects secrets used **to build and upload**, not secrets embedded in the product.

> [!WARNING]
> Running `lintRelease` (full lint on the release variant) on every module in every PR can double pipeline time on a large codebase. Lint the debug variant on affected modules for PRs, rely on `lintVital` during the release build, and run full lint nightly.

## Interview questions

### Q1. Design a CI/CD pipeline for an Android app.

On every pull request: validate the Gradle wrapper, then format and static analysis (ktlint, detekt, Android Lint with baselines), unit and Robolectric tests, screenshot tests, and assembling debug and test APKs, followed by a small instrumented smoke suite on emulators. The target is under about 15 minutes, with caches restored and only affected modules checked. Failing checks block the merge, and reports are uploaded as artefacts.

On merge to `main`: the same checks write the build cache, a nightly job runs the full instrumented suite on several API levels. On a release branch or tag: `bundleRelease` with R8, signed with the upload key from a protected environment, uploaded to the internal track with the Play Developer API, then promoted (not rebuilt) through closed testing to a staged production rollout. Every upload is tagged in Git and its mapping, symbols and AAB are archived.

> [!SENIOR]
> I describe the pipeline by its contracts: what blocks a merge, how long a developer waits, what is guaranteed about any build on `main` (releasable), and who can push to production. Tools are interchangeable; those contracts are what the team relies on.

### Q2. How does Gradle caching work on CI, and why do builds sometimes stay slow despite caching?

There are three layers. The **Gradle user home** cache (wrapper, downloaded dependencies, transformed artifacts) avoids re-downloading and re-transforming; `setup-gradle` saves and restores it. The **build cache** stores task outputs keyed by a hash of their inputs, so a task with the same inputs is skipped and its outputs downloaded; a **remote** build cache shares this between CI and developers. The **configuration cache** stores the configured task graph and skips configuration when build scripts and their inputs are unchanged.

Builds stay slow when cache keys are unstable: absolute paths in task inputs, a version code or timestamp that changes every build, a Git hash read during configuration, annotation processors that are not cacheable, or tasks that are not cacheable at all. Build scans comparing two runs show exactly which input differed. The fix is to make inputs deterministic, not to cache more.

### Q3. Which static analysis tools would you run and how do you introduce them to a large existing codebase?

Android Lint for platform correctness (API levels, manifest, resources, security, AndroidX and Compose checks), detekt for Kotlin code smells and complexity, ktlint (or Spotless) for formatting, and the Compose lint rules if the app uses Compose. Optionally a dependency analysis plugin to keep `api` and `implementation` honest.

On a large codebase I introduce each tool with a **baseline**: record today's findings, fail only on new ones, and give the baseline an owner and a burn-down. Formatting is applied automatically in one large mechanical PR (ideally per module to limit conflicts), then enforced. Rules that produce noise are turned off rather than ignored; a check that people learn to ignore is worse than no check.

### Q4. How do you run instrumented tests on CI, and how do you keep them reliable?

On Linux runners with KVM, I use **Gradle Managed Devices**: the devices are declared in Gradle, AGP downloads the system image (ATD images for speed), boots emulators, shards tests and tears down. The same task runs on a laptop. For device coverage I add **Firebase Test Lab** nightly or on release branches, with physical devices and several API levels.

Reliability comes from test design more than infrastructure: Espresso idling or Compose test synchronisation instead of sleeps, animations disabled, fake servers (MockWebServer) instead of real backends, Orchestrator to isolate state between tests, and a pinned device image. On PRs I run a tagged smoke set; the full suite is nightly. Flaky tests are measured and quarantined with an owner, not retried forever.

### Q5. Gradle Play Publisher or fastlane? How do you choose?

Both call the same Play Developer API. **Gradle Play Publisher** is a Gradle plugin: it knows build variants, reads release notes and store listings from `src/<variant>/play/`, and adds tasks such as `publishReleaseBundle` and `promoteReleaseArtifact`, so an Android-only team needs no other toolchain. Its risk is coupling to AGP: a major AGP upgrade can wait on a plugin release.

**fastlane** (`supply`, exposed as `upload_to_play_store`) is a separate Ruby tool. It is the natural choice when the team already uses fastlane for iOS, because release managers use one tool and one set of lanes for both platforms, and it is independent of Gradle versions. Its cost is a Ruby environment on CI. I choose by team shape: mixed iOS and Android teams with a shared release process lean to fastlane; Android-only teams lean to GPP.

### Q6. Explain how an upload to Google Play works through the API.

Uploads happen inside an **edit**, a transaction on the app's store state. The client inserts an edit, uploads the bundle (Play validates the signature with the upload key and returns the version code), updates a track with a release that references that version code, a status (`completed`, `inProgress` with a `userFraction` for a staged rollout, `draft`, `halted`) and release notes, then commits the edit. Play then processes the bundle, generates and signs split APKs and makes the release available on that track.

Authentication is a service account added to Play Console with specific permissions. Only one edit should be open per app, so upload jobs must be serialised. If the app uses managed publishing or the changes need review, committing sends them for review rather than publishing immediately.

### Q7. How do you handle the signing keystore and Play credentials in CI?

The upload keystore is stored base64-encoded in the CI secret store, together with its passwords and alias, in an environment that only release jobs on protected branches can access. The job decodes it to a temporary directory outside the workspace, passes passwords as environment variables that Gradle reads through providers, and the machine is discarded afterwards. Nothing is committed and nothing is echoed to logs.

For Play, I prefer **workload identity federation**: the CI job exchanges its OIDC token for a short-lived Google Cloud token impersonating a service account, so no long-lived JSON key exists to leak. The service account has the minimum Play Console permissions, and promotion to production sits behind an environment with a required reviewer. Pull requests from forks never get any of these secrets.

### Q8. What makes an Android build reproducible, and why does it matter?

A reproducible build gives the same output from the same tag. That needs a pinned Gradle distribution (wrapper with checksum, validated), a declared Java toolchain, exact dependency versions from a version catalog with dependency verification, a fixed SDK and build tools, and no non-deterministic inputs such as timestamps or machine names in generated code.

It matters for three reasons: debugging (you can rebuild a released version to investigate a crash with exactly the same mapping), security (you can show that a released artefact came from reviewed source), and speed (deterministic inputs are what make the build cache hit).

> [!SENIOR]
> I also make builds traceable: every version code maps to a tag, a CI run and archived artefacts (AAB, mapping, symbols). When an incident starts at 2 a.m., the on-call engineer should never have to guess which commit is in production.

### Q9. How do you keep pull request feedback fast in a 150-module project?

Measure first with build scans. Then:

- **Affected modules only**: compute changed modules and their reverse dependencies and run tests and lint there; build-wide changes run everything.
- **Remote build cache** written by `main`, so most module tasks on a PR are cache hits.
- **Configuration cache** to skip configuration on repeated invocations.
- **Parallelism**: split jobs (static analysis, unit tests, screenshot tests, instrumented smoke) so they run at the same time, and shard instrumented tests.
- **Right-size runners**: larger runners for compile-heavy jobs often cost less overall because they finish faster.
- **Move slow suites off the PR path**: full instrumented and release-variant checks run nightly.
- **Keep modules small and APIs stable** so a change recompiles few dependants (`implementation` over `api`, ABI-stable interfaces).

### Q10. Trunk-based development or GitFlow for a mobile team?

Trunk-based development with short-lived branches and feature flags, plus release branches cut on a schedule. Everyone integrates into `main` at least daily, so conflicts stay small and `main` is always releasable. Unfinished work ships dark behind a flag. Release branches receive only cherry-picked fixes, which land on `main` first so they are not lost.

GitFlow's long-lived `develop` and feature branches made sense when releases were rare and manual. On mobile, where you ship every one or two weeks and cannot roll back binaries easily, long-lived branches delay integration and turn every release into a merge project. The cost of trunk-based development is discipline: a reliable PR pipeline, a flag system with clean-up, and review that catches incomplete features not hidden behind a flag.

### Q11. How do you automate versioning and release notes?

`versionName` has one source of truth, usually a properties file or the release tag, bumped by the scripted release cut: the release branch keeps the current version and `main` moves to the next minor version. `versionCode` is derived from the version plus the CI build number, so it is monotonic, hotfix-safe and tied to a CI run. After upload, CI tags the commit with both.

Release notes come from merged PR titles or conventional commits between the previous tag and this one. CI drafts them into the files the upload tool reads (GPP's `release-notes` folder or fastlane's `changelogs/<versionCode>.txt`), and the release manager edits the user-facing text, which Play limits to 500 characters per language. Internal testers get the full technical changelog; users get two or three sentences.

### Q12. What artefacts do you keep from a release build and for how long?

The signed AAB, the R8 `mapping.txt`, native debug symbols, the merged manifest, the baseline profile, test and lint reports, and a small JSON with version name, version code, commit SHA and CI run. The bundle carries the mapping and symbols to Play Console, but crash reporters need their own copies, and engineers need them to deobfuscate traces from other sources (logs, support tickets). I keep release artefacts at least as long as any user might run that version, which in practice means a long retention bucket rather than CI's default artefact expiry, while PR artefacts expire in days.

### Q13. How would you secure the pipeline against supply-chain attacks?

Layers: validate the Gradle wrapper JAR and pin the distribution checksum; enable Gradle dependency verification so a tampered artifact fails the build; avoid dynamic versions; pin CI actions and plugins to exact versions or commit SHAs; restrict who can change workflow files (code owners on `.github/` and `build-logic/`); give workflow tokens least privilege; keep signing and upload in jobs that only run on protected branches and never execute code from forks; and record provenance for release artefacts (commit, workflow, runner). Dependency updates go through Renovate or Dependabot PRs that run the full pipeline, so nothing changes silently.

### Q14. How do you handle a failing nightly that nobody owns?

Ownership is the fix. Each check has an owner (a team or a rotating build sheriff), failures post to that owner's channel with the failing tests and a link to the run, and there is a rule for how long `main` can stay red (for example a revert if not fixed within a working day). Flaky tests are quarantined automatically after a threshold of non-deterministic results, with a ticket to the owning team. A dashboard of pipeline health (duration, pass rate, flaky tests, queue time) is reviewed in the platform team's weekly sync. Without these, a nightly suite decays into noise within months.

### Q15. Where do baseline profile generation and performance checks fit in the pipeline?

Baseline profiles are generated by a Macrobenchmark-based generator module running critical user journeys on a device or managed device. I run generation on a schedule or on release branches, commit the generated profile (or let the Baseline Profile Gradle plugin produce it during the release build), and review the diff like code. Performance regression checks (startup and frame timing with Macrobenchmark) run nightly on a stable device, compare against a stored baseline with a tolerance, and alert rather than block, because device noise makes hard gates flaky. Performance owns the details; the pipeline's job is to make these runs regular and their results visible.

### Q16. You are moving 30 engineers from one CI system to another. How do you plan it?

Run both in parallel. First make the build itself CI-agnostic: logic lives in Gradle tasks and scripts in the repository, not in CI-specific YAML, so the new pipeline calls the same commands. Then mirror the PR checks on the new system without blocking merges, compare durations and results for a couple of weeks, and fix differences (caching, emulators, secrets). Move secrets with new credentials rather than copying old ones, which doubles as a rotation. Switch the blocking checks once the new system is at least as fast and stable, then move release jobs last, after a dry run that uploads to the internal track. Keep the version code scheme independent of the CI run number, or offset it, so the switch cannot produce a lower code.

> [!SENIOR]
> The risk in a CI migration is not the YAML, it is the hidden behaviour: a cache that made things fast, a secret nobody knew about, a step someone runs by hand. Inventory those before the move and the migration is boring, which is the goal.

## Problem solving

### Problem 1: Bring PR checks from 38 minutes to under 12

A 90-module app runs one CI job per PR: `./gradlew clean check connectedDebugAndroidTest` on a single runner, about 38 minutes, with no cache. Developers merge without waiting. Propose a new pipeline.

#### Solution

1. **Remove `clean`**. It throws away everything Gradle could reuse.
2. **Cache properly**: `setup-gradle` for the Gradle user home, a remote build cache written by `main` only, and `org.gradle.caching=true` and the configuration cache enabled.
3. **Split into parallel jobs** after a 1-minute format and wrapper check:
   - Static analysis on affected modules (`lintDebug detekt`).
   - Unit and Robolectric tests on affected modules.
   - Screenshot verification.
   - Assemble debug and test APKs, then two shards of a tagged instrumented smoke suite on Gradle Managed Devices with ATD images.
4. **Move the rest**: the full instrumented suite and release-variant lint run nightly and on release branches.
5. **Cancel superseded runs** with a concurrency group.

Rough budget: format 1 minute; static analysis 4 to 6 minutes; unit tests 4 to 7 minutes with cache hits; smoke tests 8 to 10 minutes including emulator boot, running in parallel. The PR completes in about 10 to 12 minutes, limited by the instrumented shard. Cost may stay similar, because parallel jobs replace one long job and cache hits remove most compilation.

What to watch: cache hit rate in build scans (if it is low, find the unstable input), and smoke suite flakiness (quarantine fast or the new pipeline loses trust).

### Problem 2: Write a release cut script for the train

Every second Monday the release manager cuts `release/x.y` from `main`, bumps `main` to the next minor version and starts the internal build. Automate it.

#### Solution

```kotlin
// build-logic/convention/src/main/kotlin/ReleaseCutTask.kt
import org.gradle.api.DefaultTask
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations
import javax.inject.Inject

/**
 * Reads version.properties (versionName=5.12.0), creates release/5.12 from main,
 * then bumps main to 5.13.0. Run from a CI job with push rights to main and the release branches.
 */
abstract class ReleaseCutTask @Inject constructor(
    private val exec: ExecOperations,
) : DefaultTask() {

    @get:InputFile
    abstract val versionFile: RegularFileProperty

    @TaskAction
    fun cut() {
        git("fetch", "origin", "main")
        git("checkout", "-B", "main", "origin/main")

        val file = versionFile.get().asFile   // read after the checkout, so the version is main's latest
        val current = file.readLines()
            .first { it.startsWith("versionName=") }
            .substringAfter("=")
        val (major, minor, _) = current.split(".").map(String::toInt)
        val branch = "release/$major.$minor"
        val next = "$major.${minor + 1}.0"

        // 1. The release branch keeps the current version.
        git("checkout", "-b", branch)
        git("push", "origin", branch)

        // 2. main moves to the next version so new work never shares a version with the train.
        git("checkout", "main")
        file.writeText("versionName=$next\n")
        git("commit", "-am", "Start $next")
        git("push", "origin", "main")

        logger.lifecycle("Cut $branch at $current; main is now $next")
    }

    private fun git(vararg args: String) {
        exec.exec { commandLine("git", *args) }
    }
}
```

```kotlin
// root build.gradle.kts
tasks.register<ReleaseCutTask>("cutRelease") {
    versionFile.set(layout.projectDirectory.file("version.properties"))
    notCompatibleWithConfigurationCache("Performs git operations on the working tree")
}
```

A scheduled CI job runs `./gradlew cutRelease`. The push to `release/5.12` triggers the release workflow (on GitHub only if the job pushes with a GitHub App or deploy key credential, because pushes made with the default `GITHUB_TOKEN` start no workflows), which builds, signs and uploads to the internal track with version codes derived from 5.12.0. Hotfixes later bump the patch number on the release branch only. The task is marked incompatible with the configuration cache because it mutates the repository, which is honest and avoids surprising cache behaviour.

Trade-off: this could equally be a shell script or a fastlane lane. Keeping it in Gradle means one toolchain and testable Kotlin; keeping it in fastlane makes sense if iOS cuts its train the same way.

### Problem 3: Reproduce and deobfuscate a production crash

A crash appears in Play Console for version code 51200007 with an obfuscated stack trace on one device model only. Play Console's own deobfuscation is missing because the mapping was not in the bundle. Explain how your pipeline lets you investigate.

#### Solution

1. **Find the build**: version code 51200007 decodes to 5.12.0, build 7. The tag `android/5.12.0-51200007` points to the exact commit, and the CI run that produced it is linked from the tag message.
2. **Get the mapping** from the long-term release artefact store, where the release job copied it under the version code (CI artefacts alone expire too soon), then retrace:

```bash
# retrace ships with the Android SDK command-line tools (R8)
retrace mapping.txt stacktrace.txt > stacktrace-deobfuscated.txt
```

3. **Upload the mapping to Play Console** for that version code (App bundle explorer, Downloads) so future reports are readable, and check why it was missing (for example, a custom task that stripped `BUNDLE-METADATA`).
4. **Reproduce**: check out the tag, build the same variant with the same toolchain (wrapper, JDK toolchain and dependency verification make this deterministic), and run on a matching device in Firebase Test Lab or a Gradle Managed Device with the same API level.
5. **Prevent recurrence**: add a CI assertion that the release bundle contains `BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map` and that the crash reporter upload succeeded, failing the release job otherwise.

The point to make: investigation speed is decided before the incident, by archiving artefacts, tagging builds and making them reproducible.

## Recap

- Stages: wrapper validation and format, static analysis, unit and screenshot tests, a smoke instrumented suite on PRs; full suites nightly; release bundle, upload, promote on release branches.
- Gradle on CI: cache the user home with `setup-gradle` (write from `main`, read on PRs), use a remote build cache, enable the configuration cache, keep task inputs deterministic.
- Static analysis with Android Lint, detekt, ktlint and Compose rules, adopted through baselines and a convention plugin.
- Instrumented tests on Linux with KVM through Gradle Managed Devices (ATD images, sharding, Orchestrator) or Firebase Test Lab; quarantine flaky tests.
- Uploads go through Play Developer API edits; serialise uploads per app; promote the same version code, never rebuild for production.
- GPP fits Android-only teams; fastlane fits mixed iOS and Android release processes.
- Secrets live in protected environments; forks get none; prefer workload identity federation to JSON keys; pin actions.
- Reproducible and traceable builds: pinned wrapper, toolchain and dependencies, verification metadata, derived version codes, tags and archived mapping files.
- Trunk-based development with flags and scheduled release branches; automate the release cut, version bumps and release notes.
