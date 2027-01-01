---
title: CI/CD with Xcode Cloud, fastlane & GitHub Actions
summary: Pipeline stages for iOS, Xcode Cloud workflows and scripts, fastlane lanes with match, gym, scan, pilot and deliver, GitHub Actions on macOS runners, TestFlight, App Review, phased release, versioning, linting, secrets and release trains.
level: senior
tags: [ios, ci-cd, xcode-cloud, fastlane, github-actions, testflight, app-store, release-train, swiftlint]
checked: 2026-12-23
---

## Overview

An iOS pipeline is harder than a backend pipeline for three reasons. It needs **macOS** machines with the right Xcode, which are scarce and expensive. It needs **code signing**, with secrets that must never leak. And its last mile goes through **Apple**: TestFlight processing, Beta App Review, App Review and a phased release you only partly control.

Senior interviews ask you to design the whole path from pull request to users: which checks run on every change, how releases are cut, how signing works on a fresh machine, how long the feedback loop is, and what you do when a release goes wrong. You should know at least one hosted option (Xcode Cloud), one automation tool (fastlane) and one general CI (GitHub Actions) well enough to compare them.

## How it works under the hood

### Pipeline stages

```mermaid
flowchart LR
  A["Pull request"] --> B["Lint and format check"]
  B --> C["Build for testing"]
  C --> D["Unit tests and snapshot tests"]
  C --> E["UI tests, sharded"]
  D --> F["Merge to main"]
  E --> F
  F --> G["Archive and export"]
  G --> H["Upload dSYMs"]
  G --> I["TestFlight internal"]
  I --> J["TestFlight external"]
  J --> K["App Review"]
  K --> L["Phased release"]
```

| Stage | Tooling | Runs on | Typical budget |
| --- | --- | --- | --- |
| Lint and format | SwiftLint, SwiftFormat or Apple's `swift-format` | Every PR; can run on Linux | Under 1 minute |
| Build for testing | `xcodebuild build-for-testing` | Every PR | 3 to 10 minutes |
| Unit tests | Swift Testing and XCTest, `test-without-building` | Every PR | 2 to 5 minutes |
| Snapshot tests | swift-snapshot-testing on a pinned simulator and OS | Every PR | 2 to 5 minutes |
| UI tests | XCUITest, sharded by test plan or class | PR for critical flows, nightly for the full suite | 10 to 30 minutes |
| Archive and export | `xcodebuild archive`, `-exportArchive` or fastlane `gym` | Main branch, release branches, tags | 10 to 25 minutes |
| Upload | App Store Connect API through fastlane `pilot` or Xcode Cloud post-actions | After archive | Minutes, plus Apple processing |
| Symbols | Crash reporter CLI uploads dSYMs | Same job as upload | Under 1 minute |

Splitting `build-for-testing` from `test-without-building` lets you build once and fan out tests to several simulators or machines with the same `.xctestrun` file. Xcode test plans (`.xctestplan`) define which tests run, their configurations (locale, sanitizers, environment) and retries, so CI and developers run the same set.

### Xcode Cloud

Xcode Cloud is Apple's hosted CI, configured from Xcode or App Store Connect and tied to your App Store Connect app.

- A **workflow** has **start conditions** (branch changes, pull request changes, tag changes, a schedule, manual), an **environment** (Xcode version, macOS version, clean build or not, custom environment variables and secrets), **actions** (Build, Analyze, Test, Archive, each with a scheme and platform) and **post-actions** (TestFlight internal or external testing, notify Slack or email).
- **Signing is cloud-managed**: Xcode Cloud creates and uses distribution certificates and profiles for you. You do not handle `.p12` files.
- **Custom scripts** live in a `ci_scripts` folder next to the project or workspace. Three names are hooks: `ci_post_clone.sh` (install tools, generate code), `ci_pre_xcodebuild.sh` (per action, before `xcodebuild`), `ci_post_xcodebuild.sh` (after the action: upload dSYMs, notify, tag). They must be executable and committed.
- **Environment variables** describe the run: `CI_WORKFLOW`, `CI_XCODEBUILD_ACTION`, `CI_BUILD_NUMBER`, `CI_BRANCH`, `CI_TAG`, `CI_PULL_REQUEST_NUMBER`, `CI_ARCHIVE_PATH`, `CI_PRIMARY_REPOSITORY_PATH`. Variables marked secret are redacted in logs.
- **Build numbers** come from Xcode Cloud's own counter (`CI_BUILD_NUMBER`), which you can move forward in settings to stay above previous uploads.
- Swift packages must have a committed `Package.resolved`; Xcode Cloud does not resolve versions freely. Packages that contain macros need trust, and approving them in Xcode is stored only on your Mac, so skip fingerprint validation in `ci_post_clone.sh` once you have vetted the packages.

Xcode Cloud's strengths are zero signing setup and tight integration with TestFlight and App Store Connect. Its limits are less control over machines and caching, a compute-hours budget, and fewer integrations than general CI, so large teams often use it for archives and TestFlight and keep complex checks elsewhere, or use self-managed CI end to end.

### fastlane

fastlane is a Ruby toolbox of **actions** composed into **lanes** in a `Fastfile`. The actions an iOS team uses most:

| Action (alias) | What it does |
| --- | --- |
| `setup_ci` | Creates a temporary unlocked keychain on CI and puts match in read-only mode |
| `app_store_connect_api_key` | Loads an App Store Connect API key (`.p8`, key ID, issuer ID) for every later action; no Apple ID, no 2FA |
| `match` | Syncs certificates and profiles from an encrypted store (git, Google Cloud, S3, GitLab secure files) into the keychain |
| `build_app` (`gym`) | Archives and exports, wrapping `xcodebuild archive` and `-exportArchive` |
| `run_tests` (`scan`) | Runs tests, produces JUnit and `.xcresult`, can retry and pick devices |
| `upload_to_testflight` (`pilot`) | Uploads a build, sets changelog, distributes to groups |
| `upload_to_app_store` (`deliver`) | Uploads metadata, screenshots and the binary, submits for review, configures phased release |
| `capture_screenshots` (`snapshot`) | Drives UI tests to take localized App Store screenshots |
| `swiftlint` | Runs SwiftLint with reporters |
| `latest_testflight_build_number`, `increment_build_number` | Versioning helpers |

**match** solves "signing on many machines". One person runs `match appstore` once with write access: it creates a distribution certificate and profile, encrypts them with `MATCH_PASSWORD` and stores them. Every developer and CI machine runs `match` with `readonly: true` and gets the same identity. Nobody creates certificates ad hoc, and the store doubles as the inventory of what exists.

**App Store Connect API keys** (team keys with a role such as App Manager) replace Apple ID sessions in CI. They avoid 2FA prompts and expiring session cookies, can be revoked individually, and work with fastlane, `xcodebuild -allowProvisioningUpdates`, Transporter and `altool`-style tools.

### GitHub Actions on macOS runners

GitHub-hosted macOS runners come with several Xcode versions installed; you select one with `xcode-select` or an action such as `maxim-lobanov/setup-xcode`. macOS minutes cost much more than Linux minutes, so:

- Run lint on Linux where possible (SwiftLint builds on Linux).
- Cache Swift package checkouts keyed by the hash of `Package.resolved`, and Ruby gems with `bundler-cache`.
- Use `concurrency` groups so a new push cancels the previous PR run.
- Build once, test many with `build-for-testing` and `test-without-building`.
- Consider self-hosted Mac minis or a Mac cloud provider for heavy teams, with ephemeral machines for security.

DerivedData caching can help but is fragile across Xcode versions and paths; compilation caching (opt-in since Xcode 26) is the more robust direction for reusing compile outputs.

### TestFlight

| | Internal testing | External testing |
| --- | --- | --- |
| Who | Up to 100 members of your App Store Connect team | Up to 10,000 testers by email or public link |
| Review | None; available after processing | Beta App Review for the first build of a version, later builds often pass automatically |
| Groups | Internal groups, can auto-distribute every build | External groups, public links with tester limits |
| Use | Dogfooding, QA, every main-branch build | Beta programme, partners, release candidates |

Builds expire 90 days after upload. Test notes ("What to Test") can be set per build through the API.

### App Review and phased release

After you submit, App Review typically completes within a day or two. You can then release manually, automatically, or on a date. **Phased release for automatic updates** spreads the update over seven days to 1%, 2%, 5%, 10%, 20%, 50% and 100% of users with automatic updates on. You can pause it (up to 30 days in total) or release to everyone at once. Users who open the App Store page and tap Update get the new version regardless, and new installs always get the latest version. Phased release limits blast radius but is not a rollback: you cannot unpublish a version and restore the previous binary.

### Versioning and build numbers

- `CFBundleShortVersionString` (`MARKETING_VERSION`): what users see, such as 5.12.0. Must increase for each App Store version.
- `CFBundleVersion` (`CURRENT_PROJECT_VERSION`): the build number. Must be unique and increasing within a marketing version for uploads.

Derive the build number in CI: from the CI run number, from `latest_testflight_build_number + 1`, or from a timestamp such as `202612191430`. Never commit hand-edited build numbers, because two branches will collide. Tag the commit with version and build after upload so any crash can be traced to source.

### Release trains

Large teams ship on a **release train**: a fixed cadence (weekly or every two weeks) where a release branch is cut on schedule, whatever is merged and flagged on goes, and anything not ready waits for the next train behind a feature flag.

```mermaid
flowchart LR
  A["Monday: cut release branch from main"] --> B["Tuesday to Wednesday: regression and fixes cherry-picked"]
  B --> C["Thursday: submit to App Review"]
  C --> D["Friday onwards: phased release, monitor"]
  D --> E["Next Monday: next train"]
```

A rotating **release manager** owns the train: cut, regression sign-off, submission, monitoring the phased release and hotfix decisions. Main stays releasable because unfinished features are behind flags, not on long-lived branches.

## Code examples

### Fastfile

```ruby
# fastlane/Fastfile
default_platform(:ios)

APP_ID = "com.example.rides"
WORKSPACE = "Rides.xcworkspace"

platform :ios do
  before_all do
    setup_ci if ENV["CI"] # Temporary keychain, match read-only
  end

  private_lane :asc_key do
    app_store_connect_api_key(
      key_id: ENV.fetch("ASC_KEY_ID"),
      issuer_id: ENV.fetch("ASC_ISSUER_ID"),
      key_content: ENV.fetch("ASC_KEY_P8_BASE64"),
      is_key_content_base64: true,
      in_house: false
    )
  end

  desc "Lint, build and run unit and snapshot tests"
  lane :test do
    swiftlint(mode: :lint, strict: true, reporter: "github-actions-logging")
    run_tests(
      workspace: WORKSPACE,
      scheme: "Rides-Dev",
      testplan: "UnitAndSnapshot",
      devices: ["iPhone 17"],
      result_bundle: true,
      output_types: "junit",
      number_of_retries: 1,
      cloned_source_packages_path: "SourcePackages"
    )
  end

  desc "Archive the production app and send it to TestFlight"
  lane :beta do |options|
    api_key = asc_key
    # Bundle IDs (app and widget) come from the Matchfile.
    match(type: "appstore", readonly: true, api_key: api_key)

    build = (latest_testflight_build_number(api_key: api_key, app_identifier: APP_ID) + 1).to_s
    increment_build_number(build_number: build, xcodeproj: "Rides.xcodeproj")

    build_app(
      workspace: WORKSPACE,
      scheme: "Rides-Prod",
      configuration: "Release",
      export_method: "app-store",
      output_directory: "build",
      include_symbols: true,
      cloned_source_packages_path: "SourcePackages"
    )

    # Upload dSYMs to the crash reporter before anything else can fail.
    sh("../scripts/upload-dsyms.sh", lane_context[SharedValues::DSYM_OUTPUT_PATH])

    upload_to_testflight(
      api_key: api_key,
      changelog: options[:changelog] || changelog_from_git_commits(commits_count: 20),
      distribute_external: false,      # internal groups get it after processing
      skip_waiting_for_build_processing: true
    )

    version = get_version_number(xcodeproj: "Rides.xcodeproj", target: "Rides")
    add_git_tag(tag: "ios/#{version}-#{build}")
    push_git_tags
  end

  desc "Promote the latest processed build to external testers"
  lane :external do
    upload_to_testflight(
      api_key: asc_key,
      app_identifier: APP_ID,
      distribute_only: true,
      distribute_external: true,
      groups: ["Public Beta"],
      notify_external_testers: true
    )
  end

  desc "Submit the given build for review with phased release"
  lane :release do |options|
    upload_to_app_store(
      api_key: asc_key,
      app_identifier: APP_ID,
      build_number: options.fetch(:build).to_s,
      skip_binary_upload: true,       # binary already in TestFlight
      skip_screenshots: true,
      submit_for_review: true,
      automatic_release: false,       # release manager presses the button
      phased_release: true,
      force: true,                    # skip the HTML preview on CI
      precheck_include_in_app_purchases: false,
      submission_information: { add_id_info_uses_idfa: false }
    )
  end

  error do |lane, exception|
    # Report failures to the team channel; never print secrets in the message.
    UI.error("Lane #{lane} failed: #{exception.message}")
  end
end
```

```ruby
# fastlane/Matchfile
git_url(ENV.fetch("MATCH_GIT_URL"))
storage_mode("git")
type("appstore")
app_identifier(["com.example.rides", "com.example.rides.widget"])
readonly(true)
```

The widget extension has its own bundle ID and profile, so match must list it. `MATCH_PASSWORD` decrypts the store and `MATCH_GIT_BASIC_AUTHORIZATION` (or a deploy key) gives read access to it; both come from CI secrets.

### GitHub Actions workflow

```yaml
# .github/workflows/ios.yml
name: iOS

on:
  pull_request:
    paths: ["ios/**", ".github/workflows/ios.yml"]
  push:
    branches: [main, "release/**"]

concurrency:
  group: ios-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

defaults:
  run:
    working-directory: ios

jobs:
  lint:
    runs-on: ubuntu-latest
    container: ghcr.io/realm/swiftlint:latest
    defaults:
      run:
        working-directory: ios
    steps:
      - uses: actions/checkout@v7
      - run: swiftlint lint --strict --reporter github-actions-logging

  test:
    needs: lint
    runs-on: macos-26
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v7

      - uses: maxim-lobanov/setup-xcode@v1
        with:
          xcode-version: latest-stable

      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: "3.3"
          bundler-cache: true
          working-directory: ios

      - name: Cache Swift packages
        uses: actions/cache@v6
        with:
          path: ios/SourcePackages
          key: spm-${{ runner.os }}-${{ hashFiles('ios/Rides.xcworkspace/xcshareddata/swiftpm/Package.resolved') }}
          restore-keys: spm-${{ runner.os }}-

      - name: Unit and snapshot tests
        run: bundle exec fastlane test

      - name: Upload test results
        if: always()
        uses: actions/upload-artifact@v7
        with:
          name: test-results
          path: |
            ios/fastlane/test_output/*.junit
            ios/fastlane/test_output/*.xcresult
          retention-days: 14

  beta:
    if: github.event_name == 'push'
    needs: test
    runs-on: macos-26
    timeout-minutes: 60
    environment: testflight          # requires approval rules and scopes the secrets
    permissions:
      contents: write                # the lane pushes a git tag
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0             # changelog and tags need history

      - uses: maxim-lobanov/setup-xcode@v1
        with:
          xcode-version: latest-stable

      - uses: ruby/setup-ruby@v1
        with:
          ruby-version: "3.3"
          bundler-cache: true
          working-directory: ios

      - uses: actions/cache@v6
        with:
          path: ios/SourcePackages
          key: spm-${{ runner.os }}-${{ hashFiles('ios/Rides.xcworkspace/xcshareddata/swiftpm/Package.resolved') }}

      - name: Archive and upload to TestFlight
        env:
          ASC_KEY_ID: ${{ secrets.ASC_KEY_ID }}
          ASC_ISSUER_ID: ${{ secrets.ASC_ISSUER_ID }}
          ASC_KEY_P8_BASE64: ${{ secrets.ASC_KEY_P8_BASE64 }}
          MATCH_GIT_URL: ${{ secrets.MATCH_GIT_URL }}
          MATCH_PASSWORD: ${{ secrets.MATCH_PASSWORD }}
          MATCH_GIT_BASIC_AUTHORIZATION: ${{ secrets.MATCH_GIT_BASIC_AUTHORIZATION }}
          CRASH_REPORTER_TOKEN: ${{ secrets.CRASH_REPORTER_TOKEN }}
        run: bundle exec fastlane beta

      - name: Keep the archive and dSYMs
        uses: actions/upload-artifact@v7
        with:
          name: archive-${{ github.run_number }}
          path: |
            ios/build/*.ipa
            ios/build/*.dSYM.zip
          retention-days: 90
```

Secrets live in a GitHub **environment** with protection rules, so only the `beta` job on protected branches can read them and pull requests from forks never see them.

### Xcode Cloud custom scripts

```bash
#!/bin/sh
# ci_scripts/ci_post_clone.sh  (chmod +x, committed)
set -e

# Tools the build needs. Homebrew is available on Xcode Cloud machines.
brew install swiftlint

# Trust macros from packages we vetted, so the non-interactive build does not stop.
defaults write com.apple.dt.Xcode IDESkipMacroFingerprintValidation -bool YES

# Generate code that is not committed.
cd "$CI_PRIMARY_REPOSITORY_PATH"
./scripts/generate-assets.sh
```

```bash
#!/bin/sh
# ci_scripts/ci_post_xcodebuild.sh
set -e

# Only after a successful archive in the release workflow.
if [ "$CI_XCODEBUILD_ACTION" = "archive" ] && [ -n "$CI_ARCHIVE_PATH" ]; then
  echo "Uploading dSYMs for build $CI_BUILD_NUMBER"
  "$CI_PRIMARY_REPOSITORY_PATH/scripts/upload-dsyms.sh" "$CI_ARCHIVE_PATH/dSYMs"
fi

if [ "$CI_WORKFLOW" = "Release" ] && [ -n "$CI_TAG" ]; then
  echo "Release build for tag $CI_TAG"
fi
```

`CRASH_REPORTER_TOKEN` is added in the workflow's environment as a secret variable and read by the upload script.

### SwiftLint configuration

```yaml
# .swiftlint.yml
included:
  - Rides
  - Packages
excluded:
  - SourcePackages
  - "**/Generated"
opt_in_rules:
  - empty_count
  - first_where
  - force_unwrapping
  - implicitly_unwrapped_optional
  - private_swiftui_state
  - unowned_variable_capture
disabled_rules:
  - todo
line_length:
  warning: 140
  error: 200
custom_rules:
  no_print:
    name: "No print"
    regex: "\\bprint\\("
    message: "Use Logger, which respects privacy and log levels."
    severity: error
```

Formatting is better automated than reviewed: run SwiftFormat or Apple's `swift-format` (bundled with the Swift 6 toolchain as `swift format`) in a pre-commit hook and in CI with a check-only flag, so style never comes up in code review.

## Pitfalls and interview traps

> [!TRAP]
> "We use the release manager's Apple ID in CI." Personal accounts need 2FA, sessions expire, and the person leaves. Use an **App Store Connect API key** with the narrowest role that works, stored as a CI secret, and rotate it when people with access leave.

> [!TRAP]
> "Phased release means we can roll back." It only slows automatic updates. Anyone can update manually, new installs get the new version, and you cannot restore the previous binary. Your rollback tools are feature flags, kill switches, server-side behaviour and an expedited hotfix.

> [!WARNING]
> Running `match` without `readonly: true` on CI can create a new certificate when it cannot find one (for example after a typo in the app identifier), which may hit the certificate limit or invalidate the identity others use. CI must be read-only; only one person or one protected job has write access.

> [!TRAP]
> "Our build number is the commit count." Two release branches can have the same count, and squash merges can make it go down. App Store Connect rejects an upload whose build number is not higher than previous ones for that version. Use a monotonic source: CI run number, latest TestFlight build plus one, or a timestamp.

> [!WARNING]
> Not committing `Package.resolved` lets every CI run resolve the newest allowed versions, so a dependency release can break main without a code change. Commit it, update dependencies in dedicated pull requests, and cache packages keyed by its hash.

> [!TRAP]
> "UI tests run on every PR, all of them." A 40-minute flaky UI suite on every PR teaches people to ignore red builds. Run a small, stable smoke set on PRs, the full suite nightly and on release branches, quarantine flaky tests with an owner and a deadline, and keep unit and snapshot tests as the main safety net.

## Interview questions

### Q1. Walk me through a CI/CD pipeline for an iOS app.

On every pull request: lint and format check (cheap, can run on Linux), then `build-for-testing`, then unit and snapshot tests with `test-without-building`, plus a small UI smoke set, all in under about 15 minutes. Results are published as JUnit and `.xcresult` artifacts, and the PR is blocked on failures.

On merge to main: archive the production configuration with a CI-derived build number, sign with match in read-only mode, upload dSYMs, upload to TestFlight for internal testers, and tag the commit. On a release branch cut by the train: regression on TestFlight, promote to external testers, submit for review with phased release, and monitor crash-free rate and key metrics during rollout. Secrets live in protected CI environments and signing uses an App Store Connect API key, never a personal Apple ID.

### Q2. How does code signing work in CI?

A fresh CI machine has no certificates, so the job must install them. With fastlane: `setup_ci` creates a temporary unlocked keychain; `match` in read-only mode downloads the encrypted distribution certificate, private key and profiles from a private store and decrypts them with `MATCH_PASSWORD`; the release configuration uses manual signing with that profile. After the job, the temporary keychain is discarded.

Alternatives: Xcode Cloud's cloud-managed signing, where Apple holds the identity; or automatic signing on CI with an App Store Connect API key and `-allowProvisioningUpdates`. I prefer match or Xcode Cloud because signing becomes an input, not something the build creates as a side effect.

### Q3. What is fastlane match and why use it?

match stores certificates, private keys and provisioning profiles in one encrypted location (a private git repo, Google Cloud Storage, S3 or GitLab secure files) and installs them on any machine. It solves the classic team problem: developers creating their own distribution certificates, hitting Apple's limit, revoking each other, and CI depending on whoever set it up. With match one owner creates identities once, everyone else syncs read-only, and renewing means running `match nuke` and regenerating in a planned window. It also documents which profiles exist. The risk is the store itself: it must be private, access-controlled, and the passphrase handled as a top-level secret.

### Q4. What does Xcode Cloud give you, and when would you not use it?

It gives hosted macOS machines with current Xcode versions, cloud-managed signing with no certificate handling, workflows with start conditions and post-actions straight into TestFlight, results in Xcode and App Store Connect, and custom scripts through `ci_post_clone.sh`, `ci_pre_xcodebuild.sh` and `ci_post_xcodebuild.sh`. For a small or medium team it is the fastest way to a working pipeline.

I would not make it the only CI when the repository is a monorepo with Android, backend or web code that needs one pipeline system; when we need fine control over caching, machine sizes or concurrency beyond its limits; when we rely on many integrations or custom reporting; or when compute-hour cost exceeds self-managed runners. A common split is general CI for PR checks and Xcode Cloud or fastlane for archive and TestFlight.

### Q5. Compare gym, scan, pilot and deliver.

They are fastlane's iOS actions for different stages. **gym** (`build_app`) archives and exports an `.ipa`, wrapping `xcodebuild archive` and `-exportArchive` with readable output and options for scheme, configuration and export method. **scan** (`run_tests`) runs tests on chosen simulators, retries, and writes JUnit, HTML and `.xcresult`. **pilot** (`upload_to_testflight`) uploads a build to App Store Connect, sets the changelog, and distributes it to internal or external groups, including a mode that only distributes an already uploaded build. **deliver** (`upload_to_app_store`) manages App Store metadata, screenshots and the binary, and submits for review with options such as automatic release and phased release. All of them accept an App Store Connect API key.

### Q6. How do you make an iOS CI pipeline fast and cheap?

Measure each stage, then:

- Run lint on Linux and fail fast before any macOS job starts.
- Cancel superseded runs with concurrency groups.
- Cache Swift package checkouts keyed by `Package.resolved`, and Ruby gems.
- Build once with `build-for-testing` and run tests in parallel on several simulators or machines with `test-without-building`.
- Put slow UI tests in a nightly run; keep a smoke subset on PRs.
- Use compilation caching where supported and keep modules small so incremental builds work.
- Only archive on main or release branches, never on every PR.
- For large teams, self-hosted Apple silicon machines are often cheaper and faster than hosted macOS minutes, if someone owns them.

### Q7. How do TestFlight internal and external testing differ?

Internal testers are members of your App Store Connect team, up to 100. Builds reach them as soon as processing finishes, with no review, so every main-branch build can go to internal groups automatically for dogfooding and QA. External testers are anyone with an email invite or a public link, up to 10,000. The first build of each version needs Beta App Review, which checks roughly what App Review checks, so plan a day of slack. External groups suit public betas and release candidates. Builds expire after 90 days in both cases. I attach "What to Test" notes from the changelog and keep separate groups for QA, internal staff and public beta so I can target each.

### Q8. Explain phased release and how you use it.

Phased release spreads an update over seven days to 1%, 2%, 5%, 10%, 20%, 50% and 100% of users who have automatic updates on. You can pause it if metrics look bad and resume later, or release to everyone early. It limits how many users get a broken build through automatic updates, but users who update manually and all new installs get the new version immediately.

I use it on every release, watching crash-free users, MetricKit hang and launch metrics, API error rates by app version and business metrics for the new version during the first days. If something is wrong I pause, turn off the offending feature with a flag, and ship a hotfix. Because the percentage is small early, statistics are noisy at first, so I compare against the previous version's same-age cohort rather than absolute numbers.

### Q9. How do you version and number builds?

The marketing version (`CFBundleShortVersionString`) follows a scheme like `major.minor.patch` and increases per App Store release; trains often bump minor every train and patch for hotfixes. The build number (`CFBundleVersion`) must be unique and increasing for uploads, so CI generates it: the CI run number, the latest TestFlight build plus one through the API, or a timestamp. It is written into the build with `increment_build_number` or as a build setting override, never committed. After upload, the commit gets a tag with version and build, and the crash reporter receives dSYMs keyed by the same build, so any crash maps back to source.

### Q10. How do you handle secrets in an iOS pipeline?

Secrets are the App Store Connect API key, the match passphrase and store credentials, crash reporter tokens, and any third-party upload tokens. They live in the CI's secret store, scoped to protected branches or environments with required reviewers, and are never available to pull requests from forks. They are passed as environment variables, not written to files that get archived, and logs are checked for accidental printing. Keys use the narrowest role and are rotated when someone with access leaves. Secrets the app needs at runtime are a separate problem: anything compiled into the binary is public, so the pipeline should not inject real secrets into the app at all.

### Q11. What quality gates do you put in the pipeline?

Gates that block a merge: lint errors, format check, build warnings treated as errors for new code, unit and snapshot test failures, and a coverage floor on core modules (a floor, not a target). Gates that block a release: UI regression suite on the release branch, no new crash signatures in internal TestFlight builds, app size budget, launch-time check on a reference device, privacy manifest present for all SDKs, and a release checklist signed off by the release manager. I avoid gates nobody acts on; each gate has an owner and a documented way to fix it.

### Q12. How do you deal with flaky UI tests in CI?

First measure: track pass rate per test across runs. Then quarantine: a flaky test is moved out of the blocking set with an owner and a ticket, not silently retried forever. Fix the common causes: waiting with fixed sleeps instead of `waitForExistence`, depending on network or real backends (use launch arguments to stub), animations (disable them in UI test launches), shared state between tests (reset the app with launch arguments), and simulator differences (pin device and OS). Xcode can retry failing tests (`-retry-tests-on-failure`), which is useful for diagnosis but hides problems if used as policy.

### Q13. What do you do when App Review rejects a release on train day?

Read the rejection carefully and reply in Resolution Center when the reviewer misunderstood (often missing demo credentials or a feature they could not reach). If it is a real issue, fix it on the release branch, upload a new build and resubmit, and if the release is time-critical request an expedited review with a clear reason. Meanwhile decide with product whether the train slips or ships without the feature by turning its flag off, since that may avoid a new build entirely when the rejected behaviour is flag-controlled. Afterwards, add the cause to the release checklist: demo account in review notes, account deletion reachable, purchase flows tested in sandbox, and so on.

### Q14. How would you design release management for 40 iOS engineers?

A weekly or two-weekly **release train** with a fixed schedule: branch cut on Monday, regression until Wednesday, submission on Thursday, phased release from Friday. **Trunk-based development** with feature flags so main is always releasable and unfinished work ships dark. A rotating **release manager** owns the train, with a checklist and a dashboard. Only fixes for release blockers are cherry-picked into the release branch, after landing on main first.

Automation does the mechanics: cut the branch, bump the version, build, upload, distribute to TestFlight groups, submit, tag and post release notes. Ownership is explicit: each feature team monitors its metrics during rollout, and the release manager can pause the rollout or flip kill switches. A hotfix process with an expedited review covers the rest.

> [!SENIOR]
> The senior answer is about predictability. A train that leaves on time every week takes pressure off individual features, because missing one train costs a week, not a quarter. The pipeline's job is to make the train boring: every step scripted, signing invisible, and the only human decisions being "is it good enough" and "do we pause".

## Problem solving

### Problem 1: Cut PR feedback time from 45 minutes to under 15

Your PR pipeline does a clean build, runs 2,400 unit tests, 300 snapshot tests and 180 UI tests on one macOS runner, sequentially, in about 45 minutes. Propose a new layout.

#### Solution

1. **Fail fast**: lint and format on a Linux runner in under a minute; macOS jobs depend on it.
2. **Build once**: one macOS job runs `xcodebuild build-for-testing` with cached packages and uploads the products and `.xctestrun` as an artifact.
3. **Fan out**: three macOS jobs download the build and run `test-without-building` with `-only-testing` subsets: unit tests (with parallel testing enabled), snapshot tests on a pinned simulator, and a UI smoke set of about 20 critical-flow tests.
4. **Move the rest**: the full UI suite runs nightly and on release branches.
5. **Cancel superseded runs** with concurrency groups.

```bash
# Job 1: build
xcodebuild build-for-testing \
  -workspace Rides.xcworkspace -scheme Rides-Dev \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -derivedDataPath build/DerivedData \
  -clonedSourcePackagesDirPath SourcePackages

# Jobs 2 to 4: test, each with its own -only-testing or test plan.
# The .xctestrun name includes the SDK version and architecture, so look it up in CI.
xcodebuild test-without-building \
  -xctestrun build/DerivedData/Build/Products/Rides-Dev_UnitTests_iphonesimulator27.0-arm64.xctestrun \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -parallel-testing-enabled YES \
  -resultBundlePath build/UnitTests.xcresult
```

Expected time: about 1 minute lint, 6 to 8 minutes build, 4 to 6 minutes for the slowest test shard, so roughly 12 to 15 minutes, at a similar macOS cost because the shards reuse one build and most UI tests moved to nightly.

### Problem 2: Automate the release train cut

Write a fastlane lane that cuts the release branch from main, bumps the marketing version, and pushes, so the train starts with one command.

#### Solution

```ruby
desc "Cut release/x.y from main and bump main to the next minor version"
lane :cut_release do
  ensure_git_status_clean
  sh("git fetch origin main && git checkout main && git pull --ff-only origin main")

  current = get_version_number(xcodeproj: "Rides.xcodeproj", target: "Rides") # e.g. 5.12.0
  major, minor, _patch = current.split(".").map(&:to_i)
  branch = "release/#{major}.#{minor}"

  # 1. Release branch keeps the current version.
  sh("git checkout -b #{branch} && git push origin #{branch}")

  # 2. Main moves to the next version so new work never shares a version with the train.
  sh("git checkout main")
  next_version = "#{major}.#{minor + 1}.0"
  increment_version_number(version_number: next_version, xcodeproj: "Rides.xcodeproj")
  commit_version_bump(message: "Bump version to #{next_version}", xcodeproj: "Rides.xcodeproj")
  push_to_git_remote(remote_branch: "main")

  UI.success("Cut #{branch}; main is now #{next_version}")
end
```

CI then builds every push to `release/**` and sends it to the QA TestFlight group. If the version lives in an xcconfig (`MARKETING_VERSION`), replace `increment_version_number` with a small `sh` that edits that file, because the action edits the project file.

## Recap

- Stages: lint, build for testing, unit and snapshot tests, UI smoke, archive, dSYM upload, TestFlight, review, phased release.
- Build once and fan out tests with `build-for-testing` and `test-without-building`; move the full UI suite to nightly.
- Xcode Cloud: workflows, cloud-managed signing, `ci_scripts` hooks, `CI_*` variables, committed `Package.resolved`.
- fastlane: `match` (read-only on CI), `gym`, `scan`, `pilot`, `deliver`, with an App Store Connect API key, never a personal Apple ID.
- GitHub Actions: pick Xcode explicitly, cache packages by `Package.resolved`, concurrency groups, secrets in protected environments.
- TestFlight internal: 100 team members, no review. External: 10,000 testers, Beta App Review for the first build of a version. 90-day expiry.
- Phased release is seven days, pausable, and not a rollback.
- Build numbers come from CI and must increase; tag commits with version and build.
- Release trains with trunk-based development, flags and a rotating release manager keep a large team shipping on time.
