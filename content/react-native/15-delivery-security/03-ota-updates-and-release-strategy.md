---
title: OTA Updates & Release Strategy
summary: What an over-the-air update can and cannot change, how expo-updates launches, checks and falls back, runtime versions and the fingerprint (balanced by default in Expo SDK 58), channels, branches, rollouts and rollbacks, bundle diffing and code signing, the App Center and CodePush retirement and its alternatives, App Store and Play policies, and a release strategy that combines store releases with OTA.
level: senior
tags: [react-native, ota, eas-update, expo-updates, runtime-version, fingerprint, codepush, release, rollout, rollback, app-store-policy]
checked: 2026-12-23
---

## Overview

An update that corrects one word on the price screen goes out at 14:00. At 14:20 the first crash reports arrive, and they are about something else:

```text
Error: Cannot find native module 'ExpoClipboard'
app 3.2.0 (store build), runtime version 1.0.0
```

An update carries all the JavaScript of the branch, and somebody had merged a "Copy code" button there last week. The build in the store is older than that merge, so it has no native clipboard code. The update reached it anyway, because `runtimeVersion` was typed in by hand a year ago and still says `"1.0.0"` for both.

A React Native app is a native shell plus a JavaScript bundle and its assets. The shell can only change through the App Store and Google Play. The bundle can be **replaced over the air**: the app downloads a new one and runs it on the next launch, with no store review and no user action. Native and plain Flutter apps cannot do this, so senior interviews nearly always ask about it.

Used well, OTA turns a three-day hotfix into a fix most active users run within hours. A senior answer covers the mechanism, the compatibility contract (runtime versions and the fingerprint), the controls (channels, rollouts, rollbacks, signing), the store rules, and a release strategy that still ships binaries regularly.

> [!NOTE]
> **Coming from Flutter or iOS:** native iOS has no equivalent; the closest tools are feature flags and server-driven UI. Flutter has Shorebird: `shorebird release` builds a store binary and `shorebird patch` ships changed Dart code to it, with patches tied to a release version as an EAS update is tied to a runtime version. Shorebird needs a modified Flutter engine for this (on iOS, patched code runs in an interpreter to respect Apple's rules), while React Native was always designed to load a bundle.

> [!NOTE]
> **New names:** by November 2026 Expo had renamed its services. EAS is now Expo Services, and EAS Build, Submit, Update and Workflows are Expo Build, Expo Submit, Expo Update and Expo Workflows. The `eas` commands, `eas-cli`, `eas.json` and the `EAS_` variables keep their names. This guide mostly uses the older names, because most teams and interviewers still say them.

## How it works under the hood

### What can and cannot change over the air

| Can change with an OTA update | Needs a new store binary |
| --- | --- |
| JavaScript and TypeScript code: screens, logic, navigation, state | Any native code: Swift, Objective-C, Kotlin, Java, C++ |
| Images, fonts and other assets bundled through Metro | Adding, removing or upgrading a library with native code |
| Copy, translations, styles, layouts made of existing components | Info.plist, AndroidManifest, entitlements, permissions and their usage strings |
| Values inlined at bundle time, such as `EXPO_PUBLIC_*` | Bundle identifier, app icon, splash screen, URL schemes, associated domains |
| Calls to native modules that already exist in the binary | React Native, Expo SDK or Hermes upgrades |

The boundary is the **native interface**: the set of native modules, components, their methods and props, and the engine that runs the bytecode. JavaScript that only uses what the installed binary already contains can be swapped. JavaScript that calls a native method the binary does not have crashes or misbehaves.

> [!NOTE]
> The JavaScript in a release update is **Hermes bytecode**, compiled for a specific Hermes version. A binary can only run the bytecode version its own Hermes understands, and that changes between React Native versions, which is one more reason a React Native upgrade always needs a new binary.

### What an update is

With EAS Update (the hosted service for the open Expo Updates protocol, implemented on the client by the `expo-updates` library), publishing with `eas update` does the following:

1. Runs Metro to export the bundle for each platform, compiled to Hermes bytecode, plus all assets.
2. Uploads assets by content hash, so unchanged assets are not uploaded or downloaded again.
3. Creates an **update** per platform: a manifest that lists the launch asset (the bundle), the other assets, the target **runtime version**, the target platform, and metadata such as the Git commit and message. The Android and iOS updates published together form an **update group**.
4. Places the update group on a **branch**. The newest update on a branch is its active update.

A build is configured with a **channel** (from its build profile) and a **runtime version** (from the app config). A channel points to a branch. When the app asks for updates, the server returns the newest update on the branch its channel points to, **whose platform and runtime version match the build exactly**.

```mermaid
flowchart LR
  A["Build: channel production, runtime abc123"] --> B["Channel production"]
  B --> C["Branch production"]
  C --> D["Update group 42"]
  D --> E["iOS update for runtime abc123"]
  D --> F["Android update for runtime abc123"]
  C --> G["Update group 41"]
```

### How the client launches

Every build contains an **embedded update**: the bundle and assets produced during the native build. On each cold start `expo-updates`:

1. Chooses what to launch: the newest update on the device that is compatible with this build and has not failed. The embedded update takes part with its build time, so after a store update its newer bundle wins over an older download.
2. Depending on `checkAutomatically` (`ON_LOAD` by default, or `ON_ERROR_RECOVERY`, `WIFI_ONLY`, `NEVER`), asks the server for a newer update.
3. Downloads the manifest, then only the assets it does not already have.
4. If the download finishes within `fallbackToCacheTimeout` (default `0`), it launches the new update immediately; otherwise it keeps loading in the background and the update runs on the **next cold start**, or sooner if the app calls `Updates.reloadAsync()`.

The default (`ON_LOAD` with timeout `0`) means startup is never blocked by the network, and a user typically runs a new update on the launch after it was published. Apps that need faster adoption check again when they return to the foreground and offer a "Restart to update" prompt. Expo SDK 58 added `updates.maxUpdatesToKeep` to control how many updates stay on the device (the default is small), useful for apps that switch channels often.

```mermaid
sequenceDiagram
  participant App
  participant Lib as expo-updates
  participant Disk
  participant Server as Update server
  App->>Lib: cold start
  Lib->>Disk: newest compatible update, embedded included
  Disk-->>Lib: update 41
  Lib->>App: launch update 41
  Lib->>Server: check for runtime abc123 on channel production
  Server-->>Lib: manifest for update 42
  Lib->>Server: download missing assets
  Server-->>Lib: bundle or patch and assets
  Lib->>Disk: store update 42 as ready
  Note over App,Lib: next cold start or reloadAsync launches update 42
```

**Error recovery.** If a newly downloaded update crashes before its first render, `expo-updates` treats it as failed, looks for a fix on the server for up to five seconds, and starts that fix, or else an earlier working update or the embedded one, in the same launch. It does not launch the failed update again. This fallback does not set `Updates.isEmergencyLaunch`. That flag is `true` only when `expo-updates` itself could not start normally (for example its database failed) and had to run the embedded bundle; `emergencyLaunchReason` explains why, so report both. To see that an update was skipped, compare the running `updateId` with the published one, or read `Updates.readLogEntriesAsync()`. Error recovery ends with the first render: from then on the update counts as launched, and a crash even a second later, for example in an effect, comes back on every launch until the device has downloaded a fix. Such an update, like one that crashes on the checkout screen, needs a rollback.

### Runtime versions: the compatibility contract

The runtime version is a string stored in the build and in each update. Updates are only delivered to builds with exactly the same runtime version. It can be set four ways:

| Setting | Runtime version becomes | Risk |
| --- | --- | --- |
| A custom string, for example `"5.12"` | Whatever you write | You must remember to change it on every native change; forgetting crashes old builds |
| `{ "policy": "appVersion" }` | The app's `version` | Native change without a version bump is unsafe; a version bump without a native change cuts old builds off updates unnecessarily |
| `{ "policy": "nativeVersion" }` | Version plus build number | Every new build gets its own runtime, so updates must be published per build |
| `{ "policy": "fingerprint" }` | A hash of the native layer | Safe by construction, within the limits of what the fingerprint hashes |

The `fingerprint` policy works for projects with and without committed native folders, and it is what I recommend in interviews: the runtime version changes exactly when the native layer changes, and the same hash drives CI's build-or-update decision (covered in the CI/CD with EAS, fastlane and GitHub Actions topic).

### The fingerprint and its presets

`@expo/fingerprint` hashes app dependencies (including autolinked native modules), native project files or the configuration that generates them, config plugins and the app config, minus what you exclude. Since **Expo SDK 58** the default preset is **`balanced`**:

- Version fields in the app config are skipped, so bumping `version` alone no longer changes the fingerprint.
- Native modules are hashed by **package name and version**, not by the files inside `node_modules`, so a different install layout does not change the hash.
- Other presets exist: `strict` (highest fidelity, even a version bump changes the fingerprint) and `relaxed` (for building several variants from one native project: it also ignores the app name, icons, URL schemes, the Android package and the iOS bundle identifier).

Tuning happens in `.fingerprintignore` (gitignore-style patterns) and `fingerprint.config.js` (`sourceSkips` such as `ExpoConfigVersions` or `ExpoConfigAssets`, `extraSources` to add files, and a file hook to transform sources). `eas fingerprint:generate` and `eas fingerprint:compare` show the hash and, more usefully, which sources differ between two builds or commits.

> [!WARNING]
> Every preset is a trade-off between false positives (a needless new runtime that cuts existing users off updates) and false negatives (a native change the hash misses, so an update reaches a binary it is incompatible with). With `balanced`, an edit to native code inside `node_modules` does not change the hash, because modules are hashed by name and version. The project's `patches/` folder (`patch-package`) is hashed automatically, but patches kept elsewhere, such as Yarn's `.yarn/patches` or a monorepo root, are not. Add those to the fingerprint explicitly and check with `eas fingerprint:compare` before trusting the automation.

### Channels and branches

Channels are attached to builds at build time and cannot change; branches are where updates live and can be created freely. The indirection lets you change which updates a build receives without rebuilding:

- **Branch per environment** (default): channel `production` points to branch `production`, channel `staging` to `staging`. Simple; promotion means republishing an update from one branch to another.
- **Branch per release**: channel `production` points to `version-5.12`; when 5.13 is ready, `eas channel:edit production --branch version-5.13`. Promotion is a pointer move, and pointing back is an instant rollback of the whole release.
- **Branch per pull request** for previews: development and preview builds can load any branch.

Branches do not need to encode the runtime version: one branch can hold updates for several runtime versions, and each build gets the newest one that matches its own.

### Rollouts

EAS Update supports two kinds of gradual release:

- **Per-update rollout**: `eas update --rollout-percentage=10` publishes an update that only a percentage of devices receive; the rest keep the previous ("control") update. `eas update:edit` raises the percentage, `eas update:revert-update-rollout` reverts it. Only one per-update rollout can be active per branch, platform and runtime version.
- **Branch-based rollout**: `eas channel:rollout` sends a percentage of a channel's devices to a new branch while the rest stay on the current one, then ends by either republishing the new branch's latest update to the old branch or reverting to the old branch. Only one branch rollout per channel at a time, and you cannot publish with `--channel` to that channel while it runs.

The percentage applies to devices that check for updates, so early numbers move fast for daily-active users and slowly for occasional ones; watch crash-free sessions **per update ID** rather than overall.

### Rollbacks

`eas update:rollback` offers two choices: republish an earlier update (clients see it as the newest update and switch to it) or roll back to the **embedded** update (the server sends a rollback directive and clients run the bundle that shipped in their binary). Publishing a new update afterwards reaches all clients again, so a rollback does not freeze the channel.

A rollback is fast but not instant for every user: each device only switches when it next checks for updates, and the default check happens on launch, so a user with the bad update open keeps running it until a restart. For dangerous bugs, combine the rollback with a **kill switch** in remote config that the running bad code already reads.

### Smaller and safer updates: bundle diffing and code signing

- **Bundle diffing** (SDK 55 and later): instead of the full bundle, devices download a bsdiff patch between the bundle they have and the new one. Patches between published updates are on by default since SDK 56 (`updates.enableBsdiffPatchSupport`). Since SDK 58, EAS Build uploads each build's embedded bundle automatically, so even the first update after installing from the store can be a patch. The server falls back to the full bundle when a patch is not ready or not meaningfully smaller.
- **End-to-end code signing** (EAS Production and Enterprise plans): you generate a key pair with `npx expo-updates codesigning:generate`, embed the certificate in the build (`updates.codeSigningCertificate` and `codeSigningMetadata`), and publish with `eas update --private-key-path`. The CLI signs locally, and the app refuses updates whose signature does not verify, so a compromised hosting account or CDN cannot push code to users. Changing or removing the certificate requires a new runtime version, because the certificate lives in the binary.

### App Center and CodePush retirement

For years the standard React Native OTA tool was Microsoft's **CodePush**, hosted in **Visual Studio App Center**. Microsoft retired App Center, including hosted CodePush, on **31 March 2025**: after that date you cannot sign in or call its APIs. (Only App Center Analytics and Diagnostics were extended, most recently to the end of March 2027, to give teams time to migrate to Azure Monitor.) Microsoft published a standalone **code-push-server** for teams that want to self-host, but the original `react-native-code-push` client never gained New Architecture support, which matters because React Native has been New Architecture only since 0.82.

Teams that relied on CodePush moved to one of these:

| Option | Model | Notes |
| --- | --- | --- |
| EAS Update | Managed service from Expo, Expo Updates protocol | Works in Expo and bare projects (`expo-updates` installs in bare apps); fingerprint runtime versions, channels, rollouts, rollbacks, bundle diffing, code signing, integrated with EAS Build and Workflows |
| Self-hosted Expo Updates server | You run a server that speaks the open protocol | Expo publishes the protocol and an example server; community projects exist. Keep pace with protocol and SDK changes yourself |
| Hot Updater | Open source, self-hosted | Plugins for storage and database providers such as Supabase, Cloudflare, AWS and Firebase; fingerprint-based runtimes, channels, rollouts, bundle signing; Hermes patches after the first update |
| Revopush, Stallion, Bitrise CodePush, Codemagic Patch | Managed services, some CodePush-compatible | Easiest migration path from CodePush APIs; compare rollout controls, diffing, signing, data residency and pricing |
| Self-hosted code-push-server | Microsoft's standalone server | Possible, but you own the server, and you need a maintained client that supports the New Architecture |

A senior answer does not just name a tool. It compares them on the same axes: compatibility safety (how runtime versions are computed), rollout and rollback controls, integrity (signing), download size (diffing), operational ownership (managed or self-hosted, data residency), and lock-in (open protocol or proprietary SDK).

### What the stores allow

OTA is allowed, within limits, and interviewers like candidates who know the actual rules.

- **Apple App Review Guideline 2.5.2**: apps may not "download, install, or execute code which introduces or changes features or functionality of the app".
- **Apple Developer Program License Agreement, section 3.3.1(B) (Executable Code)**: interpreted code may be downloaded only if it does not change the primary purpose of the app by providing features inconsistent with its intended and advertised purpose as submitted, does not create a store or storefront for other code or apps, and does not bypass signing, sandbox or other security features of the OS. React Native bundles are interpreted code, which is why OTA bug fixes and incremental changes are accepted.
- **Apple App Review Guideline 4.7**: apps may offer HTML5 and JavaScript mini apps and mini games, chatbots, plug-ins and similar software not embedded in the binary, but you are responsible for that software, and 4.7.2 forbids extending or exposing native platform APIs to it without Apple's permission. This matters for super apps that load third-party JavaScript.
- **Google Play Device and Network Abuse policy**: an app may not modify, replace or update itself using any method other than Google Play's update mechanism, or download executable code from other sources, but the restriction does not apply to code that runs in a virtual machine or an interpreter. JavaScript bundles fall under that exception.

The practical reading: fix bugs, tune UI, change copy, adjust flows and ship features that are consistent with what was reviewed. Do not use OTA to turn on a different product, to bypass review for something Apple rejected, to add a digital goods purchase path that avoids store payments, or to load code from third parties that touches native APIs. And remember that OTA cannot change permissions or privacy declarations, which keeps the most sensitive changes inside review.

### Release strategy: two speeds

A healthy React Native team runs two release streams:

1. **Binary releases on a train**, for example every one or two weeks: release branch, regression, store submission, Apple phased release (seven days over 1%, 2%, 5%, 10%, 20%, 50%, 100% of automatic updaters, pausable) and a Play staged rollout (a percentage you raise or halt). Native changes, SDK upgrades and permission changes only ride this train.
2. **OTA updates** between trains: bug fixes, copy, experiments and small features that are compatible with the current runtime, each with a percentage rollout and metrics watch.

Supporting pieces:

- **A minimum supported binary**: remote config holds the oldest app version the backend supports; below it the app shows a blocking upgrade screen (on Android, Play's in-app updates API can run an immediate update flow through a small native module or library). This bounds how many runtimes you must keep compatible.
- **Feature flags** separate deploy from release. An OTA update ships code; a flag turns it on for 5% of users. Flags are faster and more targeted than rollouts and also work for native features already in the binary.
- **Observability per update**: crash reports and analytics carry the runtime version, channel and update ID, and source maps are uploaded for every update.
- **API compatibility**: the backend must support every runtime in the field, not just the newest update, because some users stay on old binaries and old updates for weeks.

```mermaid
flowchart TD
  A["Bug found in production"] --> B{"Is the fix JavaScript or assets only?"}
  B -->|"yes"| C{"Same fingerprint as the affected builds?"}
  C -->|"yes"| D["OTA update with rollout, watch metrics"]
  C -->|"no"| E["Hotfix binary, expedited review"]
  B -->|"no"| E
  D --> F{"Can a flag or kill switch stop the harm now?"}
  E --> F
  F -->|"yes"| G["Flip it immediately, then ship the fix"]
  F -->|"no"| H["Roll back the last update if it caused the bug"]
```

## Code examples

### App config for OTA

```typescript
// app.config.ts (OTA-related parts)
import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Rides',
  slug: 'rides',
  version: '5.12.0',
  // Runtime version follows the native layer, not the marketing version.
  runtimeVersion: { policy: 'fingerprint' },
  updates: {
    url: 'https://u.expo.dev/00000000-0000-0000-0000-000000000000',
    checkAutomatically: 'ON_LOAD', // check on every cold start
    fallbackToCacheTimeout: 0, // never block startup on the network
    // End-to-end signing: the certificate is public and committed; the private key is not.
    codeSigningCertificate: './certs/certificate.pem',
    codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
  },
});
```

```javascript
// fingerprint.config.js: make sure native patches count, keep the rest default ('balanced').
module.exports = {
  // ./patches (patch-package) is hashed by default. Patches kept anywhere else must be added.
  extraSources: [
    { type: 'dir', filePath: '.yarn/patches', reasons: ['Yarn patches to native code'] },
  ],
};
```

### A foreground check with a restart prompt

The default check runs only on cold start. This hook also checks when the app returns to the foreground, at most every 30 minutes, downloads in the background, and lets the UI offer a restart at a safe moment.

```tsx
// src/updates/useForegroundUpdates.ts
import * as Updates from 'expo-updates';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

const MIN_INTERVAL_MS = 30 * 60 * 1000;

export function useForegroundUpdates() {
  // useUpdates() reflects the library's state: availability, download progress, errors.
  const { isUpdatePending, isDownloading, checkError, downloadError } = Updates.useUpdates();
  const lastCheck = useRef(0);

  useEffect(() => {
    // Development builds and Expo Go do not support checks; disabled builds report isEnabled false.
    if (__DEV__ || !Updates.isEnabled) return;

    const check = async () => {
      if (Date.now() - lastCheck.current < MIN_INTERVAL_MS) return;
      lastCheck.current = Date.now();
      try {
        const result = await Updates.checkForUpdateAsync();
        if (result.isAvailable) {
          await Updates.fetchUpdateAsync(); // downloads; isUpdatePending becomes true
        }
      } catch {
        // Network errors are expected on mobile; checkError and downloadError carry details.
      }
    };

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => sub.remove();
  }, []);

  return {
    isUpdatePending, // a new update is downloaded and will run on restart
    isDownloading,
    error: checkError ?? downloadError,
    restartNow: () => Updates.reloadAsync(), // call only when the user is not mid-task
  };
}
```

```tsx
// src/updates/UpdateBanner.tsx
import { Pressable, Text, View } from 'react-native';
import { useForegroundUpdates } from './useForegroundUpdates';

export function UpdateBanner({ blocked }: { blocked: boolean }) {
  const { isUpdatePending, restartNow } = useForegroundUpdates();
  // Never restart during checkout or an active ride: the parent passes blocked=true there.
  if (!isUpdatePending || blocked) return null;
  return (
    <View accessibilityRole="alert" style={{ padding: 12, flexDirection: 'row', gap: 12 }}>
      <Text style={{ flex: 1 }}>A new version is ready.</Text>
      <Pressable accessibilityRole="button" onPress={() => void restartNow()}>
        <Text>Restart</Text>
      </Pressable>
    </View>
  );
}
```

### A critical-update gate driven by remote config

Some fixes cannot wait for the user's next restart, for example a bug that charges twice. Remote config can name update IDs that must not keep running; the app downloads the fix and restarts at the next safe point.

```typescript
// src/updates/criticalUpdateGate.ts
import * as Updates from 'expo-updates';

type UpdatePolicy = {
  blockedUpdateIds: string[]; // updates known to be harmful
  minimumBinaryVersion: string; // handled by the force-upgrade screen, not here
};

export async function enforceUpdatePolicy(policy: UpdatePolicy, isSafeToRestart: () => boolean) {
  if (!Updates.isEnabled || Updates.isEmbeddedLaunch) return;
  const current = Updates.updateId;
  if (!current || !policy.blockedUpdateIds.includes(current)) return;

  // The server already serves a fixed update (or a rollback directive) on this channel.
  try {
    const result = await Updates.checkForUpdateAsync();
    // No fix published yet: a reload would start the same bad update again, in a loop.
    if (!result.isAvailable && !result.isRollBackToEmbedded) return;
    await Updates.fetchUpdateAsync();
  } catch {
    return; // offline or server error: try again on the next foreground
  }
  if (isSafeToRestart()) {
    await Updates.reloadAsync();
  }
  // Otherwise the next cold start runs the fix; the kill switch covers the gap.
}
```

### Guarding native calls in JavaScript that may run on older binaries

```typescript
// src/native/haptics.ts
import { TurboModuleRegistry, type TurboModule } from 'react-native';

interface Spec extends TurboModule {
  impact(style: string): void;
}

// get() returns null when the binary does not contain the module, instead of throwing.
const NativeHaptics = TurboModuleRegistry.get<Spec>('RidesHaptics');

export function impact(style: 'light' | 'medium' | 'heavy') {
  NativeHaptics?.impact(style); // a safe no-op on builds without the module
}
```

With the `fingerprint` policy, an update that needs a new native module never reaches a binary without it. The guard still matters for runtimes set by hand, for modules that only exist on one platform, and for brownfield apps where the host app's native side varies.

### Day-to-day commands

```bash
# Publish the current branch's code to the production channel's branch, to 10% of devices.
eas update --channel production --environment production \
  --message "Fix fare rounding on receipts" --rollout-percentage=10

# Raise the rollout after checking crash-free sessions for this update ID.
eas update:edit

# Undo a rollout that looks bad: devices return to the control update.
eas update:revert-update-rollout

# Roll back: republish an earlier update or tell clients to run their embedded bundle.
eas update:rollback

# Branch-per-release promotion: point production at the next release branch.
eas channel:edit production --branch version-5.13

# Gradually move a channel to a new branch.
eas channel:rollout

# Why does this build not receive updates? Compare its fingerprint with the current code.
eas fingerprint:compare
```

## Pitfalls and interview traps

> [!TRAP]
> "OTA lets us ship anything without review." OTA can only replace JavaScript and assets that run on the native code already in the binary, and the store rules still apply: no change of the app's primary purpose, no storefront for other code, no bypassing security features. Permissions, native modules and SDK upgrades always go through the store.

> [!TRAP]
> "We set `runtimeVersion` to `1.0.0` and never touched it." The first time someone adds a native library and publishes an update, every existing binary receives JavaScript that calls a module it does not have. Use the `fingerprint` policy, or treat the runtime version as part of the native change checklist and enforce it in CI.

> [!TRAP]
> "The rollback is instant." A rollback changes what the server returns. Each device switches only when it next checks, which by default is the next cold start, and the switch usually takes effect on the launch after that. Users with the app open keep running the bad code. Kill switches in remote config are the instant tool; rollbacks are the fast one.

> [!TRAP]
> "A user installed the app from the store yesterday, so they have the latest code." A fresh install runs the **embedded** bundle from the build, which can be weeks older than the newest update. The first launch then downloads the update and runs it on the next launch. The backend and your analytics must expect both, and onboarding must work on the embedded bundle.

> [!WARNING]
> `fallbackToCacheTimeout` above zero makes startup wait for the network to try to launch the newest update. On a slow connection that is several seconds of splash screen on every cold start. Keep it at zero and use foreground checks and restart prompts instead.

> [!TRAP]
> "App Center CodePush still works if we keep the SDK." Hosted CodePush stopped with App Center's retirement on 31 March 2025, and the original client does not support the New Architecture, which has been mandatory since React Native 0.82. Any app still pointing at it is shipping without an OTA path.

> [!WARNING]
> A per-update rollout at 10% means the other 90% stay on the previous update. If the previous update has a critical bug, a rollout of the fix leaves most users exposed. Critical fixes go to 100% immediately, after a quick check on internal builds.

> [!TRAP]
> "The fingerprint changed, but it was only a version bump, so we published anyway with a manual runtime." Overriding the compatibility check by hand is how crash loops happen. If the fingerprint changes unexpectedly, find out which source changed with `eas fingerprint:compare`, then either fix the fingerprint configuration or ship a binary.

## Interview questions

### Q1. What is an OTA update in React Native and what can it change?

A React Native app is a native binary plus a JavaScript bundle and assets. An OTA update replaces the bundle and assets: the app downloads them from an update server and runs them on the next launch, without the store. It can change anything implemented in JavaScript or delivered as a Metro asset: screens, logic, navigation, styles, copy, images and bundle-time config. It cannot change native code, native dependencies, the React Native or Expo SDK version, permissions, Info.plist or manifest entries, entitlements or the app icon. The rule I use is "only what runs on the native interface already in the binary".

### Q2. Explain how `expo-updates` decides what to run on launch.

Every build embeds an update, the bundle produced at build time. On a cold start the library launches the newest update on the device, the embedded one included, that matches the build's runtime version and has not failed. Then, if `checkAutomatically` allows it (on load by default), it asks the server for the newest update on the branch its channel points to, for the same platform and runtime version. It downloads the manifest and any assets it lacks. With the default `fallbackToCacheTimeout` of zero it does not wait: the new update runs on the next cold start, or immediately if the app calls `reloadAsync`. If a new update crashes before its first render, it is marked failed and the library first looks for a newer update, then falls back to the previous working update or the embedded one. After the first render there is no fallback.

### Q3. What is a runtime version and why does it matter?

It is the compatibility contract between a binary and its updates: a string in the build and in every update, and the server only delivers an update to builds with exactly the same runtime version. It must change whenever the native interface changes, because JavaScript built against new native modules crashes on binaries that lack them. It can be a manual string, follow the app version, follow version plus build number, or be a fingerprint of the native layer. I prefer the fingerprint policy because it changes exactly when native code changes, and the same hash tells CI whether to build or update, so humans do not have to remember.

### Q4. What changed about the fingerprint in Expo SDK 58?

SDK 58 made `balanced` the default preset. Version fields in the app config are no longer part of the hash, so bumping `version` does not create a new runtime and does not cut existing users off updates. Native modules are hashed by package name and version instead of by their files, so the hash is stable across machines and install layouts. The trade-off is that a local edit inside `node_modules`, is not seen; the project's `patches/` folder is hashed automatically, but patches stored anywhere else must be added explicitly. The other presets are `strict`, where even a version bump changes the hash, and `relaxed`, which also ignores icons and identifiers for multi-variant projects.

### Q5. Channels versus branches: what is each for?

A channel is baked into a build when it is built, such as `production` or `staging`, and never changes for that binary. A branch is an ordered list of updates, which you can create freely. A channel points to a branch, and that pointer can change at any time. The indirection gives two workflows: a branch per environment, where promotion means republishing an update from staging's branch to production's, or a branch per release, where promotion means pointing the production channel at `version-5.13` and rollback means pointing it back. Pull request branches let preview and development builds load work in progress.

### Q6. How do you roll out an update gradually, and how do you roll it back?

For a single update I publish with a rollout percentage, for example 10%, so only that share of devices gets it while the rest keep the previous update; I watch crash-free sessions and key funnels per update ID, then raise it with `eas update:edit` or revert it with `eas update:revert-update-rollout`. For a whole release I can use a branch rollout on the channel. To roll back an update that is fully out, `eas update:rollback` either republishes a previous update or tells clients to run the embedded bundle. I always pair this with remote kill switches, because a rollback only takes effect when each device next checks and restarts.

### Q7. What does this config do and what is the risk?

```json
{
  "expo": {
    "version": "5.12.0",
    "runtimeVersion": "5",
    "updates": { "fallbackToCacheTimeout": 10000 }
  }
}
```

It sets a manual runtime version of `"5"`, so every build with that string, across all of 5.x, accepts every update published for runtime `"5"`. The first time a 5.x release adds or upgrades a native module, updates built from the new code will reach older 5.x binaries that lack it and crash them. The `fallbackToCacheTimeout` of 10 seconds makes every cold start wait up to ten seconds for a new update on a slow network. I would switch to the fingerprint policy and set the timeout to zero, checking on foreground instead.

### Q8. What happens if an OTA update crashes the app?

If it crashes before its first render, `expo-updates` error recovery marks the update as failed, waits up to five seconds for a fix to download, and starts that fix, or else the last good update or the embedded bundle, in the same launch. It does not launch the failed update again on that device. (`isEmergencyLaunch` does not report this case; it means `expo-updates` itself failed to start.) If it crashes later, there is no automatic protection, even one second after the first render: the app closes, and the same update starts again next time until the device has downloaded a fix. So I roll back the update or revert its rollout, flip a kill switch for the feature if one exists, and publish a fix. Crash reports must include the update ID so I can see that the crash belongs to one update and confirm the rollback worked.

### Q9. Is OTA allowed by Apple and Google?

Yes, within limits. Apple's guideline 2.5.2 forbids downloading code that changes features or functionality, but the Developer Program License Agreement section 3.3.1(B) allows interpreted code as long as it does not change the app's primary purpose from what was submitted, does not create a storefront for other code, and does not bypass OS security. Guideline 4.7 additionally covers mini apps and plug-ins loaded at runtime and forbids exposing native APIs to them without permission. Google Play's Device and Network Abuse policy forbids apps updating themselves outside Play but exempts code that runs in a virtual machine or interpreter. So bug fixes, UI changes and features consistent with the reviewed app are fine; turning the app into something else, sneaking in rejected features or alternative payment paths, or running third-party code with native access are not.

### Q10. App Center was retired. What happened to CodePush, and what would you use now?

Microsoft retired App Center, including hosted CodePush, on 31 March 2025; only Analytics and Diagnostics got extensions. Microsoft published a standalone server for self-hosting, but the original client never supported the New Architecture, which React Native has required since 0.82. The main options now: EAS Update, which works in Expo and bare projects and integrates with fingerprint runtime versions, rollouts and code signing; a self-hosted server for the open Expo Updates protocol; open-source self-hosted systems such as Hot Updater; or managed CodePush-style services such as Revopush, Stallion, Bitrise CodePush or Codemagic Patch. I would compare them on compatibility safety, rollout and rollback controls, signing, diffing, data residency, operational ownership and lock-in, then choose; for most teams EAS Update is the lowest-risk default.

### Q11. How do bundle diffing and code signing work in EAS Update?

Diffing: instead of the full Hermes bundle, the client downloads a bsdiff patch between the bundle it has and the new one, which often shrinks downloads dramatically. Since SDK 56 patches between published updates are on by default, and since SDK 58 EAS Build uploads each build's embedded bundle so the first update after a store install can also be a patch. The server falls back to the full bundle when a patch is not ready or not smaller. Signing: I generate a key pair, embed the certificate in the binary through the app config, and publish with a private key that never leaves CI; the client verifies every update and rejects unsigned or tampered ones. It protects users even if the hosting account or CDN is compromised. Rotating or removing the certificate needs a new binary and runtime version.

### Q12. A user reports a bug you fixed by OTA last week. How can that be?

Several honest explanations. They may be on an older binary whose runtime version does not match the fix's, so they never received it; they need a store update. They may be in the part of the population that the rollout has not reached. They may not have cold-started the app since, so the fix is downloaded but not running. They may have installed or reinstalled from the store, which runs the embedded bundle until the first update downloads. Or the update failed to launch on their device and error recovery fell back. The diagnostics screen and crash reports with runtime version, channel and update ID answer it in seconds, which is why I put them in every app.

### Q13. How do you make users pick up an important update faster?

In order of intrusiveness: check again when the app returns to the foreground, not only on cold start; download in the background and show a "restart to update" prompt at a safe moment; for critical issues, a remote config list of blocked update IDs makes the app download the fix and restart at the next safe point, never during checkout or a ride; and for the worst cases, a kill switch disables the broken feature in code already running. I avoid restarting without the user's knowledge in the middle of a task, and I avoid blocking startup on the network.

### Q14. How does OTA change your release process?

It gives two speeds. Binaries still go out on a train, because native changes, SDK upgrades and permission changes can only ship that way, and because new installs get the embedded bundle. Between trains, compatible fixes and small features go out as updates with percentage rollouts. That raises the bar on discipline: the backend must support every runtime still in the field, every update needs its source maps and the same tests as a binary, rollout and rollback are owned by a release manager, and a minimum supported version keeps the number of live runtimes bounded. Done well, mean time to fix production bugs drops from days to hours.

### Q15. What should a backend engineer know about OTA?

That "the app version" is no longer one number. A user is on a binary version, a runtime version and an update ID, and the JavaScript making API calls may be newer than the binary. Several updates may be live during a rollout, plus every older runtime that has not upgraded its binary. So API changes must be backwards compatible for as long as old runtimes are supported, the client should send its update ID and runtime version in headers for debugging, and deprecations go through the minimum supported version mechanism, not through assuming everyone took last night's update.

### Q16. How would you test an update before it reaches users?

Publish it to a staging or beta branch first, and test it on a **release** build with the same runtime version as production, not on a debug build. Development and preview builds can load the branch directly. Run the end-to-end smoke suite against that build with the update applied, check that startup works both from the embedded bundle and after the update, and check a cold start offline. Then publish to production at a small percentage and watch crash-free sessions and key funnels for that update ID before going to 100%.

### Q17. Compare EAS Update with Shorebird for Flutter.

Both bind a patch to a specific native release: Shorebird patches target a release, EAS updates target a runtime version. Both are limited to the "interpreted" layer: Shorebird patches Dart code, EAS replaces the JavaScript bundle; neither can change native plugins, permissions or the engine. The mechanisms differ: React Native was always designed to load a bundle at runtime, so OTA needs only a library that chooses which bundle to load; Shorebird ships a modified Flutter engine, and on iOS runs patched Dart in an interpreter to stay within Apple's rules on downloaded code. The operational practices transfer unchanged: staged rollouts, rollbacks, crash reporting per patch, and a minimum supported release.

### Q18. A senior question: design the OTA strategy for a payments app in a regulated market.

Constraints first: every change to payment flows may need sign-off and an audit trail, and integrity matters more than speed. I would use the fingerprint runtime policy, end-to-end code signing with the private key held by release automation and an HSM or secrets manager, and publishing only from a protected release workflow with a `require-approval` step, so every update maps to a reviewed commit and an approver. Channels per environment, with production updates promoted from a staging branch that passed the same regression as binaries. Rollouts start at 1% for anything touching payments, with automated halt rules on error rates. Payment-critical screens sit behind server-side flags, so a kill switch does not depend on users restarting. Updates must stay within the reviewed purpose of the app, which also simplifies compliance conversations. If data residency or vendor rules forbid a hosted service, a self-hosted server for the Expo Updates protocol or an open-source system keeps the same client and controls.

### Q19. A senior question: how many runtime versions should you support, and how?

As few as the business allows. Every live runtime is a target the backend must support and a build updates must be tested on. With the fingerprint policy, every native change creates a new runtime, so with a weekly train there may be one new runtime per week. I set a policy such as "updates go to the last three runtimes, fixes for older ones only if critical", publish updates per runtime from the release branch that produced it, and use the minimum supported version to retire runtimes: a soft prompt first, then a blocking upgrade screen. Adoption dashboards per runtime show when a runtime falls below, say, 1% of active users and can be retired. The cost of skipping this is a long tail of old JavaScript calling old APIs forever.

### Q20. A senior question: you are migrating a large bare app from CodePush to EAS Update. What is your plan?

Prepare in the binary first: install `expo-updates` (the bare app needs Expo modules), set the runtime version to the fingerprint policy, configure channels in the build profiles, and keep the CodePush client working in the same release so nothing regresses. Ship that binary through the stores. While users migrate, publish fixes to both systems, or accept that older binaries only get fixes through the old path or a store update. Once adoption of the new binary is high, remove CodePush in the next release. During the transition I watch one risk closely: two OTA systems must never both try to replace the bundle at launch, so only one is active per binary. I also map concepts for the team: CodePush deployments become channels and branches, mandatory updates become remote-config-driven restarts, and `targetBinaryVersion` becomes the runtime version, now computed instead of typed.

## Problem solving

### Problem 1: Find the incident

On Tuesday the team published an update to the `production` channel. Within an hour, crash reports spike on Android 5.11 builds only, all on launch, with "TurboModule RidesLocation not found". iOS and Android 5.12 are fine. The app config has `"runtimeVersion": { "policy": "appVersion" }`. Explain what happened, what to do now, and what to change.

#### Solution

What happened: 5.12 added a native location module. Someone forgot to bump `version` for 5.12 at first (or published from a branch where `version` still read 5.11), so the update built from 5.12 code targeted runtime `5.11.0`, and every 5.11 binary accepted JavaScript that calls a module it does not contain. iOS was unaffected because its 5.11 builds were already behind a different runtime (or the module is guarded there), and 5.12 builds have the module.

Now:

1. Roll back the update for Android runtime 5.11 immediately with `eas update:rollback` (republish the previous update, or roll back to embedded). Error recovery will have saved some users already, because the crash is on launch, but rollback stops new downloads.
2. Check crash-free sessions per update ID to confirm recovery.
3. Republish the intended update only to the 5.12 runtime.

Change:

- Switch to `{ "policy": "fingerprint" }`, so adding a native module changes the runtime automatically.
- In CI, publish updates only when a build with the same fingerprint exists (the fingerprint, get-build, update pattern).
- Guard optional native modules with `TurboModuleRegistry.get` and a fallback, so a mismatch degrades instead of crashing.
- Start every production update as a percentage rollout.

### Problem 2: Choose an OTA setup for three companies

(a) A 6-person startup on Expo SDK 58 shipping weekly. (b) A bank whose security team forbids third-party hosting of executable code. (c) A large bare app with 4 million monthly users, a mature platform team and a CodePush integration that stopped working.

#### Solution

(a) EAS Update with the fingerprint policy, channels per environment, the deploy-to-production workflow that builds or updates based on the fingerprint, and percentage rollouts. Minimal operations, everything integrated with EAS Build.

(b) Keep the same client (`expo-updates`) but run a server for the open Expo Updates protocol inside the bank's infrastructure, or an open-source self-hosted system such as Hot Updater on their own storage. Mandatory code signing with keys in the bank's key management, approvals in the publish pipeline, an audit log of who published what, and conservative rollouts. The bank owns uptime and upgrades of the server, which must be resourced.

(c) Compare EAS Update with managed CodePush-compatible services. A CodePush-compatible service minimises code changes; EAS Update gives fingerprint safety, diffing from the embedded bundle, signing and tight build integration. At 4 million users, bandwidth and pricing models matter, so get quotes on real numbers, and check rollout controls and data residency. Migrate through a binary release that contains the new client, then remove the old one. Whatever the choice, the platform team adds fingerprint gating in CI, because CodePush-era manual `targetBinaryVersion` is the biggest risk they are leaving behind.

### Problem 3: Write a safe update policy hook

Requirements: check for updates on cold start (library default) and on foreground at most every 15 minutes; never restart during an active ride; if remote config marks the running update as blocked, download the fix and restart as soon as the ride ends; report emergency launches to the crash reporter once.

#### Solution

```tsx
// src/updates/useUpdatePolicy.ts
import * as Updates from 'expo-updates';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

type Deps = {
  isRideActive: boolean; // from ride state
  blockedUpdateIds: string[]; // from remote config
  report: (message: string, extra: Record<string, unknown>) => void; // crash reporter
};

const INTERVAL_MS = 15 * 60 * 1000;

export function useUpdatePolicy({ isRideActive, blockedUpdateIds, report }: Deps) {
  const { isUpdatePending } = Updates.useUpdates();
  const lastCheck = useRef(0);
  const reported = useRef(false);
  const isBlocked = !!Updates.updateId && blockedUpdateIds.includes(Updates.updateId);

  // 1. Report emergency launches once per process.
  useEffect(() => {
    if (Updates.isEmergencyLaunch && !reported.current) {
      reported.current = true;
      report('expo-updates emergency launch', {
        reason: Updates.emergencyLaunchReason,
        runtimeVersion: Updates.runtimeVersion,
        channel: Updates.channel,
      });
    }
  }, [report]);

  // 2. Foreground checks, throttled; a blocked update bypasses the throttle.
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    const check = async (force: boolean) => {
      if (!force && Date.now() - lastCheck.current < INTERVAL_MS) return;
      lastCheck.current = Date.now();
      try {
        const result = await Updates.checkForUpdateAsync();
        if (result.isAvailable || result.isRollBackToEmbedded) await Updates.fetchUpdateAsync();
      } catch {
        // Offline or server error: try again on the next foreground.
      }
    };
    if (isBlocked) void check(true);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void check(isBlocked);
    });
    return () => sub.remove();
  }, [isBlocked]);

  // 3. Restart for a blocked update only when no ride is active and the fix is downloaded.
  useEffect(() => {
    if (isBlocked && isUpdatePending && !isRideActive) {
      void Updates.reloadAsync();
    }
  }, [isBlocked, isUpdatePending, isRideActive]);

  return { isUpdatePending }; // non-critical updates: show a gentle restart prompt in the UI
}
```

What interviewers look for: no restart during the ride (the effect re-runs when `isRideActive` turns false), throttled checks, a forced check for blocked updates, rollback directives treated like updates, one-time reporting, and no network wait on startup.

## Recap

- An OTA update replaces the JavaScript bundle (Hermes bytecode) and assets; native code, native dependencies, permissions, identifiers and SDK upgrades need a store binary.
- `expo-updates` launches the newest compatible update on the device, the embedded one included, checks on load by default, downloads in the background, and applies on the next cold start or `reloadAsync`; a crash before the first render triggers error recovery, which falls back to a working update or the embedded one; a later crash does not.
- The runtime version is the compatibility contract; prefer the `fingerprint` policy. Since Expo SDK 58 the `balanced` preset ignores version fields and hashes native modules by name and version, so check that native patches are part of the fingerprint (`patches/` is by default, other folders are not).
- Channels are fixed per build and point to branches; branches hold updates. Branch per environment or branch per release are both valid; the pointer move is a powerful promotion and rollback tool.
- Use per-update or branch rollouts, roll back by republishing or returning to the embedded bundle, and keep kill switches for harm that cannot wait for a restart.
- Bundle diffing (SDK 55+, on by default since 56, from the embedded bundle since 58) shrinks downloads; end-to-end code signing protects integrity.
- App Center and hosted CodePush were retired on 31 March 2025; alternatives are EAS Update, self-hosted Expo Updates protocol servers, Hot Updater and managed CodePush-style services.
- Apple allows interpreted code that keeps the app's reviewed purpose (guideline 2.5.2, DPLA 3.3.1(B), 4.7 for mini apps); Google Play exempts code running in an interpreter. Run two speeds: a binary train with staged store rollouts, and OTA updates between trains, with a minimum supported version to bound live runtimes.
