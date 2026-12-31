---
title: Build Configuration, Schemes & Code Signing
summary: Targets, schemes, configurations and xcconfig files, environment setup, Info.plist and build settings, certificates and provisioning profiles, archiving, dSYMs and build time optimisation.
level: advanced
tags: [ios, xcode, build-settings, xcconfig, schemes, code-signing, provisioning, entitlements, dsym, build-performance]
checked: 2026-12-23
---

## Overview

Every iOS engineer can press Run. Senior engineers are expected to know what happens between the source code and a signed `.ipa` on a user's phone: which target is built, with which configuration, which settings come from where, which certificate signs it, which profile authorises it, and where the symbols go so crashes can be read later.

Interviewers ask about this because it is where real teams lose days: a staging build that talks to production, a CI job that fails with "No profile matching", a push capability missing from one environment, or crash reports nobody can symbolicate. A good answer shows a clean mental model (target, scheme, configuration, settings, signing) and the habits that keep it reproducible across a team and a CI machine.

## How it works under the hood

### The building blocks

| Concept | What it is | Example |
| --- | --- | --- |
| Project | A container of targets, files and project-level build settings | `Rides.xcodeproj` |
| Workspace | Groups projects and Swift packages so they resolve together | `Rides.xcworkspace` |
| Target | One product to build: an app, an extension, a framework, a test bundle | `Rides`, `RidesWidget`, `RidesTests` |
| Build configuration | A named set of build setting values | `Debug`, `Staging`, `Release` |
| Scheme | Which targets to build, and which configuration each action uses | `Rides-Staging` runs `Staging`, archives `Staging` |
| Build setting | A key/value that drives compilers, linkers and tools | `SWIFT_ACTIVE_COMPILATION_CONDITIONS`, `PRODUCT_BUNDLE_IDENTIFIER` |
| xcconfig | A text file holding build settings, checked into git | `Config/Staging.xcconfig` |

A **scheme** has six actions: Build, Run, Test, Profile, Analyze and Archive. Each action except Build picks one configuration. The default template runs and tests with Debug and profiles and archives with Release. That is why a performance problem seen in Instruments may not reproduce under Run: Profile uses a Release build with optimisation on.

### Where a build setting value comes from

Xcode resolves each setting through levels, from lowest to highest priority:

```mermaid
flowchart LR
  A["Platform defaults"] --> B["Project xcconfig"]
  B --> C["Project settings in the editor"]
  C --> D["Target xcconfig"]
  D --> E["Target settings in the editor"]
  E --> F["Command line: xcodebuild KEY=value"]
```

`$(inherited)` pulls in the value from the level below, which matters for list settings such as `OTHER_SWIFT_FLAGS` or `SWIFT_ACTIVE_COMPILATION_CONDITIONS`. Values typed in the editor override an xcconfig at the same level. Teams that use xcconfig files usually delete the editor values (select them and press Delete) so the files are the single source of truth and pull requests show configuration changes as plain diffs.

xcconfig files support `#include`, `#include?` (optional include, useful for an untracked local override file), conditional settings such as `OTHER_LDFLAGS[sdk=iphonesimulator*]` or `[arch=arm64]`, and variable substitution with `$(OTHER_SETTING)`.

### Environments: configurations vs schemes vs runtime config

Three common ways to model dev, staging and production:

| Approach | How | Good for | Cost |
| --- | --- | --- | --- |
| One configuration per environment | `Debug-Dev`, `Debug-Staging`, `Release-Staging`, `Release-Prod`, each with an xcconfig | Different bundle IDs, icons, entitlements, compile-time flags | Configurations multiply; every Swift package sees only Debug and Release names mapped by Xcode |
| One scheme per environment | `Rides-Dev`, `Rides-Staging`, `Rides-Prod`, each picking configurations | Making the choice explicit in Xcode and CI | Must be shared (checked in) so CI sees them |
| Runtime configuration | One binary, environment chosen from a bundled plist or a debug menu | QA switching backends without reinstalling | Production binary contains non-production URLs, so gate the switcher to internal builds |

Most teams combine the first two: an xcconfig per environment, a configuration that includes it, and a shared scheme per environment. Values such as `API_BASE_URL` are exposed to Swift through `Info.plist` with `$(API_BASE_URL)` and read once at launch into a typed `AppConfig`.

> [!NOTE]
> Swift packages only know two configurations, debug and release. Xcode maps a custom configuration to a package configuration by name: a name containing "debug" or "development" (`Debug-Dev`) builds packages as debug, and any other name (`Staging`) builds them as release. If a package must behave differently per environment, pass that through your app's config at runtime, not through package build settings.

### Info.plist and generated plists

Since Xcode 13, new projects set `GENERATE_INFOPLIST_FILE = YES` and describe plist keys as build settings with an `INFOPLIST_KEY_` prefix, for example `INFOPLIST_KEY_UILaunchScreen_Generation` or `INFOPLIST_KEY_NSCameraUsageDescription`. Xcode merges these with any `Info.plist` file you still provide. Custom keys (your `API_BASE_URL`) still need a real `Info.plist` entry, because only known keys have `INFOPLIST_KEY_` equivalents.

`CFBundleShortVersionString` is the marketing version (`MARKETING_VERSION`, for example 5.12.0) and `CFBundleVersion` is the build number (`CURRENT_PROJECT_VERSION`, for example 51200417). App Store Connect requires the build number to increase for each upload within a version.

### Code signing: the pieces and how they fit

Code signing proves two things: who built the app (identity) and that it has not changed since (integrity). iOS will only launch code whose signature chains to Apple and whose provisioning allows it on this device.

```mermaid
flowchart TD
  A["Private key in your keychain"] --> B["Signing certificate issued by Apple"]
  B --> E["Provisioning profile"]
  C["App ID: Team ID plus bundle ID, with capabilities"] --> E
  D["Device UDIDs, development and ad hoc only"] --> E
  E --> F["codesign embeds profile and entitlements, signs every binary"]
  G["Entitlements file"] --> F
  F --> H["Signed app bundle"]
```

| Piece | What it is | Notes |
| --- | --- | --- |
| Certificate | Apple-signed certificate for your public key: Apple Development or Apple Distribution | Worthless without its **private key**, which lives only in the keychain that created the signing request |
| App ID | Team ID prefix plus bundle identifier, with enabled capabilities | Explicit (`ABCDE12345.com.example.rides`) or wildcard (`ABCDE12345.com.example.*`); push, App Groups, Sign in with Apple and most capabilities need explicit |
| Entitlements | Key/value claims the binary makes, such as `aps-environment`, `com.apple.security.application-groups`, `keychain-access-groups` | Must be a subset of what the profile allows, or install fails |
| Provisioning profile | Signed by Apple: binds App ID, allowed certificates, entitlements and, for development and ad hoc, device UDIDs | Types: Development, Ad Hoc, App Store Connect, In-House (Enterprise program only) |
| Team ID | Ten-character identifier of the developer team | Prefix of App IDs and keychain access groups |

At build time, `codesign` signs every Mach-O binary in the bundle inside out: embedded frameworks, then extensions, then the app. It writes a code directory with hashes of every page and resource (`_CodeSignature/CodeResources`), embeds the profile as `embedded.mobileprovision`, and records the entitlements. At install and at every page-in, the kernel checks hashes against the signed code directory. Changing one byte of a resource after signing breaks the signature.

App Store builds are **re-signed by Apple** after review with Apple's own certificate. The distribution certificate on your upload proves the upload came from your team; it does not appear on users' devices.

### Automatic vs manual signing

**Automatic signing** (`CODE_SIGN_STYLE = Automatic`) lets Xcode create and refresh certificates and profiles with the signed-in account, or with an App Store Connect API key passed to `xcodebuild` through `-allowProvisioningUpdates` and `-authenticationKeyPath`. It is ideal for local development.

**Manual signing** (`CODE_SIGN_STYLE = Manual`, `PROVISIONING_PROFILE_SPECIFIER`, `CODE_SIGN_IDENTITY`) pins exact profiles. Teams with CI usually use manual signing for release configurations, with certificates and profiles managed by **fastlane match** or a similar tool, so every machine signs with the same identity and nobody's laptop creates a new certificate that revokes someone else's.

### Archive and export

```bash
# 1. Archive: a Release build plus dSYMs, stored as an .xcarchive bundle.
xcodebuild archive \
  -workspace Rides.xcworkspace \
  -scheme Rides-Prod \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath build/Rides.xcarchive

# 2. Export: re-sign for a distribution method and produce an .ipa (or upload directly).
xcodebuild -exportArchive \
  -archivePath build/Rides.xcarchive \
  -exportOptionsPlist Config/ExportOptions-AppStore.plist \
  -exportPath build/export
```

The `.xcarchive` holds the app under `Products/Applications`, the dSYMs under `dSYMs/`, and an `Info.plist` with version metadata. Export picks a method in `ExportOptions.plist`: `app-store-connect`, `release-testing` (ad hoc), `enterprise` or `debugging`. Xcode 15.3 renamed the older `app-store`, `ad-hoc` and `development` values, which still work with a deprecation warning.

### Bitcode is gone

Bitcode was an intermediate representation Apple could recompile on its servers. Xcode 14 deprecated it and the App Store no longer accepts bitcode. The practical consequence: **the dSYMs from your own archive are the final ones**. Before Xcode 14 you had to download recompiled dSYMs from App Store Connect; now you upload the archive's dSYMs to your crash reporter as part of the release job.

### dSYMs and symbolication

A release binary is stripped: crash addresses cannot be mapped to function names. With `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym`, the linker's debug information is collected into a separate `.dSYM` bundle. Each binary and its dSYM share a **UUID** per architecture. A crash report lists every loaded image with its UUID and load address; the symbolicator finds the dSYM with the matching UUID and translates `address - load address + vmaddr` into file, function and line.

```bash
# Which UUIDs does this binary have, and does the dSYM match?
dwarfdump --uuid build/Rides.xcarchive/Products/Applications/Rides.app/Rides
dwarfdump --uuid build/Rides.xcarchive/dSYMs/Rides.app.dSYM

# Symbolicate one frame by hand: load address and frame address come from the crash report.
xcrun atos -arch arm64 \
  -o build/Rides.xcarchive/dSYMs/Rides.app.dSYM/Contents/Resources/DWARF/Rides \
  -l 0x104b28000 0x104b3f2a4
```

Every framework you build (your own dynamic frameworks, Swift packages built as dynamic, extensions) has its own dSYM. Binary frameworks shipped as XCFrameworks should ship their dSYMs too; if a vendor does not, their frames stay unsymbolicated.

### Swift Build

Swift Build is the build engine behind Xcode, open-sourced in 2025. In Swift 6.4 it is also the default build system for Swift Package Manager, so `swift build` and Xcode now plan builds with the same engine. For app teams the practical effect is fewer differences between building a package on the command line and in Xcode.

### Build time optimisation

| Lever | What it does |
| --- | --- |
| Explicitly built modules | The build system scans dependencies and builds each module once as a separate task, instead of each compile implicitly building modules into a shared cache. Default for C and Objective-C since Xcode 16 and for Swift targets since Xcode 26 (opt out with `SWIFT_ENABLE_EXPLICIT_MODULES = NO`) |
| Compilation caching | Opt-in since Xcode 26 ("Enable Compilation Caching", `COMPILATION_CACHE_ENABLE_CACHING`): reuses outputs for identical inputs, which helps branch switches and clean CI builds |
| Modularisation | Split features into Swift packages or frameworks with narrow public interfaces so an edit rebuilds less, and builds parallelise |
| Compilation mode | `SWIFT_COMPILATION_MODE = incremental` for Debug, `wholemodule` for Release |
| Type-checker hot spots | `-Xfrontend -warn-long-function-bodies=100` and `-warn-long-expression-type-checking=100` flag slow expressions; add explicit types |
| Build Timeline and Build With Timing Summary | Show which tasks sit on the critical path and which scripts run on every build |
| Run script phases | Declare input and output files, or uncheck "Based on dependency analysis" only when needed, so scripts do not run every build |
| Debug settings | `ONLY_ACTIVE_ARCH = YES` and `DEBUG_INFORMATION_FORMAT = dwarf` in Debug; `dwarf-with-dsym` only for builds that ship |

## Code examples

### xcconfig files for three environments

```bash
// Config/Base.xcconfig
// Settings shared by every configuration.
IPHONEOS_DEPLOYMENT_TARGET = 17.0
SWIFT_VERSION = 6.0
MARKETING_VERSION = 5.12.0
CURRENT_PROJECT_VERSION = 1
DEVELOPMENT_TEAM = ABCDE12345
PRODUCT_NAME = Rides
ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon$(APP_ICON_SUFFIX)

// Optional, untracked file for a developer's own overrides.
#include? "Local.xcconfig"
```

```bash
// Config/Staging.xcconfig
#include "Base.xcconfig"

PRODUCT_BUNDLE_IDENTIFIER = com.example.rides.staging
APP_DISPLAY_NAME = Rides Staging
APP_ICON_SUFFIX = -Staging
SWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited) STAGING

// "//" starts a comment in xcconfig, so URLs need the $() trick to keep the slashes.
API_BASE_URL = https:/$()/api.staging.example.com
CODE_SIGN_ENTITLEMENTS = Rides/Rides-Staging.entitlements
```

```bash
// Config/Release.xcconfig
#include "Base.xcconfig"

PRODUCT_BUNDLE_IDENTIFIER = com.example.rides
APP_DISPLAY_NAME = Rides
APP_ICON_SUFFIX =
API_BASE_URL = https:/$()/api.example.com
CODE_SIGN_ENTITLEMENTS = Rides/Rides.entitlements
CODE_SIGN_STYLE = Manual
CODE_SIGN_IDENTITY = Apple Distribution
PROVISIONING_PROFILE_SPECIFIER = match AppStore com.example.rides
DEBUG_INFORMATION_FORMAT = dwarf-with-dsym
SWIFT_COMPILATION_MODE = wholemodule
```

The xcconfig files use `//` comments, so they are shown here in a `bash` block for highlighting only.

### Reading the configuration in Swift

```xml
<!-- Info.plist: values are substituted from build settings at build time -->
<key>APIBaseURL</key>
<string>$(API_BASE_URL)</string>
<key>CFBundleDisplayName</key>
<string>$(APP_DISPLAY_NAME)</string>
```

```swift
import Foundation

enum AppEnvironment: String, Sendable {
    case dev, staging, production

    static var current: AppEnvironment {
        #if DEV
        .dev
        #elseif STAGING
        .staging
        #else
        .production
        #endif
    }
}

struct AppConfig: Sendable {
    let environment: AppEnvironment
    let apiBaseURL: URL

    /// Read once at launch. Crash early and loudly if the build is misconfigured.
    static let shared: AppConfig = {
        guard
            let raw = Bundle.main.object(forInfoDictionaryKey: "APIBaseURL") as? String,
            let url = URL(string: raw), url.scheme == "https", url.host() != nil // "//" in an xcconfig leaves "https:"
        else {
            preconditionFailure("APIBaseURL missing or invalid in Info.plist")
        }
        return AppConfig(environment: .current, apiBaseURL: url)
    }()
}
```

`preconditionFailure` is deliberate: a staging build without a base URL should fail on the first launch on a developer's machine, not silently fall back to production.

### Entitlements per environment

```xml
<!-- Rides/Rides-Staging.entitlements -->
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>aps-environment</key>
    <string>development</string>
    <key>com.apple.developer.associated-domains</key>
    <array>
        <string>applinks:staging.example.com</string>
    </array>
    <key>com.apple.security.application-groups</key>
    <array>
        <string>group.com.example.rides.staging</string>
    </array>
    <key>keychain-access-groups</key>
    <array>
        <string>$(AppIdentifierPrefix)com.example.rides.staging.shared</string>
    </array>
</dict>
</plist>
```

`aps-environment` is rewritten to `production` by distribution profiles. Giving staging its own App Group and keychain group keeps staging and production data apart on a tester's device that has both installed.

### Inspecting a signed build

```bash
# An .ipa is a zip archive, so unpack it first.
unzip -q build/export/Rides.ipa -d build/export

# Which certificate signed it, and is the signature valid?
codesign -dvvv build/export/Payload/Rides.app
codesign --verify --deep --strict --verbose=2 build/export/Payload/Rides.app

# Which entitlements does the binary actually claim?
codesign -d --entitlements - --xml build/export/Payload/Rides.app

# What does the embedded profile allow? (decode the CMS envelope)
security cms -D -i build/export/Payload/Rides.app/embedded.mobileprovision | plutil -p -

# Which signing identities with private keys are on this machine?
security find-identity -v -p codesigning
```

`security find-identity -v` is the first command to run when CI says "no signing certificate found": if the identity is not listed, the private key is missing, no matter how many `.cer` files exist.

## Pitfalls and interview traps

> [!TRAP]
> "A provisioning profile contains the certificate, so I can sign with the profile alone." The profile lists which certificates are allowed. Signing needs the **private key** for one of them in the keychain. A `.cer` downloaded from the developer portal without its private key cannot sign anything, which is why teams store the `.p12` (certificate plus key) encrypted, for example with fastlane match.

> [!TRAP]
> "`#if DEBUG` tells me I'm in a development build." It tells you the `DEBUG` compilation condition was set, which only happens if the configuration's `SWIFT_ACTIVE_COMPILATION_CONDITIONS` includes it. A custom `Staging` configuration duplicated from Release does not define `DEBUG`. Define your own conditions (`STAGING`, `DEV`) explicitly and do not overload `DEBUG` with meaning about backends.

> [!WARNING]
> Writing a URL directly into an xcconfig (`API_BASE_URL = https://api.example.com`) yields `https:` because `//` starts a comment. Use `https:/$()/api.example.com`, or store only the host and build the URL in code.

> [!TRAP]
> "We have a staging scheme, but it isn't shared." Unshared schemes live in `xcuserdata` and are usually ignored by git. CI then fails with "scheme not found". Tick **Shared** in Manage Schemes so the scheme moves to `xcshareddata/xcschemes`.

> [!WARNING]
> Entitlements in the binary must be a subset of what the profile allows. Adding a capability in code (for example an App Group) without enabling it on the App ID and regenerating profiles produces builds that compile, sign and then fail to install with a vague "entitlements do not match" error, often only in the Release configuration.

> [!TRAP]
> "We'll download the dSYMs from App Store Connect later." That only made sense with bitcode. Today the dSYMs exist only in your archive. If the CI job does not keep the archive or upload the dSYMs, crashes from that build stay unreadable forever.

## Interview questions

### Q1. What is the difference between a target, a scheme and a build configuration?

A **target** is one product: the app, a widget extension, a framework, a test bundle. It has its own sources, resources, build phases and build settings. A **build configuration** is a named set of build setting values, such as Debug, Staging or Release; every target has a value for each setting in each configuration. A **scheme** ties them together for a task: it lists which targets to build and, for each action (Run, Test, Profile, Analyze, Archive), which configuration to use, plus run arguments, environment variables, diagnostics and test plans.

So "build the staging app for TestFlight" means choosing the staging scheme, whose Archive action uses the Staging configuration, which builds the app target and its embedded extension targets with the staging settings. Schemes must be marked Shared to be visible to CI and teammates.

### Q2. How do you set up dev, staging and production environments in an iOS project?

I create one xcconfig per environment that includes a shared base file, and a build configuration per environment that uses it. Each sets the bundle ID (so all three can be installed side by side), display name, app icon set, entitlements file, a compilation condition such as `STAGING`, and environment values like `API_BASE_URL`. Those values reach Swift through `Info.plist` substitution and are read once into a typed `AppConfig` that fails fast if anything is missing. Then I add one shared scheme per environment so CI and developers choose explicitly.

Separate bundle IDs also mean separate App IDs, push certificates or keys, App Groups and keychain groups, so staging data never mixes with production on a tester's phone. For QA convenience, internal builds can add a runtime backend switcher, compiled out of App Store builds.

### Q3. Why use xcconfig files instead of the build settings editor?

Because they are text. Settings in the editor live inside `project.pbxproj`, which is hard to read in a diff and a frequent source of merge conflicts. xcconfig files give readable pull requests, comments explaining why a flag exists, sharing through `#include`, conditional values (`[sdk=iphonesimulator*]`, `[config=Debug]`), and an optional untracked `Local.xcconfig` for personal overrides. The trade-offs: editor values at the same level still override the file, so you must clear them; the `//` comment rule breaks URLs; and newcomers may not know where a setting comes from. The Build Settings editor's "Levels" view shows the resolution chain, which answers that question quickly.

### Q4. Explain certificates, provisioning profiles, App IDs and entitlements.

A **certificate** is Apple's signature over your public key, identifying your team as Apple Development or Apple Distribution; the matching **private key** stays in your keychain and is what actually signs. An **App ID** is your Team ID plus bundle identifier, with the capabilities you enabled such as push, App Groups or Associated Domains. **Entitlements** are claims baked into the signed binary, such as `aps-environment` or the list of keychain groups. A **provisioning profile** is a document signed by Apple that says: this App ID, signed by these certificates, may use these entitlements, on these devices (development and ad hoc) or anywhere through the App Store.

When the app installs, iOS checks that the signature chains to Apple, that the profile matches the bundle ID and signing certificate, and that the binary's entitlements are a subset of the profile's.

### Q5. What happens when a distribution certificate expires or is revoked?

**Expiry** affects your ability to sign new builds. Apps already on the App Store keep working, because Apple re-signs App Store builds with its own certificate. You create a new certificate, regenerate profiles and carry on. For **ad hoc** and **enterprise** builds it is different: those are signed with your certificate and profile, so when the profile expires installed builds stop launching. **Revocation** is worse for enterprise apps: revoking an In-House certificate stops every app signed with it immediately. Revoking an App Store distribution certificate does not remove live App Store apps, but breaks pending signing on every machine using it. That is why a team should have one owner of distribution identities, managed through a tool like match, and nobody should click "Revoke" to fix a local signing error.

### Q6. Automatic or manual signing: which do you use and where?

Automatic signing for local development: Xcode creates development certificates per developer and adds devices to development profiles. It removes friction and avoids most signing questions on a team.

For release builds in CI I prefer **manual signing with a shared, encrypted signing repository**, typically fastlane match. Every machine installs the same distribution certificate and the same App Store profile, in read-only mode, so CI never creates or revokes anything. Builds become reproducible and the release configuration names its profile explicitly. Automatic signing in CI is possible with an App Store Connect API key and `-allowProvisioningUpdates`, and Xcode Cloud uses cloud-managed signing, but on self-managed CI I want signing to be a fixed input rather than a side effect.

### Q7. What is in an .xcarchive, and what does "export" do?

An `.xcarchive` is a bundle produced by the Archive action: the built app under `Products/Applications`, the dSYMs for the app and every embedded binary under `dSYMs`, and metadata (version, build number, scheme, signing identity) in its `Info.plist`. It is built with the Release configuration by default and signed with whatever identity the configuration specified.

**Export** takes the archived app and prepares it for a distribution method defined in `ExportOptions.plist`: `app-store-connect`, `release-testing` (ad hoc), `enterprise` or `debugging`. It re-signs with the right certificate and profile, processes the app for that destination and either writes an `.ipa` or uploads directly. Keeping the archive, not just the `.ipa`, matters because the dSYMs only exist there.

### Q8. Bitcode is gone. What changed for symbolication?

With bitcode, Apple recompiled your app on its servers, so the binary users ran was not the one you built and its dSYMs had to be downloaded from App Store Connect after processing. Xcode 14 deprecated bitcode and the App Store stopped accepting it, so the binary Apple ships is the one in your archive, re-signed but not recompiled. The dSYMs you produced are final. The release job should upload them to the crash reporter immediately and keep the archive as an artifact. It also simplified builds: no `ENABLE_BITCODE`, no bitcode-enabled third-party binaries, and no hidden symbol maps.

### Q9. How does symbolication work, and what do you do when a crash is unsymbolicated?

The crash report lists each frame as an image name plus address, and each loaded image with its UUID and load address. The symbolicator finds the dSYM whose UUID matches, subtracts the image's load address, adds the dSYM's own base address, and looks up the result in the DWARF data to get function, file and line, including inlined frames.

When frames are unsymbolicated I check, in order: is a dSYM for that UUID uploaded (`dwarfdump --uuid` on the archive); was `DEBUG_INFORMATION_FORMAT` set to `dwarf-with-dsym` for that configuration and target; is the frame from a third-party binary that shipped without dSYMs; and did the build come from a CI run whose archive was discarded. To fix the process, the dSYM upload step runs in the same job that uploads the build, and fails the job if any UUID is missing.

### Q10. How do you expose environment values to Swift code? What should never go there?

Build settings flow into `Info.plist` with `$(SETTING)` substitution, and Swift reads them through `Bundle.main.object(forInfoDictionaryKey:)` once at launch into a typed struct. Compile-time choices use `SWIFT_ACTIVE_COMPILATION_CONDITIONS` and `#if`. Some teams generate a Swift file from settings in a build phase or with a build tool plugin, which gives type safety but adds build steps.

What never goes there: secrets. Anything in `Info.plist`, xcconfig, or a Swift constant is inside the app bundle and readable by anyone with the `.ipa`. API base URLs, public client IDs and feature defaults are fine. Private API keys and signing secrets stay on the server or in CI secrets that never reach the binary.

### Q11. Your CI fails with "No signing certificate 'iOS Distribution' found" but it works on your Mac. How do you debug it?

That message means the keychain on the CI machine has no identity (certificate plus private key) matching the configuration. I run `security find-identity -v -p codesigning` in the job to see which identities exist. Common causes: the certificate was imported without its private key; it was imported into a keychain that is not in the search list or is locked (CI needs a temporary keychain created, unlocked and added to the list, which fastlane's `setup_ci` does); the configuration asks for "iOS Distribution" while the new certificate is named "Apple Distribution"; the certificate expired or was revoked; or a different team ID. The fix is to stop relying on manually imported identities and let a match-style step install the exact certificate and profile in read-only mode at the start of every job.

### Q12. How would you reduce clean and incremental build times of a large iOS app?

Measure first: Build With Timing Summary and the Build Timeline show the critical path; `-warn-long-function-bodies` and `-warn-long-expression-type-checking` point at slow type-checking. Then the levers in order of payoff:

- **Modularise**: features in Swift packages with small public interfaces so an edit rebuilds one module and its dependents, and modules build in parallel. Watch for a "god module" everyone depends on.
- **Explicit modules** (default for Swift since Xcode 26) and **compilation caching** (opt-in since Xcode 26), which make module builds deterministic and reuse outputs across branch switches and clean CI builds.
- Fix **run script phases** without input and output files, which run on every build.
- Debug settings: incremental mode, `dwarf` not dSYM, active architecture only.
- Code hot spots: big literal expressions, chained operators and complex generic or result-builder code without type annotations.

I track build time as a metric in CI so regressions show up in review.

### Q13. A tester installs both staging and production builds and push notifications break for one of them. What is likely wrong?

Each bundle ID is a separate App ID, so each needs push enabled on its own App ID and its own `aps-environment` entitlement in its provisioning profile. Common mistakes: staging uses a profile generated before push was enabled; the staging build is a development-signed build (`aps-environment = development`) registering tokens with the sandbox APNs environment while the backend sends to production APNs, or the reverse; the backend uses the wrong `apns-topic` (it must be the bundle ID of that build); or both builds share one token table and overwrite each other. The fix is per-environment configuration end to end: bundle ID, entitlements, APNs environment and topic on the backend, and device tokens stored per app.

### Q14. What would a senior engineer standardise about builds and signing on a team of 30?

I'd make the build reproducible and boring:

- All settings in reviewed xcconfig files; no editor values; shared schemes per environment checked in.
- One owner and one source for distribution identities: match with read-only access in CI and for developers, and an App Store Connect API key instead of personal Apple IDs.
- A release lane that archives, exports, uploads, uploads dSYMs and tags the commit, runnable locally and in CI with the same command.
- Build numbers derived from CI (or from the latest TestFlight build plus one), never edited by hand.
- Build time and app size tracked per pull request with budgets.
- A runbook for certificate expiry with calendar reminders, because the annual expiry otherwise surprises someone on release day.

> [!SENIOR]
> The senior signal is treating build configuration as production infrastructure. A misconfigured staging build that points at production, or a missing dSYM upload, is an incident even though no Swift code was wrong. Owning that layer, with review, automation and a runbook, is what lets thirty people ship every week without a "signing expert" in the room.

## Problem solving

### Problem 1: Fail the build if the environment is misconfigured

Your staging builds have twice shipped to testers pointing at the production API because someone edited a build setting in the editor. Add a guard that fails the build, not the app launch, when the bundle ID and API host do not match the configuration.

#### Solution

A run script phase after "Copy Bundle Resources" reads the processed `Info.plist` and checks it against the configuration name.

```bash
#!/bin/bash
# Run script phase: "Validate environment".
# Input file: $(TARGET_BUILD_DIR)/$(INFOPLIST_PATH)
# Output file: $(DERIVED_FILE_DIR)/environment-validated
set -euo pipefail

PLIST="${TARGET_BUILD_DIR}/${INFOPLIST_PATH}"
API_URL=$(/usr/libexec/PlistBuddy -c "Print :APIBaseURL" "$PLIST")
BUNDLE_ID=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$PLIST")

fail() { echo "error: $1"; exit 1; }

case "${CONFIGURATION}" in
  Debug|Staging)
    [[ "$API_URL" == *"api.example.com"* && "$API_URL" != *"staging"* ]] \
      && fail "${CONFIGURATION} build points at the production API: ${API_URL}"
    [[ "$BUNDLE_ID" == "com.example.rides" ]] \
      && fail "${CONFIGURATION} build uses the production bundle ID"
    ;;
  Release)
    [[ "$API_URL" != "https://api.example.com" ]] \
      && fail "Release build must use the production API, got ${API_URL}"
    [[ "$BUNDLE_ID" != "com.example.rides" ]] \
      && fail "Release build must use com.example.rides, got ${BUNDLE_ID}"
    ;;
esac

touch "${DERIVED_FILE_DIR}/environment-validated"
```

Lines starting with `error:` appear as build errors in Xcode. Declaring the input and output files keeps the script from running on every build. Pair it with a review rule that `project.pbxproj` changes to build settings are rejected, since all settings belong in xcconfig files.

### Problem 2: Verify that every binary in an archive has a matching dSYM

Write a script for the release job that fails if any Mach-O in the archived app (app, extensions, embedded frameworks) has no dSYM with the same UUID.

#### Solution

```bash
#!/bin/bash
# Usage: verify-dsyms.sh build/Rides.xcarchive
set -euo pipefail

ARCHIVE="$1"
APP_DIR=$(find "$ARCHIVE/Products/Applications" -maxdepth 1 -name "*.app" | head -n 1)
DSYM_DIR="$ARCHIVE/dSYMs"

# Collect every UUID provided by the dSYMs.
DSYM_UUIDS=$(find "$DSYM_DIR" -name "*.dSYM" -exec dwarfdump --uuid {} \; | awk '{print $2}' | sort -u)

missing=0
# Every executable Mach-O inside the app bundle.
while IFS= read -r binary; do
  if file "$binary" | grep -q "Mach-O"; then
    for uuid in $(dwarfdump --uuid "$binary" | awk '{print $2}'); do
      if ! grep -q "$uuid" <<< "$DSYM_UUIDS"; then
        echo "error: no dSYM for $(basename "$binary") ($uuid)"
        missing=1
      fi
    done
  fi
done < <(find "$APP_DIR" -type f -perm +111)

exit $missing
```

`dwarfdump --uuid` prints one line per architecture slice, so the check also catches a dSYM built for the wrong slice. Run it after `xcodebuild archive` and before upload. If a third-party XCFramework ships without dSYMs, list it in an allow-list with a ticket to the vendor rather than disabling the check.

## Recap

- Target is a product, configuration is a set of setting values, scheme picks targets and a configuration per action; share schemes for CI.
- Keep settings in xcconfig files with `#include` and `$(inherited)`; clear editor values; mind that `//` starts a comment.
- Model environments with one configuration and xcconfig each, separate bundle IDs, entitlements, App Groups and keychain groups.
- Expose config through `Info.plist` substitution into a typed `AppConfig` that fails fast; never put secrets in the bundle.
- Signing needs a certificate's private key; the profile binds App ID, certificates, entitlements and devices; entitlements must be a subset of the profile.
- Automatic signing locally, manual signing with a shared encrypted store (match) in CI.
- Archive then export with `ExportOptions.plist`; keep the archive because the dSYMs live there.
- Bitcode is gone, so your archive's dSYMs are final: upload them in the release job and verify UUIDs.
- Explicit modules are the default for Swift since Xcode 26; compilation caching is opt-in; modularise and fix script phases for build speed.
