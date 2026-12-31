---
title: "Design a Super App and Brownfield React Native Platform"
summary: How to bring React Native into large existing native iOS and Android apps and turn them into a multi-team super app, covering brownfield embedding with one shared runtime, surfaces and navigation ownership, a versioned host SDK, mini app delivery with Module Federation through Re.Pack, shared singletons and the native code boundary, store policy for downloaded JavaScript, isolation and code signing, release trains, observability, migration and governance.
level: senior
tags: [system-design, super-app, brownfield, module-federation, repack, mini-apps, architecture, react-native, ota]
checked: 2026-12-23
---

## Overview

> "Our company has mature native apps: Swift on iOS, Kotlin on Android, with rides, food delivery and a wallet. Leadership wants new verticals (groceries, travel, a loyalty hub) built once in React Native, partner teams contributing mini apps, and the ability to update a mini app without waiting for the next store release. There are 12 product teams and a platform team. Design the platform."

This is a staff-level question with two halves, and strong candidates name both in the first minute:

1. **Brownfield**: how React Native lives inside an app that was not built for it. Who owns startup, navigation, the back button, authentication and memory? How do native screens and React Native screens talk? How do native teams build the app without becoming JavaScript experts?
2. **Mini app platform**: how many teams ship independent pieces of JavaScript into one app. How are mini apps built, packaged, loaded, versioned, isolated, updated, observed and rolled back? What is allowed by the App Store and Google Play?

The "system" here is as much the build, the contracts and the organisation as the runtime. The interviewer is checking whether you understand where React Native's boundaries really are: **JavaScript can be delivered at runtime; native code cannot. Everything in one JS runtime shares one realm and one copy of React. Every native module a mini app uses must already be in the host binary.**

The core idea to say early: **the native app stays the shell and owns startup, navigation chrome, identity and the host binary's native modules. One shared React Native runtime hosts many surfaces. Mini apps are first-party JavaScript packages that talk to the host only through a small, versioned host SDK. First-party mini apps ship in the bundle by default and can be federated as remotes loaded at runtime (Re.Pack with Module Federation) when a team truly needs an independent release cadence; third-party partner mini apps run in a sandboxed web view with a narrow bridge.**

> [!NOTE]
> **Coming from Flutter or iOS:** brownfield React Native is the same problem as Flutter's add-to-app: one `FlutterEngine` (or an engine group) embedded in a native app, with platform channels for communication and the native app owning navigation. The React Native equivalents are a shared `ReactHost` on Android and an `RCTReactNativeFactory` on iOS, surfaces instead of `FlutterViewController`s, and Turbo Native Modules instead of method channels. The difference that matters is that React Native's JavaScript can be replaced at runtime, which is what makes mini apps and OTA possible, and what makes governance necessary.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Is the native app being replaced or extended? | A rewrite is greenfield; extending is brownfield with a long coexistence | Extended for years; native verticals stay native |
| Who writes mini apps: internal teams, partners, or both? | Trust level decides runtime isolation and store policy | Internal teams first; a few partners (hotels, insurance) later |
| Do mini apps need independent releases? | Decides between compiling into the bundle and runtime federation | Some teams yes (loyalty campaigns weekly); most can ride the train |
| Expo or React Native Community CLI in the RN part? | Decides tooling (Expo brownfield, config plugins) and whether Re.Pack replaces Metro | React Native CLI with Re.Pack for the federated part; Expo Modules API allowed for native modules |
| Monorepo or separate repositories? | Version alignment across mini apps | Monorepo for JS; native host apps in their own repositories consuming artifacts |
| Minimum OS and device class? | Memory budget for an extra JS runtime | iOS 16, Android 9, many low-RAM Android devices in some markets |
| Current release cadence? | Mini app updates must fit around native trains | Two-weekly native train with phased release |
| Which shared services already exist natively? | The host SDK wraps them rather than rebuilding them | Auth, payments checkout, analytics, flags, location, push |

### Functional requirements

1. Native screens can open React Native screens and receive results; React Native screens can open native screens.
2. Deep links, push notifications and universal or app links can land on any React Native screen.
3. Mini apps get identity, session, analytics, flags, location, payments checkout and navigation through one host SDK.
4. Teams develop and test their mini app standalone, without building the native host.
5. Selected mini apps can be updated without a store release, with staged rollout and rollback.
6. Partner mini apps run with restricted capabilities and explicit user consent for data sharing.
7. The home screen can show tiles for mini apps and hide any of them remotely.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Opening the first React Native screen in a session | p50 under 600 ms on a mid-range Android phone, with prewarming after first frame |
| Opening a React Native screen when the runtime is warm | p50 under 250 ms |
| Native app launch time regression from adding React Native | under 50 ms p50 (nothing RN on the critical launch path) |
| Memory overhead of the React Native runtime | measured and budgeted, typically tens of megabytes; one runtime, not one per mini app |
| Binary size added by React Native core and shared modules | budgeted, for example under 12 MB download size per platform |
| Mini app JS budget | per-team budget on bundle or remote size, for example 400 KB of Hermes bytecode compressed |
| Crash attribution | every JS error and native crash attributed to a mini app and team |
| Remote mini app availability | if a remote cannot load, the tile hides or a cached version runs; the app never crashes |

### Scale estimates

- 12 product teams, 30 to 60 React Native screens at first, 150 or more within two years.
- 8 to 15 mini apps; 3 to 5 with independent release needs.
- 30 million monthly active users; a federated remote of 300 KB compressed, downloaded once per version per device, is 9 TB of CDN traffic per release if everyone receives it, which is why remotes are versioned, cached and fetched lazily.
- Two-weekly native trains across two platforms; independent mini app releases could be daily, so compatibility checks must be automated, not manual.

### Out of scope

Back-end architecture of each vertical, the partner onboarding commercial process, and TV or web clients.

### High-level architecture

```mermaid
flowchart TD
  subgraph SHELL["Native host app: Swift and Kotlin"]
    START["App startup and native home"]
    NAVN["Native router and deep links"]
    SVC["Native services: auth, payments, analytics, flags, location"]
    RTH["React runtime host: one ReactHost or factory"]
    WV["Web view container for partner mini apps"]
  end
  subgraph RN["React Native runtime: one JS realm"]
    ENTRY["Host JS entry: registers surfaces"]
    SDK["Host SDK: typed TS API"]
    DS["Design system"]
    MA1["Groceries mini app"]
    MA2["Travel mini app"]
    MA3["Loyalty mini app: federated remote"]
  end
  subgraph BACKEND["Platform back end"]
    REG["Mini app registry and manifests"]
    CDN["CDN: signed remote chunks"]
    CFG["Remote config and kill switches"]
  end
  START --> RTH
  NAVN --> RTH
  RTH --> ENTRY
  ENTRY --> MA1
  ENTRY --> MA2
  ENTRY --> MA3
  MA1 --> SDK
  MA2 --> SDK
  MA3 --> SDK
  MA1 --> DS
  SDK -->|"Turbo Native Modules"| SVC
  SDK -->|"navigate"| NAVN
  MA3 -->|"load remote"| REG
  REG --> CDN
  START --> CFG
  NAVN --> WV
```

The rules that make the picture work:

1. **The native shell owns the process**: startup, the root navigation, the tab bar or home, identity, and the lifetime of the React Native runtime.
2. **There is one React Native runtime**, shared by every React Native surface.
3. **Mini apps never import each other** and never call native modules directly. They depend on the host SDK, the design system and platform packages.
4. **The host SDK is the only contract** between JavaScript and the native app, implemented by Turbo Native Modules in the host and versioned like a public API.
5. **Every native module that any mini app uses is in the host binary.** A remote mini app can only use native capabilities the installed binary already has.

### Brownfield integration: the moving parts

- **Runtime host.** On iOS, an object owned by the app holds an `RCTReactNativeFactory` created with a delegate subclassing `RCTDefaultReactNativeFactoryDelegate`, which supplies the bundle URL (Metro or Re.Pack dev server in debug, the embedded bundle in release). On Android, the `Application` implements `ReactApplication` and exposes a `ReactHost`. Since React Native 0.82 only the New Architecture exists, and bridgeless mode is always on in 0.89, so the host is the bridgeless runtime with Fabric and Turbo Modules.
- **Surfaces.** Each React Native screen is a root view for a registered component: `rootViewFactory.view(withModuleName:initialProperties:)` on iOS, a `ReactActivity` or fragment with a main component name on Android. Many surfaces share one runtime and one JS realm.
- **Registration.** The JS entry calls `AppRegistry.registerComponent` once per surface name ("GroceriesHome", "TravelSearch", "LoyaltyHub"). Surface names are part of the host SDK contract.
- **Initial properties** carry the route and parameters (a product ID, a deep link path, a theme), serialisable values only.
- **Communication** goes through Turbo Native Modules the host implements (commands and promises from JS to native) and typed events from native to JS. Covered in the Turbo Native Modules in practice topic.
- **Packaging.** Two ways, both valid:
  - **Integrated**: the native projects consume React Native from the JS monorepo's `node_modules` (CocoaPods or, increasingly, Swift Package Manager on iOS; Gradle on Android). Native developers need Node and the React Native toolchain.
  - **Isolated**: the React Native part is built into an **XCFramework** for iOS and an **AAR** for Android, published to an internal registry, and consumed like any other native dependency. Native teams do not need Node. Expo's `expo-brownfield` supports this for Expo projects (it builds XCFrameworks, optionally wrapped in a Swift package, and an AAR), and Callstack's `@callstack/react-native-brownfield` provides a CLI and helpers for UIKit, SwiftUI, Fragments and Compose hosts.

For a large organisation with separate native and React Native teams, **isolated packaging** is usually the better default: the native release train consumes a versioned artifact, and React Native toolchain churn does not leak into every native developer's machine.

### One runtime or many

| Option | Memory and startup | Isolation | Shared state and dependencies | Verdict |
| --- | --- | --- | --- | --- |
| One runtime, many surfaces | One JS heap and one Hermes instance; warm surfaces open fast | None between mini apps: one realm | One copy of React, navigation and the design system | Default for first-party mini apps |
| One runtime per mini app | Each instance costs its own heap and initialisation; several at once can push low-RAM Android devices into being killed | Separate JS realms, though they share the process and native modules | Duplicated framework code in memory; separate bundles | Only for a strong isolation need, and few of them |
| Web view per partner mini app | A web view process, moderate cost | Strong: separate origin and process, capability-limited bridge | No React Native code shared | Default for third-party partners |

> [!SENIOR]
> State the reason for one runtime in numbers you will measure: heap size per runtime, time to first frame with a warm versus cold runtime, and the low-memory kill rate on your device mix. Then state the cost honestly: a shared realm means a bug in one mini app (a global polyfill, a leaked listener, an infinite loop on the JS thread) affects all of them. The platform answers that with code ownership, lint rules against globals, per-mini-app error boundaries and performance budgets, not with separate runtimes.

### Navigation ownership

Navigation is where brownfield apps go wrong most often, because two navigation systems coexist.

- **The native shell owns the root**: tab bar or home, the native navigation stack, modals and system back. Each React Native surface is pushed as a native screen (a view controller or an activity or fragment).
- **Inside a surface, React Navigation** handles the mini app's own stack (product list to product detail to cart), using the native stack navigator so transitions feel native.
- **Crossing the boundary** always goes through the host router. A mini app calls `host.navigate({ route: 'payments/checkout', params })`; the host decides whether that is a native screen or another React Native surface. Mini apps never know which technology the destination uses.
- **Back handling**: on Android, the hardware back goes to React Navigation first inside the surface; when the mini app's stack is at its root, the surface tells the host to pop the native screen. On iOS, the interactive pop gesture of the native container must be disabled while the inner stack is deeper than one, and re-enabled at the root, otherwise the swipe pops the whole mini app.
- **Deep links** are parsed by the native router into a route; routes owned by a mini app open its surface with the route as initial properties, and the mini app's linking config resolves it to a screen.

```mermaid
sequenceDiagram
  participant OS as OS
  participant NR as Native router
  participant RH as Runtime host
  participant RN as RN surface
  participant MA as Groceries mini app
  OS->>NR: universal link shop.example.com/groceries/item/42
  NR->>NR: match pattern owned by groceries
  NR->>RH: open surface GroceriesHome with route item 42
  RH->>RN: create root view with initial properties
  RN->>MA: render with initial route
  MA->>MA: React Navigation resolves item 42 to ProductDetail
  MA-->>NR: screen viewed event via host SDK
```

> [!TRAP]
> **Letting each mini app create its own `NavigationContainer` at the root of the app, or letting the React Native side take over the whole app's navigation "to simplify".** The first produces nested containers fighting over back handling; the second turns brownfield into a rewrite. One navigation container per surface, and the native router for everything that crosses a surface boundary.

### The host SDK contract

The host SDK is a TypeScript package with a stable, documented API, backed by Turbo Native Modules that the host implements. It is the most important artefact of the platform.

| Capability | Shape | Notes |
| --- | --- | --- |
| Session | `getAccessToken()` (short-lived), `onSessionChanged` event | Refresh tokens never leave native code |
| Navigation | `navigate(route)`, `close(result?)`, `openForResult(route)` | Results are serialisable values |
| Payments | `checkout(request): Promise<CheckoutResult>` | Native checkout owned by the wallet team |
| Analytics | `track(event)`, `screen(name)` | Host adds mini app ID, version and session |
| Flags and config | `flag(key, default)`, values fetched natively | Same flag system as native features |
| Location, permissions | `requestPermission(kind)`, `currentLocation()` | Host shows consistent permission rationale |
| Platform info | `hostSdkVersion`, `capabilities` | Mini apps feature-detect, never version-sniff |

Rules for the SDK:

- **Versioned with semantic versioning**, and **additive by default**: new methods are added, old ones deprecated for at least two native trains before removal.
- **Capabilities are discoverable**: `capabilities.has('payments.checkout.v2')` lets a federated mini app that ships between trains adapt to older hosts.
- **Every call is attributed to a mini app** (the SDK instance is created per mini app with its ID), so analytics, rate limits and permission prompts carry the caller.
- **No raw native module access** from mini apps, enforced by an ESLint rule and a dependency check in CI.

### Delivering mini apps: the options

| Option | How it works | Independent releases | Cost | Fit |
| --- | --- | --- | --- | --- |
| Packages compiled into one bundle | Monorepo packages, one Metro build, one bundle per host release (plus OTA of the whole bundle if used) | No, rides the train (or a whole-bundle OTA) | Lowest; standard tooling, Expo compatible | Default for most mini apps |
| Module Federation with Re.Pack | Re.Pack 5 replaces Metro with Rspack and supports Module Federation 2; the host declares shared dependencies; each mini app builds a remote container loaded at runtime from a CDN | Yes, per mini app | Re.Pack instead of Metro, a registry, compatibility checks, code signing of chunks | Mini apps that truly need their own cadence |
| Module Federation with Metro | `@module-federation/metro` adds federation to Metro; documented as experimental in December 2026 | Yes | Experimental, limited shared options, custom Metro configs not supported yet | Watch, prototype, do not bet a platform on it yet |
| Separate bundle per runtime | Each mini app is its own bundle in its own React Native instance | Yes | Memory per runtime, duplicated framework code, slower open | Rarely worth it |
| Web view mini apps | Partner builds a web app; host loads it in a web view with a bridge | Yes, fully partner controlled | Separate web stack, weaker native feel | Third-party partners |

The recommendation: **compile first-party mini apps into the bundle by default**, which is simplest and keeps Expo tooling available; **federate only the mini apps that need independent cadence** through Re.Pack; **run partners in web views**. Teams earn federation by showing a real need, because every federated remote adds compatibility and operational cost.

> [!WARNING]
> Re.Pack replaces Metro. That is fine for a CLI app, but some tooling assumes Metro (Expo Router, some Expo CLI features, Metro-specific plugins). Re.Pack 5 ships an Expo Modules plugin, but check every tool you depend on before choosing it, and prototype with your real dependency set. If you are all-in on Expo, start with compiled-in mini apps and whole-bundle OTA, and keep federation as a later option.

### How a federated mini app loads

With Module Federation, the host is built with a federation plugin that declares **remotes** (mini app containers, which can be registered at runtime) and **shared** dependencies (React, React Native, navigation, the design system, the host SDK) as singletons provided by the host. Each mini app is built as a remote that exposes an entry component and declares the same shared dependencies, so at runtime it uses the host's copies instead of bundling its own.

```mermaid
sequenceDiagram
  participant U as User
  participant H as Host JS
  participant REG as Registry
  participant SM as Script loader
  participant CDN as CDN
  participant R as Loyalty remote
  U->>H: tap Loyalty tile
  H->>REG: get manifest for loyalty with host SDK 7.3 and runtime 0.89
  REG-->>H: version 4.12.0, entry URL, size
  H->>SM: register remote and load entry
  SM->>CDN: fetch container and first chunk
  CDN-->>SM: Hermes bytecode chunks and signatures
  SM->>SM: verify signature against embedded public key
  SM->>R: evaluate container, wire shared singletons
  R-->>H: exposed LoyaltyHub component
  H->>U: render inside error boundary and Suspense
```

Practical details:

- **Prefetch** the remote when its tile becomes visible, so the tap only evaluates.
- **Cache** downloaded chunks on disk by version; the next launch loads from disk and checks the registry in the background.
- **Code signing**: Re.Pack's `CodeSigningPlugin` signs chunks at build time with a private key; the app embeds the public key (`RepackPublicKey` in `Info.plist` and `strings.xml`), and the script resolver requests `verifyScriptSignature: 'strict'` in production so an unsigned or tampered chunk is refused.
- **Fallbacks**: if loading fails, use the cached previous version if it is still compatible; otherwise hide the tile or show a "temporarily unavailable" state. A remote failure must never crash the host.
- **Hermes**: remotes are compiled to Hermes bytecode for the runtime's Hermes version, which is another reason the manifest must match the host's React Native version.

### Shared singletons and the native code boundary

Two rules are absolute in a federated React Native app:

1. **One copy of React, React Native and anything with module-level state** (navigation, Reanimated, the design system's theme context, the host SDK). Two copies of React produce "invalid hook call" errors; two copies of React Navigation produce contexts that do not see each other; two copies of a library that registers native views fail at registration. These are declared as shared singletons, provided eagerly by the host, with `requiredVersion` ranges that fail the build or the load when a remote expects something else.
2. **A remote cannot bring native code.** JavaScript and assets can be downloaded; Swift, Kotlin and C++ cannot. If a mini app needs a new native module (a barcode scanner, a maps SDK), that module goes into the host binary through the normal native train, behind a capability flag, and the mini app version that uses it declares a minimum host SDK version.

The manifest therefore carries a compatibility contract:

| Field | Example | Checked against |
| --- | --- | --- |
| `reactNativeVersion` | `0.89` | The host's runtime (bytecode and shared modules) |
| `hostSdk` | `>=7.2 <8` | The installed host SDK version |
| `requiredCapabilities` | `["payments.checkout.v2", "camera.barcode"]` | The host's capability list |
| `shared` | React 19.3, React Navigation 7.x, design system 12.x | Versions the host provides |

The registry serves **the newest mini app version compatible with the requesting host**, so an old binary keeps receiving the last compatible version instead of something it cannot run.

### State and data sharing

- **No global store shared across mini apps.** Each mini app owns its state (TanStack Query, Zustand or whatever its team prefers within platform guidelines). Shared global stores across teams become hidden coupling and break independent releases.
- **Identity and session come from the host SDK**, as short-lived tokens and session events. When native refreshes the session, JS hears about it.
- **Cross-mini-app communication** is rare and goes through the host: navigation with results, or typed events on a host-owned event bus with versioned payloads. "Groceries adds loyalty points" is a server event, not a JS call between mini apps.
- **Shared data that native also shows** (cart badge, wallet balance) has one owner, usually a native service, exposed to JS through the SDK; JS does not cache its own competing copy.

### Lifecycle, memory and prewarming

- **Lazy by default**: nothing React Native runs before the native home's first frame. App launch time is a native team metric, and React Native must not appear on that path.
- **Prewarm after first frame** on devices with enough memory: create the runtime and load the main bundle at low priority, so the first React Native screen opens warm. On low-RAM devices, skip prewarming and accept a slower first open. Make it a remote flag and measure both arms.
- **Keep the runtime for the session**; destroying and recreating it on every screen close throws away the warm-start benefit.
- **Memory warnings**: release mini app caches (images, query caches of inactive mini apps), not the runtime. React Native 0.89 sends `AppState`'s `memoryWarning` on iOS only, so the host forwards Android's `onTrimMemory` through the host SDK.
- **Logout**: the safest teardown is to **reload or recreate the runtime** after the native session is cleared, which guarantees no user data survives in any mini app's module-level state. It costs a cold start of the runtime on the next login, which is acceptable.
- **Background**: iOS suspends the app, JS thread included, a few seconds after it leaves the screen, and Android may freeze or kill the process at any time; background work (uploads, sync) belongs to native services or the platform's background task APIs, not to a mini app's timers.

### Performance budgets

- **Time to first React Native frame** per surface, cold and warm, measured with native markers around surface creation and a JS marker at first render, reported per mini app.
- **Bundle budget per mini app**, checked in CI on Hermes bytecode size, with a bundle analysis report on each PR.
- **JS thread budget**: a mini app that blocks the shared JS thread for long stretches slows every surface. Long tasks are sampled in production and attributed to the active mini app.
- **Shared dependency discipline**: one date library, one image component, one list library, decided by the platform, so code is not duplicated across remotes.

### Design system and consistency

The design system is a shared singleton package with tokens, primitives, components and accessibility built in. The same token source produces Swift, Kotlin and TypeScript outputs, so React Native screens match native ones in colour, type and spacing. Native and React Native components are visually tested against the same reference screenshots for the most common components. Covered in the design systems topic.

### Store policy and governance

- **Apple App Review Guideline 2.5.2** says apps may not download or execute code that introduces or changes features or functionality. The Developer Program License Agreement, section 3.3.1(B), allows downloaded interpreted code that does not change the app's primary purpose, and updating first-party JavaScript for bug fixes and content is the long-standing accepted practice for React Native OTA, but **new features should go through review**, typically by shipping them in a reviewed binary behind a flag.
- **Guideline 4.7** covers HTML5 and JavaScript mini apps and mini games offered in an app but not embedded in the binary, which is exactly the partner mini app case. The host is responsible for all such software, and the sub-rules include: no extending or exposing native platform APIs to it without Apple's permission (4.7.2), no sharing data or privacy permissions with an individual mini app without explicit user consent each time (4.7.3), an index of the mini apps with universal links to each (4.7.4), and age restriction handling (4.7.5). Digital goods inside mini apps follow the in-app purchase rules.
- **Google Play's policies** also restrict downloading executable code from outside Google Play; JavaScript running in an interpreter or web view is the commonly accepted case, while downloading native code is not. Check the current Device and Network Abuse wording before launch.
- **Governance**: every federated mini app release is reviewed by the platform team for policy (no new features bypassing review, no new data collection without disclosure), and the privacy manifests and data safety declarations of the host binary cover everything the mini apps do.

> [!TRAP]
> **"We can ship any feature to any user any day with federation."** Technically yes; by policy no. Shipping a new feature that was never reviewed puts the whole app at risk of rejection or removal. Federation is for independent release cadence of reviewed functionality, fixes and content, with new features usually shipped dark in a reviewed binary and enabled by flag.

### Security and isolation

- **First-party mini apps in one runtime are not isolated from each other.** They share a realm: any of them can read globals, monkey-patch `fetch`, or require a native module directly. Treat every first-party mini app as trusted code with the same review standards, enforce boundaries with lint and dependency rules, and keep secrets out of JS entirely.
- **Third-party mini apps are untrusted**, so they never run in the shared runtime. They run in a web view with a bridge that exposes an allow-listed set of capabilities per partner, asks for user consent before sharing any data or permission (as 4.7.3 requires), and validates every message.
- **Integrity of remotes**: signed chunks verified on device, served over HTTPS from our CDN, with the public key embedded in the binary. A compromised CDN cannot inject code.
- **Least privilege in the host SDK**: capability checks per mini app ID (the travel mini app cannot call wallet top-up), enforced in native code, so even a buggy mini app cannot misuse capabilities through the SDK. Remember this only limits the SDK path, which is why trust levels still decide where code runs.
- **Tokens**: mini apps get short-lived access tokens scoped to their back ends where possible; the refresh token stays in the native keychain.

### Build, repositories and CI

- **JS monorepo** (pnpm or Yarn workspaces with Nx or Turborepo) containing the host JS entry, the host SDK, the design system, platform packages and every mini app package.
- **Affected-only CI**: changes to a mini app build and test that mini app; changes to shared packages build and test everything that depends on them.
- **Artifacts**: the React Native part is built into an XCFramework and AAR (isolated packaging) with the embedded bundle, versioned and published; native host repositories bump the version on their train.
- **Federated remotes** have their own pipelines: build with Re.Pack, sign chunks, upload to the CDN, register the version in the registry with its compatibility manifest, then roll out.
- **Contract tests** for the host SDK run in both directions: the TS package against a fake host, and the native implementation against the TS spec (Codegen fails the build if they diverge).
- **Standalone development**: each mini app has a dev shell app (a small React Native app with a fake host SDK) so teams run their mini app in seconds without the native host.
- **CODEOWNERS** on every package, with the platform team owning shared packages and the host SDK.

### Release trains and OTA

- **Native train** every two weeks: host binary with the embedded React Native bundle (all compiled-in mini apps at their train versions), phased release.
- **Whole-bundle OTA** for urgent JS fixes between trains, signed and gated by runtime version, through EAS Update or a self-hosted update server compatible with the Expo Updates protocol in Expo-based setups, or a CodePush-compatible service whose client supports the New Architecture (Microsoft's original client does not). App Center's hosted CodePush was retired on 31 March 2025.
- **Federated remotes** release on their own cadence with staged rollouts by percentage, market and host version, and automatic rollback on error-rate thresholds.
- **Kill switches** per mini app and per tile, honoured by the native shell, so an incident in one mini app is contained in minutes without touching the others.

### Observability

- Every JS error carries the mini app ID and version, attributed by an **error boundary per mini app** and by the host SDK instance that made the call.
- **Source maps per remote version** are uploaded to the crash reporter at build time; without them, federated errors are unreadable.
- Native crashes with React Native frames are attributed by the active surface's mini app ID, recorded as a breadcrumb when surfaces appear.
- Performance traces: time to first frame per surface, JS long tasks, memory at surface open, per mini app and per host version.
- Dashboards per team, alerts routed to the owning team, and a platform dashboard for runtime health (prewarm hit rate, runtime crashes, remote load failures).

### Failure modes and edge cases

| Failure | Behaviour |
| --- | --- |
| Remote fails to download | Use cached compatible version; otherwise hide tile or show unavailable state; report |
| Remote signature verification fails | Refuse to evaluate, alert security, fall back to cached version |
| Remote expects a newer host SDK | Registry should never serve it; if it does, the load-time version check rejects it and falls back |
| Mini app throws during render | Its error boundary shows a fallback with "close", the host stays alive, error reported with mini app ID |
| Mini app blocks the JS thread | Other surfaces freeze; long-task monitoring attributes it; kill switch if severe |
| Two copies of React loaded | Prevented by singleton shared config; caught by a CI check that inspects the built remote |
| Low-memory kill on Android | Native restores its stack; React Native surfaces are recreated from saved route state in initial properties |
| Logout while a mini app is open | Native closes React Native surfaces, clears session, reloads runtime |
| Deep link to a mini app the user cannot access (region, flag) | Native router checks config first and shows a native fallback screen |
| React Native upgrade breaks a remote | Remotes are built per React Native version; the registry pairs them with hosts on the same version |

### Testing strategy

- **Mini app tests** in its own package: unit and component tests with a fake host SDK, running in seconds.
- **Host SDK contract tests** on both sides of the boundary.
- **Integration tests in the dev shell** for each mini app's critical flows.
- **Brownfield end-to-end tests** on the real host app (Detox or Maestro) for the journeys that cross native and React Native: deep link into a mini app, checkout from a mini app through native payments and back, logout while a surface is open, back handling on Android.
- **Compatibility matrix tests** in CI for federated remotes: each remote version against the oldest and newest supported host versions.
- **Performance tests** on a low-end Android device in CI: time to first React Native frame, memory after opening every mini app once.

### Migration path

1. **Prove it on one surface**: a self-contained, medium-traffic screen (loyalty hub) owned by a willing team. Measure first-open time, memory, crash rate and development speed against a comparable native feature.
2. **Build the platform pieces just in time**: runtime host, host SDK with five capabilities, design system primitives, the dev shell, CI and observability. Do not build federation yet.
3. **Add verticals as compiled-in mini apps** on the native train, with whole-bundle OTA for fixes.
4. **Introduce federation** only when a team's cadence is blocked by the train, starting with one remote, the registry and code signing.
5. **Partners in web views** with the 4.7 compliance work (index, consent, age handling) done before the first partner launches.
6. **Keep native verticals native** unless there is a business reason to move them; the goal is a platform, not a rewrite.

### Team topology and ownership

| Team | Owns |
| --- | --- |
| Platform (React Native) | Runtime host integration, host SDK TS side, shared packages, Re.Pack and build tooling, registry, dev shell, upgrade cadence |
| Native platform | Native router, host SDK native implementations, packaging consumption, launch time |
| Design system | Tokens and components for native and React Native |
| Product teams | Their mini apps, tests, budgets, dashboards and on-call |
| Security | Code signing keys, review of host SDK capabilities, partner bridge |
| Release | Native trains, OTA and remote rollout tooling |

React Native upgrades are a platform team responsibility done for everyone, on the supported cadence (the latest three minors are supported, a new minor roughly every two months), because one runtime means one React Native version for every mini app.

### Trade-offs to state

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Runtime count | One shared runtime | One per mini app | Memory, startup, shared framework code |
| Navigation | Native shell owns root, React Navigation inside surfaces | React Native owns everything | Brownfield coexistence, native teams keep their app |
| Mini app delivery | Compiled-in by default, federation by exception | Federate everything | Federation adds compatibility, tooling and policy cost |
| Bundler | Metro for compiled-in, Re.Pack where federating | Experimental Metro federation | Re.Pack federation is the mature path today |
| Packaging | Isolated XCFramework and AAR | Integrated in native repos | Native teams do not need the JS toolchain |
| Partners | Web views with a capability bridge | Partners in the shared runtime | Untrusted code needs real isolation and 4.7 compliance |
| Logout | Reload the runtime | Rely on each mini app to clear state | Guarantees no leaked user data |

### What a senior answer adds

- The two hard boundaries: **JS can be delivered at runtime, native code cannot**, and **one realm means no isolation**.
- **Navigation ownership** stated precisely, including back handling on both platforms.
- The **host SDK as a versioned public API**, with capabilities, attribution and least privilege.
- **Federation as an exception with a cost**, with the compatibility manifest, signed chunks, cached fallbacks and a registry that serves compatible versions.
- **Store policy** named specifically: 2.5.2 for downloaded code and 4.7 for mini apps, with what each requires.
- **Organisation**: who owns upgrades, budgets, the registry and on-call, and a migration path that proves value before building platform pieces.

## Code examples

### iOS: one runtime host shared by every surface

```swift
// RuntimeHost.swift: owned by the app for its whole lifetime.
import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

final class BrownfieldReactDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func bundleURL() -> URL? {
    #if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}

@MainActor
final class ReactRuntimeHost {
  static let shared = ReactRuntimeHost()

  // Both held strongly: without the factory every surface loses its runtime,
  // and the factory keeps only a weak reference to its delegate.
  private var factory: RCTReactNativeFactory?
  private var delegate: BrownfieldReactDelegate?

  private func ensureFactory() -> RCTReactNativeFactory {
    if let factory { return factory }
    let delegate = BrownfieldReactDelegate()
    delegate.dependencyProvider = RCTAppDependencyProvider()
    let factory = RCTReactNativeFactory(delegate: delegate)
    self.delegate = delegate
    self.factory = factory
    return factory
  }

  /// Creates a surface for a registered component. All surfaces share one runtime.
  func makeViewController(surface: String, route: [String: Any]) -> UIViewController {
    let root = ensureFactory().rootViewFactory.view(
      withModuleName: surface,
      initialProperties: ["route": route, "hostSdkVersion": HostSDK.version]
    )
    let controller = UIViewController()
    controller.view = root
    return controller
  }

  /// Called on logout after native session state is cleared: dropping the factory discards
  /// the JS runtime, so no mini app can keep user data in module-level state.
  func reset() {
    factory = nil
    delegate = nil
  }
}
```

> [!NOTE]
> Prewarming is measured, not assumed. The runtime starts when the first surface is created, unless you start it earlier: the iOS root view factory has a helper that initialises the React host without creating a view, and Android has `reactHost.start()`. Call them after the home screen's first frame on capable devices. Gate it with a remote flag and compare first-open time and memory between the two arms before enabling it everywhere.

### Android: a surface activity with initial properties

```kotlin
// MiniAppActivity.kt: one activity class hosts any registered surface.
import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate

class MiniAppActivity : ReactActivity() {

    // ReactActivity calls this from its constructor, when `intent` is still null,
    // so the delegate reads the surface name later, in its own getter.
    override fun createReactActivityDelegate(): ReactActivityDelegate =
        object : ReactActivityDelegate(this, null) {
            override fun getMainComponentName(): String =
                intent.getStringExtra(EXTRA_SURFACE) ?: error("Missing surface name")

            // Initial properties: the route the mini app should show first.
            override fun getLaunchOptions(): Bundle = Bundle().apply {
                putBundle("route", intent.getBundleExtra(EXTRA_ROUTE) ?: Bundle())
                putString("hostSdkVersion", HostSdk.VERSION)
            }
        }

    companion object {
        private const val EXTRA_SURFACE = "surface"
        private const val EXTRA_ROUTE = "route"

        fun intent(context: Context, surface: String, route: Bundle): Intent =
            Intent(context, MiniAppActivity::class.java)
                .putExtra(EXTRA_SURFACE, surface)
                .putExtra(EXTRA_ROUTE, route)
    }
}
```

The `ReactHost` lives in the `Application` (as `ReactApplication.reactHost`), so every `MiniAppActivity` shares the same runtime. The native router builds the intent from a deep link or a host SDK `navigate` call.

### JS entry: registering surfaces with per-mini-app boundaries

```tsx
// host-entry/index.tsx
import { AppRegistry } from 'react-native';
import { lazy, type ComponentType } from 'react';
import { MiniAppRoot } from './MiniAppRoot';

type SurfaceProps = { route: Record<string, unknown>; hostSdkVersion: string };

// Compiled-in mini apps are lazy so each surface only evaluates its own code.
const surfaces: Record<string, { miniAppId: string; load: () => Promise<{ default: ComponentType<SurfaceProps> }> }> = {
  GroceriesHome: { miniAppId: 'groceries', load: () => import('@super/groceries') },
  TravelSearch: { miniAppId: 'travel', load: () => import('@super/travel') },
  // Federated: the module's default export is a loader function, so call it to get the component.
  LoyaltyHub: { miniAppId: 'loyalty', load: () => import('./remotes/loadLoyalty').then((m) => m.default()) },
};

for (const [name, { miniAppId, load }] of Object.entries(surfaces)) {
  // lazy() remembers a rejection: retrying a failed remote needs a new lazy() or a runtime reload.
  const Screen = lazy(load);
  AppRegistry.registerComponent(name, () => (props: SurfaceProps) => (
    <MiniAppRoot miniAppId={miniAppId}>
      <Screen {...props} />
    </MiniAppRoot>
  ));
}
```

```tsx
// host-entry/MiniAppRoot.tsx
import { Component, Suspense, useMemo, type ReactNode } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { createHostSdk, HostSdkContext } from '@super/host-sdk';

// Error boundaries are still class components in React 19.
class MiniAppBoundary extends Component<{ miniAppId: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    // Attribute the error to the mini app so it reaches the owning team's dashboard.
    reportError(error, { miniAppId: this.props.miniAppId });
  }

  render() {
    if (this.state.failed) {
      return (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text>This section is unavailable right now.</Text>
        </View>
      );
    }
    return this.props.children;
  }
}

export function MiniAppRoot({ miniAppId, children }: { miniAppId: string; children: ReactNode }) {
  // One SDK instance per mini app: every call is attributed and capability-checked natively.
  const sdk = useMemo(() => createHostSdk(miniAppId), [miniAppId]);
  return (
    <HostSdkContext value={sdk}>
      <MiniAppBoundary miniAppId={miniAppId}>
        <Suspense fallback={<ActivityIndicator style={{ flex: 1 }} />}>{children}</Suspense>
      </MiniAppBoundary>
    </HostSdkContext>
  );
}

declare function reportError(error: Error, tags: Record<string, string>): void;
```

### The host SDK native module spec

```typescript
// host-sdk/src/NativeHostSdk.ts
// Implemented by the native host in Swift and Kotlin. Codegen keeps both sides in step.
import type { TurboModule, CodegenTypes } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type CheckoutRequest = {
  miniAppId: string;
  orderId: string;
  amountMinor: string; // integer minor units as a string
  currency: string;
};

export type CheckoutResult = {
  status: string; // 'paid' | 'pending' (outcome unknown, ask the server) | 'cancelled' | 'failed'
  paymentId?: string;
};

export type SessionEvent = { signedIn: boolean; userId?: string };

export interface Spec extends TurboModule {
  getConstants(): { hostSdkVersion: string; capabilities: string[] };
  getAccessToken(miniAppId: string, audience: string): Promise<string>; // short-lived, scoped
  navigate(miniAppId: string, routeJson: string): void;
  close(miniAppId: string, resultJson: string | null): void;
  checkout(request: CheckoutRequest): Promise<CheckoutResult>;
  track(miniAppId: string, name: string, propertiesJson: string): void;
  setNativeBackEnabled(enabled: boolean): void; // iOS pop gesture and Android back delegation

  readonly onSessionChanged: CodegenTypes.EventEmitter<SessionEvent>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeHostSdk');
```

```typescript
// host-sdk/src/createHostSdk.ts
import Native, { type CheckoutResult } from './NativeHostSdk';

export function createHostSdk(miniAppId: string) {
  const { hostSdkVersion, capabilities } = Native.getConstants();
  const caps = new Set(capabilities);
  return {
    hostSdkVersion,
    // Feature detection, never version sniffing.
    has: (capability: string) => caps.has(capability),
    accessToken: (audience: string) => Native.getAccessToken(miniAppId, audience),
    navigate: (route: { path: string; params?: Record<string, unknown> }) =>
      Native.navigate(miniAppId, JSON.stringify(route)),
    close: (result?: unknown) => Native.close(miniAppId, result === undefined ? null : JSON.stringify(result)),
    checkout: (orderId: string, amountMinor: string, currency: string): Promise<CheckoutResult> =>
      Native.checkout({ miniAppId, orderId, amountMinor, currency }),
    track: (name: string, properties: Record<string, unknown> = {}) =>
      Native.track(miniAppId, name, JSON.stringify(properties)),
    onSessionChanged: Native.onSessionChanged,
  };
}

export type HostSdk = ReturnType<typeof createHostSdk>;
```

### Federation configuration with Re.Pack

```javascript
// host/rspack.config.mjs (excerpt): the rest comes from the Re.Pack template.
import * as Repack from '@callstack/repack';

const shared = {
  // Provided once by the host. Remotes must use these copies, never their own.
  react: { singleton: true, eager: true, requiredVersion: '19.3.1' },
  'react-native': { singleton: true, eager: true, requiredVersion: '0.89.1' },
  '@react-navigation/native': { singleton: true, eager: true, requiredVersion: '^7.0.0' },
  '@super/host-sdk': { singleton: true, eager: true, requiredVersion: '^7.2.0' },
  '@super/design-system': { singleton: true, eager: true, requiredVersion: '^12.0.0' },
};

export default (env) => ({
  // ...context, entry, resolve and module rules from the Re.Pack template
  plugins: [
    new Repack.RepackPlugin(),
    new Repack.plugins.ModuleFederationPluginV2({
      name: 'host',
      remotes: {}, // registered at runtime from the registry manifest
      shared,
      dts: false,
    }),
  ],
});
```

```javascript
// loyalty/rspack.config.mjs (excerpt): a federated mini app.
import * as Repack from '@callstack/repack';

export default (env) => ({
  // ...template configuration
  plugins: [
    new Repack.RepackPlugin(),
    new Repack.plugins.ModuleFederationPluginV2({
      name: 'loyalty',
      filename: 'loyalty.container.js.bundle',
      exposes: { './LoyaltyHub': './src/LoyaltyHub' },
      // Same shared declarations, but not eager: the host provides them.
      shared: {
        react: { singleton: true, eager: false, requiredVersion: '19.3.1' },
        'react-native': { singleton: true, eager: false, requiredVersion: '0.89.1' },
        '@react-navigation/native': { singleton: true, eager: false, requiredVersion: '^7.0.0' },
        '@super/host-sdk': { singleton: true, eager: false, requiredVersion: '^7.2.0' },
        '@super/design-system': { singleton: true, eager: false, requiredVersion: '^12.0.0' },
      },
      dts: false,
    }),
    // Signs every chunk; the app verifies with the embedded public key.
    new Repack.plugins.CodeSigningPlugin({
      enabled: env.mode === 'production',
      privateKeyPath: process.env.REPACK_SIGNING_KEY_PATH,
    }),
  ],
});
```

```typescript
// host-entry/remotes/loadLoyalty.ts
import { ScriptManager, Script } from '@callstack/repack/client';
import { registerRemotes, loadRemote } from '@module-federation/runtime';
import type { ComponentType } from 'react';
import { fetchCompatibleManifest } from './registry';

// Production: refuse any chunk whose signature does not verify against RepackPublicKey.
ScriptManager.shared.addResolver(async (scriptId, caller) => {
  // The container is requested by the remote's own name, its chunks with the remote as caller.
  const isContainer = remoteBaseUrls.has(scriptId);
  const base = remoteBaseUrls.get(isContainer ? scriptId : (caller ?? ''));
  if (!base) return undefined; // another resolver may take it, but then that one must verify too
  return {
    // getRemoteURL appends the chunk extension; the container has its own file name.
    url: isContainer ? `${base}/${scriptId}.container.js.bundle` : Script.getRemoteURL(`${base}/${scriptId}`),
    verifyScriptSignature: __DEV__ ? 'off' : 'strict',
  };
});

const remoteBaseUrls = new Map<string, string>();

export default async function loadLoyalty() {
  const manifest = await fetchCompatibleManifest('loyalty'); // newest version compatible with this host
  remoteBaseUrls.set('loyalty', manifest.baseUrl);
  registerRemotes([{ name: 'loyalty', entry: `${manifest.baseUrl}/loyalty.container.js.bundle` }]);
  const module = await loadRemote<{ default: ComponentType<any> }>('loyalty/LoyaltyHub');
  if (!module) throw new Error('Loyalty remote did not load'); // caught by the mini app boundary
  return module;
}
```

> [!WARNING]
> Treat the Re.Pack snippets as the shape, not copy-paste configuration: plugin options, the way the Module Federation runtime routes script loading through `ScriptManager`, and resolver details change between Re.Pack minor versions. Start from the Re.Pack template and super app example for your exact version, and verify code signing end to end with a deliberately tampered chunk before launch.

### Choosing a compatible remote version

```typescript
// registry/selectVersion.ts: runs on the server; also unit-tested in the client repo.
interface RemoteVersion {
  version: string;
  reactNativeMinor: string; // '0.89'
  hostSdkRange: { min: number[]; maxExclusive: number[] }; // e.g. [7, 2] up to [8, 0]
  requiredCapabilities: string[];
  rolloutPercent: number;
  killed: boolean;
}

interface HostInfo {
  reactNativeMinor: string;
  hostSdk: number[]; // [7, 3, 1]
  capabilities: Set<string>;
  bucket: number; // stable 0 to 99 per install, for staged rollout
}

const compare = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

export function selectVersion(versions: RemoteVersion[], host: HostInfo): RemoteVersion | null {
  return (
    versions
      .filter((v) => !v.killed)
      .filter((v) => v.reactNativeMinor === host.reactNativeMinor) // bytecode and shared modules must match
      .filter((v) => compare(host.hostSdk, v.hostSdkRange.min) >= 0 && compare(host.hostSdk, v.hostSdkRange.maxExclusive) < 0)
      .filter((v) => v.requiredCapabilities.every((c) => host.capabilities.has(c)))
      .filter((v) => host.bucket < v.rolloutPercent)
      // Newest compatible first; versions are semver strings.
      .toSorted((a, b) => compare(b.version.split('.').map(Number), a.version.split('.').map(Number)))[0] ?? null
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Creating a new `RCTReactNativeFactory` or React host per screen.** Every one starts its own JS runtime: more memory, a cold start on every open, and state that cannot be shared. Own one runtime for the session.

> [!TRAP]
> **Assuming a downloaded mini app can add a native module.** It cannot. Native code ships in the binary. Plan native capabilities into the host on the train, behind capability flags.

> [!TRAP]
> **Bundling React twice.** A remote that does not declare React as a shared singleton brings its own copy and fails with invalid hook calls or broken contexts. Declare shared singletons and check built remotes in CI.

> [!TRAP]
> **Treating first-party mini apps in one runtime as isolated.** They share a realm. Isolation for untrusted code means a web view or another process, not a separate JS package.

> [!WARNING]
> **Federating everything on day one.** Each remote adds a compatibility matrix, a pipeline, signing, a registry entry and on-call. Most mini apps are better compiled in and released on the train.

> [!WARNING]
> **Partner mini apps without 4.7 compliance.** Exposing native APIs, sharing data without per-instance consent or missing the index of mini apps are reasons for rejection.

Other common misses:

- React Native on the native launch path, regressing app launch for every user.
- No plan for the iOS pop gesture conflicting with the mini app's inner stack.
- Logout clearing native state but leaving user data in a mini app's module-level cache.
- No source maps for remote versions, making federated crashes unreadable.
- React Native upgrades left to each team, which is impossible with one shared runtime.

## Interview questions

### Q1. How do you embed React Native in an existing native app?

The native app creates and owns the React Native runtime: on iOS an `RCTReactNativeFactory` with a delegate that supplies the bundle URL, on Android a `ReactHost` exposed by the `Application`. Since 0.82 that runtime is always the New Architecture, bridgeless in 0.89. React Native screens are surfaces, root views for components registered with `AppRegistry.registerComponent`, created with `view(withModuleName:initialProperties:)` on iOS or a `ReactActivity` or fragment with a component name on Android. Initial properties pass the route. Communication goes through Turbo Native Modules that the host implements, plus typed events. Packaging is either integrated, where native projects consume React Native from the JS repo, or isolated, where the React Native part is built into an XCFramework and AAR and consumed like any native library, which is what I prefer when native and React Native teams are separate. Expo's brownfield tooling and Callstack's brownfield library both support the isolated approach.

### Q2. One React Native runtime for all mini apps, or one per mini app?

One shared runtime by default. Each runtime has its own Hermes heap and initialisation, so several at once cost real memory and slow every first open, and on low-RAM Android devices they increase the chance the OS kills the app. One runtime also means one copy of React, navigation and the design system. The cost is that all mini apps share one JS realm and one JS thread, so there is no isolation: a global patch, a leak or a long task in one affects all. I manage that with ownership, lint rules against globals, per-mini-app error boundaries, long-task monitoring attributed to the active mini app, and kill switches. Untrusted partner code never runs in that realm; it goes into a web view. Separate runtimes are an exception for a specific isolation need, and I would measure their cost before agreeing.

### Q3. Who owns navigation in a brownfield app, and how do deep links and the back button work?

The native shell owns the root: tabs or home, the native stack and modals. Each React Native surface is pushed as a native screen, and inside it React Navigation's native stack handles the mini app's own screens, one navigation container per surface. Crossing a boundary always goes through the host router via the SDK: the mini app asks for a route, and the host decides whether it is native or another surface, so mini apps never know the destination's technology. Deep links are parsed by the native router; routes owned by a mini app open its surface with the route in initial properties, and the mini app's linking config picks the screen. For back, Android's hardware back goes to React Navigation first and to the host when the inner stack is at its root; on iOS the container's interactive pop gesture is disabled while the inner stack is deeper than one, otherwise a swipe pops the whole mini app.

### Q4. How do native and JavaScript communicate, and how do you keep that contract stable across many teams?

Through one host SDK: a TypeScript package backed by Turbo Native Modules implemented in the host, with a Codegen spec so Swift, Kotlin and TypeScript cannot drift. It exposes session, navigation, checkout, analytics, flags, permissions and platform info, with promises for results and typed events for things like session changes. I treat it as a public API: semantic versioning, additive changes by default, deprecations held for at least two native trains, and capability flags so a mini app can feature-detect rather than parse versions, which matters when federated mini apps ship between trains. Each mini app gets its own SDK instance created with its ID, so every call is attributed and capability-checked in native code. And mini apps are forbidden from importing native modules directly, enforced by lint and a dependency check in CI.

### Q5. How does Module Federation work in React Native, and when would you use it?

Module Federation lets separately built bundles share code at runtime. With Re.Pack 5, which replaces Metro with Rspack, the host is built with a federation plugin that declares shared dependencies, React, React Native, navigation, the design system and the host SDK, as singletons it provides eagerly. Each mini app is built as a remote container that exposes an entry component and declares the same shared dependencies as non-eager, so at runtime it uses the host's copies. The host registers the remote from a registry manifest, the script loader downloads Hermes bytecode chunks from a CDN, verifies their signatures, evaluates the container and renders the exposed component inside an error boundary. I use it only for mini apps that need an independent release cadence, because each remote brings a compatibility matrix, its own pipeline, signing and registry operations. Metro also has an experimental federation plugin, which I would prototype with but not build a platform on yet.

### Q6. Why must React and React Native be shared singletons, and what breaks if they are not?

Because they hold module-level state that every component relies on. If a remote bundles its own React, its components call hooks on a different React instance from the renderer, which throws invalid hook call errors. Two copies of React Navigation create contexts that do not see each other, so `useNavigation` fails across the boundary. Two copies of a library that registers native components or Turbo Module bindings fail at registration or behave inconsistently. A duplicated design system means two theme contexts. So these packages are declared shared singletons with `requiredVersion` ranges, provided eagerly by the host, and CI inspects each built remote to make sure it does not contain its own copy.

### Q7. A team's federated mini app needs a barcode scanner. Can they ship it without a store release?

Not the native part. A remote can deliver JavaScript and assets, never Swift, Kotlin or C++. The scanner's native module has to be added to the host binary on a native train, exposed as a capability, say `camera.barcode`, and documented in the host SDK. The mini app version that uses it declares that capability and the minimum host SDK in its manifest, and the registry only serves that version to hosts that have it; older hosts keep receiving the previous compatible version, or the mini app hides the feature when `has('camera.barcode')` is false. That is the native code boundary, and planning native capabilities a train or two ahead is part of running a mini app platform.

### Q8. What do the App Store and Google Play allow for downloaded JavaScript mini apps?

Apple's guideline 2.5.2 says apps may not download code that introduces or changes features or functionality, while the Developer Program License Agreement, section 3.3.1(B), allows interpreted code that keeps the app's primary purpose. That is why OTA in React Native is used for fixes and content, and new features normally ship in a reviewed binary behind a flag. Guideline 4.7 explicitly covers HTML5 and JavaScript mini apps and games offered in an app but not embedded in it: the host is responsible for them, may not extend or expose native platform APIs to them without Apple's permission, must get explicit user consent each time it shares data or privacy permissions with an individual mini app, must provide an index of them with universal links, and must handle age restrictions. Google Play also restricts downloading executable code from outside Play; JavaScript in an interpreter or web view is the commonly accepted case, native code is not, and I would check the current policy wording before launch. Governance follows: platform review of every federated release for policy, and partners only in web views with consent flows.

### Q9. How do you isolate mini apps from each other?

It depends on trust. First-party mini apps in the shared runtime are not technically isolated; they share a realm and could read globals or call native modules directly. So isolation there is organisational and enforced by tooling: CODEOWNERS, lint rules against globals and direct native module imports, the host SDK's per-mini-app capability checks in native code, error boundaries, performance budgets and kill switches. Third-party partners get real isolation: a web view with its own origin and process, a bridge that exposes an allow-list of capabilities per partner, user consent before any data or permission is shared, and validation of every message. Remotes are code signed and verified on device, so even a compromised CDN cannot inject code into the trusted realm.

### Q10. How do you keep React Native from hurting launch time and memory in the native app?

Nothing React Native runs on the native launch path: no runtime creation in `application(_:didFinishLaunchingWithOptions:)` or `Application.onCreate` beyond cheap setup. After the native home renders its first frame, capable devices prewarm the runtime at low priority, so the first React Native screen opens warm; low-RAM devices skip prewarming and accept a slower first open. Prewarming is a remote flag, and I compare first-open time, memory and low-memory kill rates between the two arms. One runtime is kept for the session rather than recreated per screen. Mini apps have bundle budgets and are lazy so a surface evaluates only its own code. On memory warnings, mini apps release caches, not the runtime. Launch time, time to first React Native frame and memory at surface open are dashboard metrics per mini app.

### Q11. What is wrong with this iOS code in a brownfield app with many React Native screens?

```swift
final class ProductViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let delegate = BrownfieldReactDelegate()
    delegate.dependencyProvider = RCTAppDependencyProvider()
    let factory = RCTReactNativeFactory(delegate: delegate)
    view = factory.rootViewFactory.view(withModuleName: "ProductDetail",
                                        initialProperties: ["product": product])
  }
}
```

Two problems. First, each screen creates its own factory, and therefore its own React Native runtime, so every open is a cold start with its own memory and no shared state with other surfaces. Second, the factory and its delegate are held only by local variables, so they can be deallocated when `viewDidLoad` returns, and the surface loses its runtime or its bundle URL (the factory references its delegate weakly). The fix is a runtime host object owned by the app for the session, holding the factory and the delegate in properties and creating surfaces from it. I would also check `product`: initial properties must be serialisable dictionaries, strings and numbers, so passing a model object would fail; pass an ID and let the mini app fetch the data.

### Q12. How do you version and roll out mini apps when hosts on users' phones are many versions apart?

With an explicit compatibility manifest and a registry that selects. Each remote version declares the React Native minor it was built for, because Hermes bytecode and shared modules must match, a host SDK version range, the capabilities it needs and the shared dependency versions it expects. The registry, given the host's React Native version, SDK version, capabilities and rollout bucket, returns the newest compatible, non-killed version in the rollout percentage. Old binaries keep getting the last version they can run. Rollouts are staged by percentage, market and host version, with automatic rollback on error-rate thresholds, and each mini app has a kill switch the native shell honours. CI tests each remote against the oldest and newest supported hosts.

### Q13. How do you upgrade React Native across 12 teams sharing one runtime?

The platform team owns it, because one runtime means one version for everyone. We stay on a supported minor (the latest three are supported, with a new one roughly every two months) and upgrade on a regular cadence rather than in big jumps. The work happens in the monorepo on a branch: bump React Native and aligned libraries, fix the host entry and the host SDK native side, run every mini app's tests and the brownfield end-to-end suite, and test on low-end devices. Native host teams consume the new XCFramework and AAR on a train. For federated remotes, the registry keys versions by React Native minor, so remotes are rebuilt for the new version and served only to hosts that have it, while old hosts keep the previous builds. Libraries that block the upgrade are tracked as risks months ahead, which is also a reason to keep the shared dependency list short.

### Q14. A crash spike appears after a release. How do you know which mini app caused it?

Attribution is designed in. Each mini app renders inside its own error boundary that tags JS errors with the mini app ID and version. The host SDK instance is per mini app, so errors from SDK calls are tagged too. When a surface appears, the native side records a breadcrumb with the mini app ID, so native crashes with React Native frames can be attributed to the active surface. Source maps for every remote version and the embedded bundle are uploaded at build time, so stacks are readable. Dashboards and alerts are per team, segmented by host version, OTA or remote version. With that, a spike becomes "loyalty 4.12.0 on hosts with SDK 7.2", which the loyalty team owns and can roll back through the registry without a store release.

### Q15. How do you handle logout and account switching across native and React Native?

The native app is the source of truth for the session. On logout it first closes all React Native surfaces, clears its own session and keychain items, then resets the React Native runtime: on iOS by dropping the factory and creating a new one on next use, on Android by reloading the `ReactHost`. Reloading the runtime guarantees that no mini app's module-level cache, query cache or store keeps user data, which is safer than trusting twelve teams to clear their state correctly. Mini apps also listen to `onSessionChanged` for cleanup that must happen outside JS memory, such as files on disk. An end-to-end test logs in as one user, opens every mini app, logs out, logs in as another and asserts nothing from the first user is visible.

### Q16. Re.Pack or Metro for this platform?

Metro for everything that is compiled into the bundle, because it is the default toolchain, works with Expo and every library assumes it. Re.Pack where we federate, because Re.Pack 5 with Rspack and Module Federation 2 is the mature path for runtime-loaded remotes in React Native, with code signing of chunks built in. The cost is a second bundler to maintain and some tools that assume Metro, such as Expo Router and parts of the Expo CLI, so if the organisation is all-in on Expo I would delay federation and use compiled-in mini apps with whole-bundle OTA. Metro's own federation plugin exists but was documented as experimental in December 2026, so I would prototype it and revisit when it stabilises, since one bundler would simplify the platform.

### Q17. How would you start this migration, and how do you know it is working?

Start small with one self-contained, medium-traffic screen owned by a willing team, such as a loyalty hub. Before writing code, define success metrics: time to first React Native frame cold and warm, memory, crash-free rate, app size added, and team delivery speed compared with a similar native feature. Build platform pieces just in time: runtime host, a host SDK with a handful of capabilities, design system primitives, the dev shell and observability. Only after that ships and the metrics hold do we add more verticals as compiled-in mini apps, then federation for a team that is genuinely blocked by the train, then partners in web views. Report the metrics each quarter. If the metrics do not hold, for example memory on low-end devices, we fix that before scaling, because problems multiply with every team that joins.

### Q18. Where does shared state that both native and React Native show, like a cart badge or wallet balance, live?

In one owner, and usually that is native, because native screens already show it and native services already fetch it. The React Native side reads it through the host SDK and subscribes to change events, and writes through SDK commands, so there is one source of truth. If a React Native mini app owns the data, for example a groceries cart, then native reads it through an event the mini app publishes via the host, or better, both read it from the server and the client only caches. What I avoid is two caches, one in native and one in a JS store, each updated independently: they drift, and the badge shows a different count from the cart.

### Q19. How do partner mini apps work in your design?

Partners build web apps that the host loads in a web view container with a narrow JavaScript bridge. The bridge exposes an allow-list of capabilities per partner, such as getting a scoped token after consent or opening native checkout, and nothing else. Data and permissions are shared only after explicit user consent each time, as guideline 4.7.3 requires, and exposing a native platform API to partner code needs Apple's permission first (4.7.2). We maintain an index of partner mini apps with universal links, handle age ratings, and apply content reporting and blocking rules. Partner digital goods follow in-app purchase rules. Partners are monitored like internal mini apps, with load failures and errors attributed and a kill switch per partner. Running them in the shared React Native runtime would give untrusted code access to our realm, which is the one thing this design never allows.

## Problem solving

### Problem 1: Decide which surfaces to prewarm

You have telemetry per device class: RAM, how often users open each mini app in their first minute, and time to first React Native frame cold versus warm. Write the decision rule for prewarming.

#### Solution

```typescript
interface DeviceProfile {
  totalRamMb: number;
  lowRamFlag: boolean; // Android ActivityManager.isLowRamDevice, iOS false
}

interface Usage {
  probabilityOpenRnInFirstMinute: number; // from telemetry for this user segment
  coldMs: number;
  warmMs: number;
}

export function shouldPrewarm(device: DeviceProfile, usage: Usage, flags: { prewarmEnabled: boolean }) {
  if (!flags.prewarmEnabled) return false; // remote control for the experiment and incidents
  if (device.lowRamFlag || device.totalRamMb < 3_000) return false; // protect low-memory devices
  // Expected saving per session must justify the memory held by an idle runtime.
  const expectedSavingMs = usage.probabilityOpenRnInFirstMinute * (usage.coldMs - usage.warmMs);
  return expectedSavingMs > 150;
}
```

Run it after the native home's first frame, at low priority. Validate with an experiment comparing first-open time, memory and low-memory kill rate, because prewarming that causes more background kills makes the next launch cold for everyone.

### Problem 2: Enforce mini app boundaries in CI

Mini apps must not import each other or native modules directly. Sketch the check.

#### Solution

```typescript
// tools/check-boundaries.ts: runs in CI over the workspace dependency graph.
interface Pkg {
  name: string;
  kind: 'mini-app' | 'platform' | 'host-sdk' | 'design-system';
  dependencies: string[];
}

const FORBIDDEN_FOR_MINI_APPS = [/^react-native-(?!svg$)/, /^@react-native-/, /^expo-/]; // mostly native-backed; svg is on the reviewed allow-list

export function checkBoundaries(pkgs: Pkg[]): string[] {
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const errors: string[] = [];
  for (const p of pkgs.filter((x) => x.kind === 'mini-app')) {
    for (const dep of p.dependencies) {
      const target = byName.get(dep);
      if (target?.kind === 'mini-app') errors.push(`${p.name} imports mini app ${dep}: go through the host`);
      if (FORBIDDEN_FOR_MINI_APPS.some((re) => re.test(dep))) {
        errors.push(`${p.name} depends on native-backed ${dep}: request a host SDK capability`);
      }
    }
  }
  return errors;
}
```

Pair it with an ESLint `no-restricted-imports` rule for `TurboModuleRegistry` and `NativeModules` inside mini app packages, and with a check on built remotes that fails if they contain their own copy of a shared singleton. The allow-list of native-backed libraries mini apps may use (because the host bundles them) is owned by the platform team.

### Problem 3: Plan the fallback when a remote cannot load

Write the loading policy for a federated mini app tile: what to try, in what order, and what the user sees.

#### Solution

1. **Kill switch on?** Hide the tile. Done.
2. **Registry reachable?** Fetch the compatible version. If unreachable, use the last known compatible version from the on-disk cache.
3. **Chunks cached for that version?** Load from disk and verify signatures. Otherwise download with a timeout (for example 8 seconds on cellular), verify, cache.
4. **Download or verification failed?** Fall back to the previous cached compatible version, if any, and report.
5. **Nothing usable?** Show a native "temporarily unavailable" state on tap, keep the tile visible only if the failure looks transient (offline), and retry when connectivity returns.
6. **Evaluation or render throws?** The mini app's error boundary shows the fallback, reports with the version, and the registry's error-rate threshold may roll the version back for everyone.

The principle: **a remote failure is a degraded tile, never a crashed host**, and every step is observable so the owning team sees it before users report it.

## Recap

- Two halves: brownfield embedding and a mini app platform; name both early.
- Native shell owns startup, root navigation, identity and native modules; one shared React Native runtime hosts many surfaces.
- One navigation container per surface; cross-boundary navigation and deep links go through the native router; handle back on both platforms.
- The host SDK is a versioned public API on Turbo Native Modules, with capabilities, attribution and least privilege.
- Compile mini apps in by default; federate with Re.Pack and Module Federation only for independent cadence; Metro federation is still experimental.
- Shared singletons for React, React Native, navigation, design system and SDK; remotes cannot bring native code.
- Compatibility manifests and a registry that serves the newest compatible version; signed chunks, cached fallbacks, kill switches.
- Store policy: 2.5.2 for downloaded code, 4.7 for mini apps; partners in web views with consent.
- Prewarm after first frame on capable devices, keep one runtime per session, reload it on logout.
- Platform team owns upgrades, budgets, registry and tooling; migrate with one measured surface first.
