---
title: Signing, App Bundles & Play Delivery
summary: How Android app identity rests on the signing certificate, upload key versus app signing key under Play App Signing, key rotation and the APK signature schemes from v1 to v3.2, how an Android App Bundle becomes split APKs, Play Feature and Asset Delivery, version codes, internal app sharing and the 2026 Play requirements.
level: advanced
tags: [android, kotlin, signing, play-app-signing, app-bundle, apksigner, bundletool, play-feature-delivery, play-asset-delivery, release]
checked: 2026-12-23
---

## Overview

On Android, an app's identity is two things: its **package name** and the **certificate that signed it**. The package manager will only install an update over an existing app if the update is signed by the same key (or by a key that the old key has explicitly vouched for through rotation). Lose that key and you can never update the app again. Leak it and someone else can ship an "update" to your users.

That single rule explains most of this topic. Play App Signing exists so the key that really matters lives in Google's key management service, not on a laptop. The upload key exists so a leak on the developer side is recoverable. The APK signature schemes exist because the original JAR signing left parts of the file unprotected and had no way to change keys. And Android App Bundles depend on Play App Signing, because Google has to sign the split APKs it generates for each device.

Interviewers ask about this for three reasons. It is where real production incidents come from (a lost keystore, App Links failing because `assetlinks.json` lists the upload key, Google Sign-In breaking in the Play build only). It tests whether you understand the delivery pipeline from `./gradlew bundleRelease` to bytes on a device. And it is a lead-level responsibility: someone has to own the keys, the version code scheme and the Play requirements calendar.

This page covers keys and keystores, Play App Signing, the signature schemes and key rotation, the App Bundle format and split APKs, Play Feature Delivery and Play Asset Delivery, version codes, internal app sharing, and the Play requirements that apply in December 2026. CI/CD Pipelines owns how signing runs on a CI machine; Release Management & Staged Rollouts owns tracks and rollouts; Modularization Strategies owns how to structure dynamic feature modules; R8, Shrinking & App Size owns size work beyond delivery.

## How it works under the hood

### Why signing exists: identity, not secrecy

Signing does not hide anything. An APK is a ZIP file that anyone can unpack. The signature answers one question for the platform: **who is allowed to replace this app?**

| What the platform uses the certificate for | Consequence |
| --- | --- |
| Update integrity | An update with a different signing certificate is rejected with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. The user would have to uninstall and lose data. |
| Signature permissions | A permission declared with `android:protectionLevel="signature"` is granted only to apps signed with the same certificate as the declaring app. |
| Shared UID (deprecated) | `android:sharedUserId` required the same certificate. It is deprecated and should not be used in new apps. |
| Third-party verification | App Links (`assetlinks.json`), Google Sign-In, Maps and Firebase API key restrictions, Facebook login: all check the SHA-1 or SHA-256 fingerprint of the certificate on the device. |
| Play Protect and installers | Detect apps that claim a package name but are signed by someone else. |

The certificate is usually self-signed. No certificate authority is involved: Android trusts "the same key as last time", not "a key someone vouched for". That is why the key is so valuable and why losing it is final.

### Keystores, keys and passwords

A **keystore** is a file that holds one or more private keys, each with a certificate chain, under an **alias**.

| Item | What it is | Notes |
| --- | --- | --- |
| Keystore file | `upload.jks` or `upload.p12` | PKCS12 is the `keytool` default since JDK 9. JKS is the older Java format. |
| Store password | Protects the file | Needed to open the keystore |
| Key alias | Name of one key entry | One keystore can hold several keys |
| Key password | Protects the key entry | With PKCS12, `keytool` uses the store password for the key as well |
| Validity | Certificate expiry | Android recommends at least 25 years. For Google Play the validity must end after 22 October 2033. |

The **debug keystore** (`~/.android/debug.keystore`, alias `androiddebugkey`, password `android`) is created by the build tools on first use. Every developer machine has a different one, which is why a debug build installed from one laptop cannot be updated by a debug build from another. Teams that need stable debug signatures (for Google Sign-In in debug, or for sharing debug builds) commit a shared debug keystore, which is fine because it protects nothing.

The certificate's expiry is checked at install time, not afterwards. An installed app keeps working after its certificate expires, but you cannot ship updates signed with an expired certificate to new installs, which is why the long validity matters.

### Play App Signing: two keys, two jobs

With **Play App Signing**, there are two keys:

| | Upload key | App signing key |
| --- | --- | --- |
| Who holds it | You (team, CI secret store) | Google, in its key management service |
| What it signs | The `.aab` (or APK) you upload | The APKs installed on users' devices |
| Who verifies it | Play Console, on upload | The Android package manager, on install and update |
| If lost | Request an **upload key reset** in Play Console | Nothing you need to do: Google still holds it |
| If leaked | Reset the upload key, an attacker cannot ship to users through Play | Request a key upgrade (rotation) |
| Fingerprint matters for | Nothing outside Play Console | App Links, Google APIs, Firebase, any SDK that checks the signing certificate |

```mermaid
flowchart LR
  A["Developer or CI"] -->|"signs with upload key"| B["app-release.aab"]
  B --> C["Play Console"]
  C -->|"verifies upload key, then strips it"| D["Bundle stored by Play"]
  D -->|"bundletool generates splits"| E["Split APKs per device"]
  E -->|"signed with app signing key"| F["User device"]
  F -->|"package manager checks app signing certificate"| G["Install or update"]
```

Since August 2021, new apps on Google Play must be published as Android App Bundles, which means every new app uses Play App Signing. Existing apps that still self-sign APKs can opt in by transferring their key (Play's PEPK tool encrypts the private key for upload). Google recommends that the upload key and the app signing key be different keys, so that a leak of the key on your side never becomes a leak of the key on users' devices.

Two newer details matter in 2026:

- **Quantum-ready hybrid signing.** Play Console now enrols new apps with Google-generated hybrid app signing keys: a classical RSA 4096-bit key paired with a post-quantum **ML-DSA-65** key. Android 17 devices verify the hybrid signature through APK Signature Scheme v3.2; older devices verify only the classical key. You then register more than one fingerprint with API providers.
- **Distributing outside Play.** If you also ship on other stores or as a direct download, either provide your own app signing key when you set up the app (so Google uses the key you use everywhere), or let Google generate it and download a **signed universal APK** from Play Console or the Play Developer API for other channels.

> [!NOTE]
> The upload key must be RSA 2048-bit or stronger. Keep two copies of the upload keystore in separate secure places (a password manager vault and the CI secret store) and record who has access. A reset is possible but takes time and blocks releases while it is processed.

### APK signature schemes

The scheme is the format of the signature inside the APK. Newer schemes are faster to verify and protect more of the file. A modern APK carries several blocks so it installs on old and new devices.

| Scheme | Introduced | What it signs | Why it exists |
| --- | --- | --- | --- |
| v1 (JAR signing) | Android 1.0 | Individual ZIP entries, listed in `META-INF/MANIFEST.MF`, `*.SF`, `*.RSA` | Original scheme. Does not protect ZIP metadata, and verification must decompress every entry, which is slow. |
| v2 | Android 7.0 (API 24) | The whole file as a blob, through an **APK Signing Block** inserted before the ZIP Central Directory | Any change to the bytes breaks it. Much faster verification. |
| v3 | Android 9 (API 28) | Same as v2, plus a **proof-of-rotation** lineage | Allows changing the signing key while keeping the app identity |
| v3.1 | Android 13 (API 33) | A separate v3.1 block that applies only from a given SDK level | Rotation that targets new devices while older devices keep seeing the original key |
| v4 | Android 11 (API 30) | A Merkle tree of the APK in a separate `.idsig` file | Incremental install over ADB (streaming install of large APKs). Requires a v2 or v3 signature as well. |
| v3.2 | Android 17 (API 37) | A hybrid block with exactly two signers: one classical (RSA or ECDSA) and one post-quantum (ML-DSA-65 or ML-DSA-87) | Post-quantum signatures. The APK still carries a v3.0 or v3.1 block for older devices. |

```mermaid
flowchart TD
  A["APK file"] --> B["ZIP entries: classes.dex, resources.arsc, res, lib"]
  A --> C["APK Signing Block"]
  A --> D["ZIP Central Directory"]
  A --> E["End of Central Directory"]
  C --> F["v2 block"]
  C --> G["v3.0 or v3.1 block with lineage"]
  C --> H["v3.2 hybrid block on Android 17"]
  B --> I["META-INF v1 signature files, only if minSdk below 24"]
```

The device uses the newest scheme it understands and ignores the rest. To stop an attacker from removing a newer block and leaving only an older, weaker one ("stripping"), each block carries attributes that tell the verifier which newer blocks must also be present. A device in the declared SDK range that finds the newer block missing rejects the APK.

**What this means for your build.** The Android Gradle Plugin signs with the schemes your `minSdk` needs. If `minSdk` is 24 or higher, v1 is not needed and AGP leaves it out; v2 is on. v3 is opt-in for an ordinary (unrotated) key: set `enableV3Signing = true`. The flags live on the signing config (`enableV1Signing`, `enableV2Signing`, `enableV3Signing`, `enableV4Signing`). With Play App Signing, the schemes on the device APK are chosen by Play, not by your upload signature.

> [!TRAP]
> **"I modified the APK after signing (zipalign, adding a file) and it still installs on old devices."** With v1 only, ZIP metadata changes go unnoticed. With v2 and later, any byte change after signing breaks verification. The order is always: build, `zipalign`, then sign. `apksigner` signs after alignment; `jarsigner` (v1 only) used to be run before `zipalign`, which is a common source of confusion in old scripts.

### Key rotation

Before Android 9, a signing key could never change. APK Signature Scheme v3 added a **signing certificate lineage**: a chain where each old key signs a record that says "the next key is also me", with **capabilities** that say what the old key's identity is still trusted for (installed data, shared UID, permissions, rollback, auth).

```mermaid
sequenceDiagram
  participant Old as OldKey
  participant New as NewKey
  participant PM as PackageManager
  Old->>New: Signs lineage entry, new key is a successor
  Note over New: APK signed with NewKey, carries lineage
  PM->>PM: Installed app is signed with OldKey
  PM->>PM: Reads lineage, finds OldKey vouched for NewKey
  PM->>PM: Accepts update, app identity continues
```

**v3.1** fixed a practical problem with v3: some devices on older releases had bugs with rotated keys, so teams avoided rotating. v3.1 puts the rotated signer in a separate block that applies only from Android 13. Devices on Android 9 to 12 keep verifying the original key in the v3.0 block. You choose the cut-off with `--rotation-min-sdk-version` in `apksigner`.

**With Play App Signing**, you do not run `apksigner rotate` yourself. Play Console offers an **app signing key upgrade** (about once a year, for example after a suspected compromise or to move to a stronger key). Enforcement depends on the device:

| Device | What is enforced after an upgrade |
| --- | --- |
| Android 17 (API 37) and later | The upgraded key, including the hybrid quantum-ready key, through v3.2 |
| Android 13 to 16 (API 33 to 36) | The latest classical key, strictly, through v3.1 |
| Android 7 to 12 (API 24 to 32) | The platform does not enforce the upgraded key; Play Protect checks that updates use it |

Older platform features that compare certificates directly (for example signature permissions shared with another app) may still see the legacy key on older devices. If several apps share a key for signature permissions, plan the upgrade for all of them together.

> [!WARNING]
> After a key upgrade, every external system that pins the certificate fingerprint must be updated: `assetlinks.json` for App Links, Google Cloud and Firebase API key restrictions, OAuth client IDs for Google Sign-In, Facebook key hashes, and any server that verifies Play Integrity verdicts against a certificate digest. Add the new fingerprints **before** the upgraded build reaches users, and keep the old ones until all devices are off it.

### The Android App Bundle format

An `.aab` is a publishing format, not an installable one. It is a ZIP with one directory per module, compiled resources in protocol buffer format, and metadata Play uses to generate APKs.

```text
app-release.aab
  BundleConfig.pb              # bundletool version, split dimensions, compression settings
  BUNDLE-METADATA/             # R8 mapping file, baseline profile, native debug symbols
  base/
    manifest/AndroidManifest.xml   # proto format, not binary XML
    dex/classes.dex ...
    res/ ...
    resources.pb               # resource table in proto format
    lib/arm64-v8a/libfoo.so
    lib/armeabi-v7a/libfoo.so
    assets/
    root/                      # files placed at the root of the APK
  feature_camera/              # a dynamic feature module, same layout
  asset_pack_levels/           # an asset pack
  META-INF/                    # the upload signature
```

Play runs **bundletool** on the bundle to produce an **APK set**, then serves each device only the APKs it needs. This is often called Dynamic Delivery.

| APK type | Contains | Who gets it |
| --- | --- | --- |
| Base APK | Code and resources every device needs, the manifest | Everyone |
| Configuration APKs (ABI) | Native libraries for one ABI, such as `arm64-v8a` | Devices with that ABI |
| Configuration APKs (screen density) | Drawables for one density bucket | Devices in that bucket |
| Configuration APKs (language) | Strings for one language | Devices whose system languages include it, plus languages added later |
| Feature APKs | Code and resources of a dynamic feature module | Install-time, conditional, or on-demand |
| Standalone APKs | Everything merged, one per configuration | Devices before Android 5.0 that cannot install splits |
| Universal APK | Everything merged into one file | Not served by Play to devices; for testing and other stores |

```mermaid
flowchart LR
  A["app.aab"] --> B["bundletool in Play"]
  B --> C["base.apk"]
  B --> D["config.arm64_v8a.apk"]
  B --> E["config.xxhdpi.apk"]
  B --> F["config.en.apk and config.fr.apk"]
  B --> G["feature_camera.apk"]
  C --> H["Pixel, arm64, xxhdpi, English and French"]
  D --> H
  E --> H
  F --> H
```

The device installs the base and its configuration APKs atomically as one app (split APKs have been supported since Android 5.0). From the app's point of view they are one package with one `ApplicationInfo`, plus `splitSourceDirs` listing the extra files.

Why this matters in practice:

- **Size**: users download only their ABI, density and languages. An app with large native libraries for four ABIs typically saves the most.
- **Language splits and in-app language pickers**: a device only has the languages that were in its system settings at install time. If your app lets users pick a language that is not a system language, either request the language split on demand (`SplitInstallRequest.addLanguage`) or disable language splitting so all strings ship in the base.
- **Native libraries**: since Android 6.0, native libraries can be loaded directly from an uncompressed, page-aligned APK instead of being extracted to disk, which saves storage. AGP packages them uncompressed by default for modern `minSdk`. Since 1 November 2025, Google Play requires new apps and updates that target Android 15 or higher and ship native code to support **16 KB memory page sizes**, which means libraries built with 16 KB ELF alignment (recent NDK releases do this by default) and packaging that keeps them aligned.
- **Metadata goes to Play**: the R8 mapping file and native debug symbols inside `BUNDLE-METADATA` let Play Console deobfuscate crash and ANR stacks without a separate upload.

### Play size limits

These limits apply to the **compressed download size** that Play computes after upload.

| Component | Limit |
| --- | --- |
| Base module | 500 MB |
| Each feature module | 500 MB |
| Each asset pack | 1.5 GB |
| All modules plus install-time asset packs | 4 GB |
| All fast-follow and on-demand asset packs | 30 GB |
| Legacy APK-only apps | 100 MB |

Apps above 200 MB trigger a (non-blocking) warning for users on mobile data, which in practice is the number product teams care about. `bundletool get-size total` estimates the download size before upload.

### Play Feature Delivery

A **dynamic feature module** (Gradle plugin `com.android.dynamic-feature`) is a module packaged as its own split. The dependency direction is inverted compared with a normal library: the feature module depends on `:app`, and `:app` lists the features in `dynamicFeatures`. The base cannot reference classes in a feature at compile time, so navigation into a feature goes through a class name, reflection, `ServiceLoader` or a DI entry point.

| Delivery option | Manifest element | When it downloads |
| --- | --- | --- |
| Install-time | `<dist:install-time/>` | With the app. Can be uninstalled later with `deferredUninstall` only if marked `<dist:removable dist:value="true"/>`; by default it is not removable. |
| Conditional | `<dist:install-time>` with `<dist:conditions>` | At install, only if the device matches: `dist:device-feature`, `dist:min-sdk`, `dist:max-sdk`, `dist:user-countries` |
| On-demand | `<dist:on-demand/>` | When the app requests it through `SplitInstallManager` |
| Instant-enabled (legacy) | `dist:instant="true"` | No longer: Google Play Instant was shut down in December 2025 |

`dist:fusing include="true"` tells bundletool to merge the module into standalone APKs for devices before Android 5.0.

**The on-demand flow**: the app builds a `SplitInstallRequest`, calls `SplitInstallManager.startInstall`, and observes session states: `PENDING`, `REQUIRES_USER_CONFIRMATION` (large downloads need consent), `DOWNLOADING`, `DOWNLOADED`, `INSTALLING`, `INSTALLED`, `FAILED`, `CANCELED`. After install, the new code and resources are visible to new processes immediately, but the **current process** must be told about them with `SplitCompat.install(context)` (in the `Application` and in each activity of the feature), otherwise the activity cannot find its own resources.

**Libraries**: the old monolithic `com.google.android.play:core` library was split into `feature-delivery`, `asset-delivery`, `app-update` and `review` (each with a `-ktx` variant). The monolithic artifact is not compatible with apps targeting Android 14 or higher, because of a broadcast receiver registration change, so any project still on it must migrate before it can meet the target API requirement.

> [!SENIOR]
> Dynamic features save install size, but they cost build complexity (inverted dependencies, reflection-based navigation, harder testing, `SplitCompat` everywhere, a second code path for "module not yet installed"). A senior engineer uses them where the saving is large and the feature is used by a minority: an AR mode, a heavy editor, a region-specific payment method. For build speed and ownership, ordinary library modules give the same benefits without any delivery risk.

### Play Asset Delivery

Asset packs (Gradle plugin `com.android.asset-pack`) carry large non-code files: game levels, ML models, video, map data. They contain no code.

| Mode | Download | Served as | Counts towards the store-listed app size |
| --- | --- | --- | --- |
| `install-time` | With the app | Split APKs, read through `AssetManager` | Yes |
| `fast-follow` | Right after install, without the user opening the app | Archives expanded into internal storage | No |
| `on-demand` | When the app requests it | Archives expanded into internal storage | No |

Fast-follow and on-demand packs are read with `AssetPackManager.getPackLocation(...)`, through normal file APIs. The app cannot assume they are present: users can clear them and Play can move them, so code must check the location each session and treat the files as read-only. **Texture compression format targeting** lets a bundle carry textures in several formats (ASTC, ETC2 and others) and serves each device the one its GPU supports; **device tier targeting** serves different asset quality to low and high end devices.

### Version codes and version names

| Property | Type | Rules | Shown to users |
| --- | --- | --- | --- |
| `versionCode` | Positive integer | At most 2,100,000,000. Every upload to Play needs a new one. An update only reaches a device if its code is higher than the installed one. | No |
| `versionName` | Free string | No rules. Usually `major.minor.patch`. | Yes |

Downgrades are not possible through Play: a device on version code 5023 never installs 5022, even if you "roll back" in a track. Rolling back means shipping the old code under a new, higher version code.

Common schemes:

| Scheme | Example | Trade-off |
| --- | --- | --- |
| CI run number | `4817` | Monotonic per pipeline, but resets if you change CI systems |
| Derived from semantic version | `major * 10_000_000 + minor * 100_000 + patch * 1_000 + build` | Readable, sortable; must budget digits so hotfixes never collide |
| Latest Play version code plus one | Read through the Play Developer API | Always valid, needs API access during the build |
| Timestamp | `yyMMddHH` | Monotonic, but only one build per hour; adding minutes (`yyMMddHHmm`) already overflows the 2.1 billion limit |

Before App Bundles, multi-APK apps encoded the ABI or density in the version code (for example a leading digit per ABI) because each APK needed its own code. With a bundle there is one version code per release, and Play handles the variants.

### Internal app sharing

**Internal app sharing** lets anyone with upload permission in Play Console upload a bundle or APK and get a link that installs it through the Play Store, within minutes, with no review and **without consuming a version code**. Testers must turn on internal app sharing in the Play Store app's settings (developer options there are unlocked by tapping the Play Store version). It is the fastest way to test what Play really generates from your bundle, including feature modules, asset packs, in-app updates and language splits.

One catch: internal app sharing re-signs builds with an **internal app sharing certificate**, not your app signing key. A build installed from an internal sharing link cannot update, or be updated by, the Play-installed app; the tester must uninstall first. Register that certificate's fingerprint too if you test Google Sign-In or App Links through it.

### Play requirements in force in December 2026

| Requirement | Since | What it means |
| --- | --- | --- |
| App Bundles for new apps | August 2021 | New apps publish `.aab`, which implies Play App Signing |
| Target API 36 | 31 August 2026 | New apps and updates for phones, tablets and foldables must target Android 16 (API 36). Wear OS and Android Automotive OS: API 35. Android TV and Android XR: API 34. An extension to 1 November 2026 could be requested. |
| Existing apps target API 35 | 31 August 2026 | Apps below API 35 stop being offered to new users on devices running a newer Android version than their target |
| 16 KB page size support | 1 November 2025 | New apps and updates targeting Android 15 or higher with native code |
| Developer verification | Enforcement from 30 September 2026 in initial regions | Apps installed from participating stores (Google Play, Galaxy Store and several manufacturers' stores) in Brazil, Indonesia, Singapore and Thailand must be registered by a verified developer. Direct downloads and other stores are not covered yet; a global rollout for all apps on certified devices starts in 2027. Play developers are verified through Play Console and Play registers eligible apps automatically; apps distributed outside Play are registered in the Android Developer Console. |
| Testing before production for new personal accounts | Accounts created after 13 November 2023 | A closed test with at least 12 testers opted in for the last 14 days before applying for production access |

The target API level is set with `targetSdk` in Gradle. On AGP 9, if `targetSdk` is not set it defaults to `compileSdk`, which makes an accidental bump possible when someone raises `compileSdk`; set it explicitly.

## Code examples

### Creating an upload key and exporting its certificate

```bash
# Create the upload keystore once. PKCS12 is the default store type on modern JDKs.
keytool -genkeypair -v \
  -keystore upload.p12 -storetype PKCS12 \
  -alias upload \
  -keyalg RSA -keysize 4096 \
  -validity 10000 \
  -dname "CN=Example Rides, O=Example, C=GB"

# Print fingerprints (what you register with Play Console for an upload key reset).
keytool -list -v -keystore upload.p12 -alias upload

# Export the certificate as PEM, which Play Console asks for in an upload key reset.
keytool -export -rfc -keystore upload.p12 -alias upload -file upload_certificate.pem

# Base64 the keystore for a CI secret (never commit the file).
base64 -w 0 upload.p12 > upload.p12.base64   # macOS: base64 -i upload.p12
```

`-validity 10000` is about 27 years, which satisfies the "after 22 October 2033" rule for Play with a large margin. The upload key's certificate never reaches users, but it still needs a sensible lifetime so you are not forced into a reset.

### Signing config in Gradle without secrets in the repository

```kotlin
// app/build.gradle.kts
import java.util.Properties

// Local developers keep values in ~/.gradle/gradle.properties or keystore.properties (git-ignored).
// CI passes the same values as environment variables.
val keystoreProps = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use(::load)
}

fun secret(name: String): String? =
    System.getenv(name) ?: keystoreProps.getProperty(name)

android {
    namespace = "com.example.rides"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.example.rides"
        minSdk = 26
        targetSdk = 36          // set explicitly: on AGP 9 it would otherwise follow compileSdk
        versionCode = 1         // overridden per build by CI, see the versioning example
        versionName = "5.12.0"
    }

    signingConfigs {
        create("upload") {
            val path = secret("UPLOAD_KEYSTORE_PATH")
            if (path != null) {
                storeFile = file(path)
                storePassword = secret("UPLOAD_KEYSTORE_PASSWORD")
                keyAlias = secret("UPLOAD_KEY_ALIAS")
                keyPassword = secret("UPLOAD_KEY_PASSWORD")
            }
            // minSdk 26 means v1 is not needed and v2 is on (both AGP defaults); v3 has to be asked for.
            enableV1Signing = false
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Only attach the signing config when the secrets exist, so a contributor
            // without them can still run assembleRelease for local profiling.
            signingConfig = if (secret("UPLOAD_KEYSTORE_PATH") != null) {
                signingConfigs.getByName("upload")
            } else {
                null
            }
        }
    }
}
```

The keystore signs the **upload**. With Play App Signing, users never see this key. Keep the release build type signed with the upload key, not the debug key: Play Console rejects bundles signed with a debug certificate.

### Verifying and inspecting signatures with apksigner

```bash
# Which schemes and which certificates does an APK carry?
apksigner verify --verbose --print-certs app-release.apk
# Verified using v1 scheme (JAR signing): false
# Verified using v2 scheme (APK Signature Scheme v2): true
# Verified using v3 scheme (APK Signature Scheme v3): true
# Signer #1 certificate SHA-256 digest: 3a:9c:...

# Check an APK that came from Play (pull it from a device) to see the app signing key.
adb shell pm path com.example.rides
adb pull /data/app/.../base.apk play-base.apk
apksigner verify --print-certs play-base.apk

# Self-managed rotation (only when you do NOT use Play App Signing):
# 1. Create a lineage in which the old key vouches for the new key.
apksigner rotate --out rides.lineage \
  --old-signer --ks old.p12 --ks-key-alias release \
  --new-signer --ks new.p12 --ks-key-alias release2

# 2. Sign with both signers and the lineage. With --rotation-min-sdk-version 33
#    the rotated key goes in a v3.1 block, older devices keep verifying the old key.
apksigner sign \
  --ks old.p12 --ks-key-alias release --next-signer \
  --ks new.p12 --ks-key-alias release2 \
  --lineage rides.lineage \
  --rotation-min-sdk-version 33 \
  app-release-unsigned-aligned.apk
```

Pulling the APK from a device and printing its certificate is the quickest way to answer "which fingerprint do I put in `assetlinks.json`?" when the console is not to hand. The Play Console App signing page shows the same digests.

### Reading the signing certificate at runtime

```kotlin
import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.Signature
import java.security.MessageDigest

/**
 * Returns SHA-256 digests of the certificates that signed this app.
 * With rotation, signingCertificateHistory lists the lineage, oldest first.
 * Useful for diagnostics screens and support logs, not as a security control:
 * a repackaged app can patch this code out (Android Security covers integrity checks).
 */
fun signingDigests(context: Context): List<String> {
    val info = context.packageManager.getPackageInfo(
        context.packageName,
        PackageManager.GET_SIGNING_CERTIFICATES, // API 28+; on API 26 and 27 fall back to the deprecated GET_SIGNATURES
    )
    val signingInfo = requireNotNull(info.signingInfo)
    val signatures: Array<Signature> = if (signingInfo.hasMultipleSigners()) {
        signingInfo.apkContentsSigners           // several independent signers, no rotation
    } else {
        signingInfo.signingCertificateHistory    // one signer, possibly rotated
    }
    val sha256 = MessageDigest.getInstance("SHA-256")
    return signatures.map { signature ->
        sha256.digest(signature.toByteArray()).joinToString(":") { "%02X".format(it) }
    }
}
```

On Android 17 a hybrid-signed app may report more than one digest. Comparing against a single hard-coded digest is exactly the kind of check that breaks after a key upgrade.

### Testing what Play will generate with bundletool

```bash
# Build the bundle as Play receives it.
./gradlew :app:bundleRelease

# Generate the APK set for the connected device only, signed with the upload key
# (bundletool needs some key to produce installable APKs). Unlike apksigner, bundletool
# reads the password only as pass:<value> or file:<path>, not from an environment variable.
bundletool build-apks \
  --bundle=app/build/outputs/bundle/release/app-release.aab \
  --output=build/rides.apks \
  --connected-device \
  --ks=upload.p12 --ks-key-alias=upload --ks-pass=file:upload-pass.txt

bundletool install-apks --apks=build/rides.apks

# Estimate download sizes for a range of devices.
bundletool build-apks --bundle=app-release.aab --output=build/all.apks \
  --ks=upload.p12 --ks-key-alias=upload --ks-pass=file:upload-pass.txt
bundletool get-size total --apks=build/all.apks --dimensions=ABI,SCREEN_DENSITY,LANGUAGE

# One universal APK for QA without Play. For another store, use the signed universal APK
# from Play Console instead, so it carries the app signing key.
bundletool build-apks --bundle=app-release.aab --output=build/universal.apks --mode=universal \
  --ks=upload.p12 --ks-key-alias=upload --ks-pass=file:upload-pass.txt

# Local testing of on-demand modules and asset packs: bundletool installs only the base
# and makes the Play libraries fetch the other splits from device storage.
bundletool build-apks --bundle=app-release.aab --output=build/local.apks --local-testing \
  --ks=upload.p12 --ks-key-alias=upload --ks-pass=file:upload-pass.txt
bundletool install-apks --apks=build/local.apks
```

Testing only `assembleRelease` APKs hides a whole class of bugs: missing language strings, resources a feature module expects in the base, native libraries for the wrong ABI. Run at least one QA pass per release on what Play actually serves, through internal app sharing or the internal testing track.

### Bundle configuration

```kotlin
// app/build.gradle.kts
android {
    bundle {
        language {
            // The app has an in-app language picker that offers languages
            // the user may not have in system settings, so ship all strings in the base.
            enableSplit = false
        }
        density {
            enableSplit = true
        }
        abi {
            enableSplit = true
        }
    }

    packaging {
        jniLibs {
            // Keep native libraries uncompressed and page-aligned in the APK so they are
            // loaded in place (no extraction). This is the AGP default for modern minSdk.
            useLegacyPackaging = false
        }
    }
}
```

`enableSplit = false` for languages costs a little size but removes the need for on-demand language requests. The alternative is to keep splits and call `SplitInstallRequest.newBuilder().addLanguage(locale)` when the user picks a language, then recreate the activity once it is installed.

### A dynamic feature module with on-demand delivery

```kotlin
// app/build.gradle.kts (base module)
android {
    dynamicFeatures += setOf(":feature:scanner")
}

dependencies {
    implementation(libs.play.feature.delivery.ktx) // com.google.android.play:feature-delivery-ktx
}
```

```kotlin
// feature/scanner/build.gradle.kts
plugins {
    id("com.android.dynamic-feature")
}

android {
    namespace = "com.example.rides.scanner"
    compileSdk = 37
    defaultConfig { minSdk = 26 }
}

dependencies {
    implementation(project(":app")) // inverted: the feature depends on the base
}
```

```xml
<!-- feature/scanner/src/main/AndroidManifest.xml -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:dist="http://schemas.android.com/apk/distribution">

    <dist:module
        dist:title="@string/title_scanner">
        <dist:delivery>
            <dist:on-demand />
        </dist:delivery>
        <!-- Merge into standalone APKs for devices that cannot install splits. -->
        <dist:fusing dist:include="true" />
    </dist:module>

    <application>
        <activity
            android:name=".ScannerActivity"
            android:exported="false" />
    </application>
</manifest>
```

```kotlin
// In the base module: install the feature on demand and expose progress as a Flow.
import android.app.Activity
import com.google.android.play.core.splitinstall.SplitInstallManager
import com.google.android.play.core.splitinstall.SplitInstallRequest
import com.google.android.play.core.splitinstall.SplitInstallSessionState
import com.google.android.play.core.splitinstall.SplitInstallStateUpdatedListener
import com.google.android.play.core.splitinstall.model.SplitInstallSessionStatus
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

sealed interface FeatureInstall {
    data object Installed : FeatureInstall
    data class Downloading(val bytes: Long, val total: Long) : FeatureInstall
    data class NeedsConfirmation(val state: SplitInstallSessionState) : FeatureInstall
    data class Failed(val errorCode: Int) : FeatureInstall
}

class FeatureInstaller(private val manager: SplitInstallManager) {

    fun install(moduleName: String): Flow<FeatureInstall> = callbackFlow {
        if (moduleName in manager.installedModules) {
            trySend(FeatureInstall.Installed)
            close()
            return@callbackFlow
        }

        val listener = SplitInstallStateUpdatedListener { state ->
            // Filter by module, not by session id: the id arrives asynchronously, after the first updates may have.
            if (moduleName !in state.moduleNames()) return@SplitInstallStateUpdatedListener
            when (state.status()) {
                SplitInstallSessionStatus.DOWNLOADING ->
                    trySend(FeatureInstall.Downloading(state.bytesDownloaded(), state.totalBytesToDownload()))
                SplitInstallSessionStatus.REQUIRES_USER_CONFIRMATION ->
                    trySend(FeatureInstall.NeedsConfirmation(state))
                SplitInstallSessionStatus.INSTALLED -> {
                    trySend(FeatureInstall.Installed)
                    close()
                }
                SplitInstallSessionStatus.FAILED -> {
                    trySend(FeatureInstall.Failed(state.errorCode()))
                    close()
                }
                SplitInstallSessionStatus.CANCELED -> close()
                else -> Unit // PENDING, DOWNLOADED, INSTALLING
            }
        }
        manager.registerListener(listener)

        val request = SplitInstallRequest.newBuilder().addModule(moduleName).build()
        manager.startInstall(request)
            .addOnFailureListener { e -> close(e) }

        awaitClose { manager.unregisterListener(listener) }
    }

    /** Call from the UI when the state is NeedsConfirmation (large download on metered network). */
    fun confirm(activity: Activity, state: SplitInstallSessionState, requestCode: Int) {
        manager.startConfirmationDialogForResult(state, activity, requestCode)
    }
}
```

```kotlin
// In the feature: make the newly installed split visible to this process.
import android.content.Context
import androidx.appcompat.app.AppCompatActivity
import com.google.android.play.core.splitcompat.SplitCompat

class ScannerActivity : AppCompatActivity() {
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(newBase)
        SplitCompat.installActivity(this)
    }
}

// In the base Application (or extend SplitCompatApplication):
// override fun attachBaseContext(base: Context) { super.attachBaseContext(base); SplitCompat.install(this) }
```

The base navigates to `ScannerActivity` by class name (`Intent().setClassName(packageName, "com.example.rides.scanner.ScannerActivity")`), because it cannot import the class. In a Compose app the usual pattern is an interface in a shared module and an implementation discovered at runtime once the module is installed.

A subtle bug to avoid in the listener: many samples compare `state.sessionId()` with an id set in `addOnSuccessListener`. That callback is asynchronous, so a fast state update can arrive first and be dropped, and the flow never finishes. Filtering by `state.moduleNames()` has no such gap.

### An on-demand asset pack

```kotlin
// levels/build.gradle.kts
plugins {
    id("com.android.asset-pack")
}

assetPack {
    packName.set("levels")
    dynamicDelivery {
        deliveryType.set("on-demand") // or "install-time", "fast-follow"
    }
}
```

```kotlin
// app/build.gradle.kts
android {
    assetPacks += listOf(":levels")
}

dependencies {
    implementation(libs.play.asset.delivery.ktx) // com.google.android.play:asset-delivery-ktx
}
```

```kotlin
import com.google.android.play.core.assetpacks.AssetPackManager
import java.io.File

class LevelRepository(private val packs: AssetPackManager) {

    /** The pack's folder if it is on disk right now, otherwise null. Check every session. */
    fun levelsFolder(): File? =
        packs.getPackLocation("levels")?.assetsPath()?.let(::File)

    /** Starts the download; progress arrives through an AssetPackStateUpdateListener. */
    fun fetchLevels() {
        packs.fetch(listOf("levels"))
    }
}
```

Never cache the path across sessions. Check `getPackLocation` each time, because Play may have moved, updated or removed the pack (an app update invalidates fast-follow and on-demand packs until their patch is applied).

### Version code from CI

```kotlin
// app/build.gradle.kts
// versionName lives in one place; the code is derived so it is always increasing
// and leaves room for hotfixes and rebuilds of the same version.
val appVersionName = "5.12.0"

fun versionCodeFor(name: String, buildNumber: Int): Int {
    val (major, minor, patch) = name.split(".").map(String::toInt)
    require(minor < 100 && patch < 100 && buildNumber < 1000) { "Version component out of range" }
    // 5.12.0, build 7 -> 51_200_007. Stays under 2,100,000,000 until major 210.
    return major * 10_000_000 + minor * 100_000 + patch * 1_000 + buildNumber
}

android {
    defaultConfig {
        versionName = appVersionName
        versionCode = versionCodeFor(
            appVersionName,
            buildNumber = providers.environmentVariable("BUILD_NUMBER").orNull?.toInt() ?: 0,
        )
    }
}
```

With this scheme, a hotfix 5.12.1 always gets a higher code than any build of 5.12.0, and a release branch can rebuild up to 999 times. CI/CD Pipelines covers where `BUILD_NUMBER` comes from.

## Pitfalls and interview traps

> [!TRAP]
> **"Put the SHA-256 from our keystore into `assetlinks.json` and the Firebase console."** With Play App Signing, users' devices run APKs signed by Google's app signing key, so your keystore's fingerprint (the upload key) matches nothing in production. App Links fall back to the browser and Google Sign-In fails with `DEVELOPER_ERROR` only in the Play build. Use the fingerprints from Play Console, App signing (and the internal app sharing certificate if you test through it), alongside the debug key for local builds.

> [!TRAP]
> **"We lost the keystore, so the app is dead."** Only if it was the app signing key and you self-manage it. With Play App Signing the lost key is the upload key: generate a new one, export its PEM certificate and request an upload key reset in Play Console. Releases are blocked until the reset completes, so keep a second copy anyway.

> [!WARNING]
> Committing a keystore and its passwords to the repository, even a private one, turns every past and future person with read access into someone who can sign uploads. Keep the keystore in the CI secret store and a password manager, inject it at build time, and if it was ever committed, treat it as leaked: reset the upload key.

> [!TRAP]
> **"Rollback means re-uploading the previous AAB."** Play rejects a version code it has seen, and devices never install a lower version code. A rollback is a new build of the old code with a higher version code (or halting a release, which Release Management covers).

> [!TRAP]
> **"Use the date as the version code, `yyyyMMddHHmm`."** `202612191430` is far above the 2,100,000,000 maximum. Even `yyyyMMddHH` (`2026121914`) is just under it and leaves no room for two builds in the same hour. Budget digits deliberately.

> [!WARNING]
> Keeping the monolithic `com.google.android.play:core` dependency (often pulled in by an old SDK) crashes or fails the build for apps targeting Android 14 and above. Replace it with `feature-delivery`, `asset-delivery`, `app-update` and `review`, and check transitive dependencies with `./gradlew :app:dependencies`.

> [!TRAP]
> **"The feature module is installed, so its screen works."** Without `SplitCompat.install` in the base `Application` and `SplitCompat.installActivity` in the feature's activities, the running process does not see the new split's code and resources, and you get `Resources$NotFoundException` or `ClassNotFoundException` until the app restarts.

> [!TRAP]
> **"Our in-app language switch works in QA."** QA installed a universal APK or a debug build, which contains every language. From Play, language splits only include the device's system languages, so a user who picks another language in the app sees default strings. Disable language splits or request the language split on demand.

> [!WARNING]
> Raising `compileSdk` on AGP 9 without setting `targetSdk` explicitly also raises the target API, which opts the app into every behaviour change of the new platform (on Android 17, for example, ignored orientation locks on large screens and new local network permission rules) without anyone deciding to.

> [!TRAP]
> **"Sign with v1 only, it works everywhere."** It installs everywhere, but v1 leaves ZIP metadata unprotected (the 2017 "Janus" vulnerability let a DEX file be prepended to a v1-only APK without breaking the signature on Android 5 to 8) and installs more slowly. Ship v2 and v3, and v1 only when `minSdk` is below 24.

## Interview questions

### Q1. What does signing an Android app actually guarantee?

It guarantees continuity of identity, not secrecy or trust in the author. The package manager records the signing certificate when an app is first installed and only accepts updates signed with the same key, or with a key that the original key has authorised through a rotation lineage. The same certificate decides who gets `signature`-level permissions, and external systems (App Links, Google APIs, Firebase) use its fingerprint to recognise the app.

The certificate is normally self-signed, so no authority says who the developer is. Android trusts "the same key as before". That makes the private key the most valuable asset in a mobile team: lose it and you cannot update; leak it and someone else can.

### Q2. Explain the upload key and the app signing key under Play App Signing.

The **upload key** is yours. You sign the bundle with it, and Play uses it only to verify that the upload came from you. The **app signing key** is held by Google in its key management service and signs the APKs Play generates for each device, so it is the key that defines the app's identity on users' phones.

The split makes compromise recoverable. If the upload key leaks or is lost, you request an upload key reset and nothing changes for users. If the app signing key were compromised, you would request a key upgrade, which only fully applies on newer Android versions. Google recommends different keys for the two roles so a leak on your side never touches the identity on devices.

| | Upload key | App signing key |
| --- | --- | --- |
| Held by | Team and CI | Google |
| Lost | Reset in Play Console | Not your problem |
| Fingerprint used by App Links and Google APIs | No | Yes |

### Q3. Why does Google Sign-In work in debug and internal builds but fail with DEVELOPER_ERROR in the Play Store build?

Because the OAuth client is registered with the wrong certificate fingerprint. Google APIs match the SHA-1 or SHA-256 of the certificate that signed the APK on the device. Local builds use the debug key; the build from Play is signed with Google's app signing key, which nobody on the team has ever seen locally. If only the debug and upload fingerprints were registered, the Play build fails.

The fix is to copy the app signing key's fingerprints from Play Console (App integrity, App signing) into the Google Cloud or Firebase project, and the same for `assetlinks.json`. If you test through internal app sharing, its separate certificate needs registering too. On new apps with hybrid signing, register each fingerprint Play Console lists.

> [!SENIOR]
> I add a release checklist item and a small diagnostics screen in internal builds that prints the running app's signing digests. Most "works on my machine" signing bugs are found in minutes once someone can see which certificate the installed app actually carries.

### Q4. Walk me through the APK signature schemes and why there are so many.

Each scheme fixed a weakness of the previous one, and APKs carry several so they install on every supported version.

- **v1** (JAR signing) signs each ZIP entry. It leaves ZIP metadata unprotected and forces the installer to decompress everything to verify, which is slow.
- **v2** (Android 7.0) signs the whole file through an APK Signing Block before the Central Directory. Any byte change breaks it, and verification is fast.
- **v3** (Android 9) adds a proof-of-rotation lineage so the key can change.
- **v3.1** (Android 13) lets rotation apply only from a chosen SDK level, so older devices keep verifying the original key.
- **v4** (Android 11) is a separate `.idsig` file with a Merkle tree for incremental installs over ADB.
- **v3.2** (Android 17) is a hybrid block with a classical and a post-quantum ML-DSA signer.

The device uses the newest scheme it supports, and stripping-protection attributes stop an attacker from deleting the newer block to force a weaker one. If `minSdk` is 24 or higher you do not need v1 at all.

### Q5. What is key rotation and how does it work with Play App Signing?

Rotation replaces the app signing key while keeping the app's identity. Since v3, an APK can carry a lineage in which the old key signs a statement that the new key is its successor, with capabilities that describe what the old identity is still trusted for. The package manager sees an installed app signed with the old key, reads the lineage in the update and accepts it.

With Play App Signing you do not build the lineage yourself: you request an app signing key upgrade in Play Console, roughly once a year at most. Enforcement depends on the platform: Android 17 enforces the upgraded hybrid key through v3.2, Android 13 to 16 enforce the latest classical key through v3.1, and Android 7 to 12 do not enforce it in the platform (Play Protect checks it). The work that remains is outside the app: updating every fingerprint registration, and coordinating any apps that share signature permissions.

### Q6. What is an Android App Bundle, and why did Google make it mandatory for new apps?

An `.aab` is a publishing format: one ZIP with a directory per module, resources in protocol buffer format, the manifest in proto format, and metadata such as the R8 mapping and native symbols. It is not installable. Play runs bundletool on it and generates an APK set: a base APK, configuration APKs per ABI, screen density and language, feature APKs, and standalone APKs for very old devices. Each device downloads only what it needs.

Google made it mandatory for new apps (August 2021) because it moves APK generation to Play: smaller downloads for users, features such as on-demand modules, asset packs and texture targeting, and better deobfuscated crash reports. The cost is that Google must hold the app signing key, which is why bundles require Play App Signing.

> [!SENIOR]
> The trade-off a senior engineer names is control. With bundles, the exact APKs users run are built by Play, not by your CI. So you test what Play generates (internal app sharing or the internal track), you keep bundletool in your toolbox to reproduce splits locally, and you accept that alternative stores need a separate artifact strategy.

### Q7. How do split APKs work on the device?

The base APK and its configuration and feature splits are installed together as one package. The package manager validates that all splits share the package name, version code and signing certificate, then installs them atomically. At runtime they are one app: `ApplicationInfo.sourceDir` points at the base and `splitSourceDirs` lists the others. The class loader and `AssetManager` include all installed splits, so resources from a density or language split resolve as if they were in one APK.

Splits added later (an on-demand feature, a new language) are installed into the existing package. New processes see them immediately; the running process needs `SplitCompat` to add them to its class loader and resources.

### Q8. Compare install-time, conditional and on-demand feature modules. When would you use each?

**Install-time** modules download with the app. They are useful when you want the module boundary for build or ownership reasons but not a delivery change, and, if marked removable in the manifest, they can be uninstalled later with deferred uninstall. **Conditional** modules install at install time only if the device matches: a device feature (`android.hardware.camera.ar`), an SDK range or a user country. They suit AR features, region-only payment methods or hardware-specific code. **On-demand** modules download when the app requests them through `SplitInstallManager`, with progress, user confirmation for large downloads and failure states.

I use on-demand for heavy features used by a minority of users, such as a document scanner or a video editor. For everything else I prefer normal library modules, because dynamic features add inverted dependencies, reflection-based entry points, `SplitCompat`, and an extra UI state for "not installed yet".

### Q9. How do you navigate from the base module into a dynamic feature module?

The base module cannot import the feature's classes, because the feature depends on the base, not the other way round. Options:

- Start an activity by class name with `Intent.setClassName(packageName, "com.example.feature.FeatureActivity")`.
- Declare an interface in the base or a shared module and load the implementation at runtime with `ServiceLoader` (R8 can optimise `ServiceLoader` calls when the service files are present) or reflection.
- With Hilt, use an `@EntryPoint` in the feature and build the component manually, since Hilt's generated graph lives in the base.

In every case the call site must handle "not installed yet": check `SplitInstallManager.installedModules`, request the install, then navigate.

### Q10. What does Play Asset Delivery give you over shipping assets in the APK or downloading them yourself?

Compared with the APK, it removes large assets from the install size and lets you choose when they arrive: install-time (inside the APK set, read through `AssetManager`), fast-follow (downloaded right after install without the app running) or on-demand. Compared with your own CDN, Play hosts and serves them for free, applies delta patches on update, handles resumable downloads, and can target texture formats and device tiers so a low-end phone never downloads high-end textures.

The costs: fast-follow and on-demand packs are files in internal storage that can disappear, so the app must check for them each session; updates invalidate them until patching finishes; and the pipeline only works through Play, so other distribution channels need another mechanism.

### Q11. How do you choose a version code scheme for a large app?

The rules are fixed: an integer up to 2,100,000,000, unique for every upload, and higher than the installed code for an update to reach a device. Within those I want three properties: monotonic across all branches, room for hotfixes of an older version after a newer one exists in testing, and generated by CI rather than edited by hand.

A common choice is to derive it from the semantic version plus a build number, for example `major * 10,000,000 + minor * 100,000 + patch * 1,000 + build`. Then 5.12.1 is always above any 5.12.0 build, and release branches never collide with main. The alternatives are the CI run number (simple, but tied to one CI system) or "latest version code on Play plus one" through the Play Developer API (always valid, but the build needs network and credentials).

| Scheme | Hotfix-safe | Survives CI migration |
| --- | --- | --- |
| Semantic plus build | Yes | Yes |
| CI run number | Only if hotfixes build later | No |
| Play latest plus one | Yes | Yes, needs API access |

### Q12. What is internal app sharing and how does it differ from the internal testing track?

Internal app sharing gives a link to a specific bundle or APK within minutes, with no review, and without using a version code. It is meant for "try this branch" during development and for testing Play-generated splits, feature modules, asset packs and in-app update flows. Builds are re-signed with an internal app sharing certificate, so they cannot update over a Play-installed app.

The internal testing track is a real release track: up to 100 testers, a real version code, signed with the app signing key, promotable to closed, open and production. It is where release candidates go. I use internal app sharing for feature branches and QA of specific fixes, and the internal track for every build that might ship.

### Q13. A developer says "our APK size is 120 MB but users download 45 MB". Explain.

The 120 MB is probably a universal APK or `assembleRelease` output containing every ABI, every density and every language. Play serves split APKs, so an arm64, xxhdpi, English-only device downloads only its native libraries, its drawables and its strings, compressed for transfer, and Play may apply further compression and delta updates. Native libraries for four ABIs are often the largest single factor.

To give real numbers, run `bundletool get-size total` on the APK set with dimensions, or check Play Console's App size page, which shows download and install sizes per device configuration. Optimising the wrong number (the universal APK) is a common waste of effort.

### Q14. What are the Google Play target API requirements in late 2026 and how do you plan for them?

Since 31 August 2026, new apps and updates for phones and tablets must target Android 16 (API 36); Wear OS and Automotive OS need API 35; TV and XR need API 34. Existing apps that do not update must target at least API 35 or they stop being shown to new users on devices with a newer Android version. Extensions to 1 November 2026 were available on request. Separately, apps with native code that target Android 15 or higher must support 16 KB page sizes.

Planning: Android releases a new version every year and Play raises the requirement about a year later, so I treat the target bump as a scheduled project. Each year: raise `compileSdk` early, read the behaviour changes for the new target, fix them behind the new target on a branch, run the full regression, and ship the target bump in a normal release well before August. The bump changes runtime behaviour (foreground service rules, broadcast restrictions, edge-to-edge, on Android 17 large-screen orientation and local network access), so it is never "change a number".

> [!SENIOR]
> I put the requirement calendar on the team roadmap, with an owner. The incidents I have seen come from SDKs that lag behind the new target, so the plan includes an inventory of third-party SDKs and their target support.

### Q15. How does Android developer verification affect delivery?

Since 30 September 2026, users in Brazil, Indonesia, Singapore and Thailand can install from participating stores (Google Play, Galaxy Store and several manufacturers' stores) only apps registered to a verified developer. Sideloaded apps and other stores are not covered in this first phase; Google plans to extend it globally to all apps on certified devices in 2027. For apps on Play, the Play Console verification counts and Play registers eligible apps automatically, so most Play-only teams have little to do beyond checking the registration status page. For apps distributed outside Play (enterprise sideloads, other stores, direct APK downloads), the developer should verify in the Android Developer Console (or Play Console, if they also publish on Play) and register the package name and signing key before 2027. After that, unregistered apps can still be installed with ADB or an advanced user flow, and there are free limited distribution accounts for students and hobbyists.

The architectural consequence: the signing key is now tied to a verified identity, which is another reason to manage keys centrally and know exactly which keys sign which artifacts.

### Q16. Your app also ships on another store. How do you handle signing?

Two options. Either choose the app signing key yourself and give Google a copy when setting up Play App Signing, so the same key signs APKs everywhere and users can move between stores with updates working; or let Google generate the key and download the **signed universal APK** from Play Console or the Play Developer API for the other channel, so it carries the same certificate.

What does not work is signing the other store's APK with your upload key: it has a different certificate, so a user who installed from one store cannot update from the other. Also check the other store's own requirements: some re-sign builds, which breaks cross-store updates regardless.

### Q17. You inherit an app whose release keystore was committed to git three years ago. What do you do?

Treat the key as compromised and find out which role it plays. If the app uses Play App Signing and the committed key is the upload key, the fix is contained: create a new upload key, request an upload key reset, move the new key into the CI secret store and a vault, rewrite history if the repository might ever be shared, and revoke access for anyone who no longer needs it.

If the app self-signs and the committed key is the app signing key, the exposure is real: anyone with it can sign an update. Enrol in Play App Signing by uploading the existing key with PEPK, then request a key upgrade so new installs and Android 13 and later devices move to a fresh key, and update every fingerprint registration. Document the incident and add secret scanning to the repository so it does not recur.

> [!SENIOR]
> The senior part is the follow-through: an inventory of every key (upload, app signing, Play API service account, Firebase, Maps), who holds each, where it is stored and how it is rotated. A one-page key register is cheap and turns the next incident into a checklist.

### Q18. What happens to user data and installs if you change the package name?

Changing `applicationId` creates a different app. Play treats it as a new listing with no installs, ratings or reviews, and devices install it next to the old one with separate data. There is no supported way to migrate a Play listing to a new package name. If you must change it (an acquisition, a rebrand), you ship a final version of the old app that exports data or points users to the new one, and keep the old listing alive during the transition. The `namespace` in Gradle (the R class and code package) can change freely; only `applicationId` is identity.

## Problem solving

### Problem 1: App Links work in staging but not for Play users

After moving to Play App Signing, your marketing links open the browser instead of the app for users who installed from Play. Engineers say "it works on our devices". Diagnose and fix.

#### Solution

The verification agent fetches `https://<host>/.well-known/assetlinks.json` and compares the listed fingerprints with the certificate of the installed APK. Engineers' devices run debug or upload-key builds, whose fingerprints are in the file. Play users run APKs signed with Google's app signing key, which is not.

Steps:

1. Confirm on a Play-installed device: `adb shell pm get-app-links com.example.rides` shows the domains as not verified (the exact state wording differs by Android version, but it will not say `verified`).
2. Get the app signing key's SHA-256 from Play Console, App signing (or pull the APK and run `apksigner verify --print-certs`).
3. Add it to `assetlinks.json`, keeping the upload entry if internal builds need it:

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.example.rides",
      "sha256_cert_fingerprints": [
        "AA:BB:...:01",
        "CC:DD:...:02"
      ]
    }
  }
]
```

4. Serve it over HTTPS with `Content-Type: application/json`, without redirects, on every host in the intent filters.
5. Force re-verification on a test device: `adb shell pm verify-app-links --re-verify com.example.rides`.
6. Add a release checklist item and a CI check that fetches the file and asserts the Play fingerprints are present, so a website deployment cannot silently remove them.

Trade-off: listing several fingerprints is fine and expected (upload for internal channels, app signing keys including hybrid ones after an upgrade), and fingerprints are not secret. Each entry is a grant, though: put a widely shared debug key's fingerprint in a staging host's file, not in the production one.

### Problem 2: Ship a 900 MB content library without a 900 MB install

A language-learning app has 900 MB of audio courses. Product wants a fast first install and the first lesson available offline immediately. Design the delivery.

#### Solution

Split the content by when it is needed, and use Play Asset Delivery modes to match:

| Content | Size | Mode | Reason |
| --- | --- | --- | --- |
| App code, UI, first lesson audio | About 40 MB | Base plus `install-time` pack | Available at first launch, offline |
| Beginner course (most users start here) | About 150 MB | `fast-follow` | Downloads right after install, usually ready before the user finishes onboarding |
| Each further course | 40 to 120 MB each | One `on-demand` pack per course | Only learners who unlock the course pay the download |

The install stays well under the 200 MB mobile data warning, the base module is far below the 500 MB limit, and each pack is below 1.5 GB. All packs together are far below the 30 GB limit for fast-follow and on-demand packs.

App logic:

- A `CourseRepository` checks `getPackLocation(pack)` every time a course opens. If missing, it shows a download state and calls `fetch`. For fast-follow packs that are still downloading, it shows progress rather than an error.
- A large download on mobile data can wait for Wi-Fi or for the user's consent, so the UI handles the waiting states reported by `AssetPackStateUpdateListener` and offers the library's confirmation dialog.
- On app update, fast-follow and on-demand packs are invalidated until patched, so the course screen handles "updating" as a normal state.
- If the app is also distributed outside Play, the same repository interface gets a CDN-backed implementation, chosen at build time per distribution flavor.

Testing: `bundletool build-apks --local-testing` for fast iteration, then internal app sharing to test real Play behaviour, including an update that changes a pack.

### Problem 3: Design key management for a team of 30 engineers and 3 apps

You lead mobile at a company with three Android apps, 30 engineers and two CI systems in transition. There is no clear record of who has which keystore. Propose a key management policy.

#### Solution

1. **Inventory.** For each app: package name, whether Play App Signing is on, upload key fingerprint, app signing key fingerprints from Play Console, and every external registration (App Links domains, Firebase projects, OAuth clients, Maps keys, Play Integrity configuration). Store this in a key register document.
2. **Enrol everything in Play App Signing.** Any app still self-signing uploads its key with PEPK, then gets a fresh upload key, so no human-held key can sign what users install.
3. **One upload key per app, held by CI.** The keystore and passwords live in the CI secret store, in a protected environment that only release jobs on protected branches can read. A second copy lives in a password manager vault restricted to two named owners. Developers do not have release keystores on laptops.
4. **Separate credentials per purpose.** The Play Developer API service account used for uploads has only the permissions it needs for that app (release to testing tracks; production promotion restricted). Prefer short-lived credentials (workload identity federation) over long-lived JSON keys where the CI supports it.
5. **Rotation and offboarding.** When an owner leaves, rotate the service account key and review vault access. Upload keys are reset if there is any doubt about exposure. App signing key upgrades are reserved for real compromise or algorithm changes, and planned with all fingerprint registrations updated first.
6. **Guard rails.** Secret scanning on all repositories (keystores, `*.jks`, `*.p12`, service account JSON), a CI check that refuses to build a release signed with a debug certificate, and a release checklist item to compare the installed app's signing digest with the register.

The point to make in the interview: signing incidents are rarely cryptographic. They are about people, copies and missing records, so the policy is mostly ownership and inventory.

## Recap

- App identity on Android is package name plus signing certificate; updates must be signed by the same key or a key in its rotation lineage.
- Play App Signing separates the **upload key** (yours, resettable) from the **app signing key** (Google's, defines identity on devices). New apps get hybrid quantum-ready keys verified on Android 17 through v3.2.
- Register the app signing key's fingerprints, not the upload key's, for App Links, Google Sign-In, Firebase and other providers.
- Schemes: v1 per entry, v2 whole file (API 24), v3 rotation (API 28), v3.1 targeted rotation (API 33), v4 incremental install (API 30), v3.2 hybrid ML-DSA (API 37). Skip v1 when `minSdk` is 24 or higher.
- An `.aab` is a publishing format; Play generates base, configuration (ABI, density, language) and feature splits, signed with the app signing key.
- Play Feature Delivery: install-time, conditional, on-demand; inverted dependencies; `SplitCompat` in the running process. Play Asset Delivery: install-time, fast-follow, on-demand; check pack locations every session.
- Version codes are integers up to 2,100,000,000, unique per upload and increasing; rollback means a new, higher code.
- Test what Play generates with bundletool and internal app sharing, not only with `assembleRelease`.
- December 2026 rules: target API 36 for new apps and updates, API 35 for existing apps to reach new users, 16 KB page support for native code, developer verification enforced for participating stores in four countries since 30 September 2026.
