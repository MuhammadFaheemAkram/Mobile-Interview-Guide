---
title: "Design a Modular Super App Platform for 100+ Engineers"
summary: How to structure an iOS app built by many teams with several mini-apps (rides, food, payments) using SPM interface modules, a design system package, cross-module navigation and deep links, dependency injection at scale, flags and remote config, build times and CI, release trains, ownership, size and launch budgets, server-driven UI, and a path from a monolith.
level: senior
tags: [system-design, modularisation, spm, architecture, dependency-injection, deep-links, ci, release-train, super-app]
checked: 2026-12-23
---

## Overview

> "You join as a lead on an iOS app that will become a super app: rides, food delivery, groceries and a payments wallet in one binary, each run by its own product team. Today about 40 engineers work in one Xcode project; within a year there will be over 100 across 15 teams. Builds take 20 minutes, merges conflict daily, a bug in food delivery broke the checkout last month, and launch time keeps creeping up. Design the platform that lets these teams ship independently in one app."

This is a different kind of system design question. There is no single user journey to trace; the "system" is the **codebase, the build, the release process and the organisation**. Interviewers ask it for staff and lead roles because it tests whether you can turn Conway's law into an architecture: boundaries that let teams work in parallel without breaking each other, and the tooling and rules that keep those boundaries real after you leave the room.

The core idea to state early: **each mini-app is a set of modules owned by one team, talking to the rest of the app only through small interface modules. A thin app shell composes them at a single composition root. Shared concerns (design system, networking, navigation, flags, analytics) are platform modules owned by a platform team. Tooling enforces the dependency rules, and the release process is a train that no single team can block.**

A senior answer also states what this costs: more modules mean more build configuration, more indirection, slower first-time builds if done badly, and a platform team to staff. Modularisation is a means to team autonomy and build speed, not a goal.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| One binary or several apps sharing code? | A super app shares login, wallet and navigation; separate apps avoid coupling but split users | One binary with mini-apps, plus a driver app reusing platform modules |
| Are mini-apps native, web or mixed? | Web or JS mini-apps allow out-of-band updates but raise review, performance and security questions | Native Swift first; web views for some partner content |
| Team structure? | Module ownership follows teams | 12 feature teams, 1 platform team, 1 design system team, 1 release and developer-experience team |
| Monorepo or many repositories? | Polyrepo slows cross-cutting changes and version alignment | Monorepo with local Swift packages |
| Release frequency? | Weekly trains need strong automation and flags | Weekly release train, hotfixes by exception |
| Current state? | Migration plan depends on it | One large app target with some CocoaPods, partial SwiftUI |
| Minimum iOS? | Affects SwiftUI navigation APIs and Observation | iOS 17 |

### Functional requirements (of the platform)

1. Teams can build, run and test their mini-app in isolation, with a demo app, in seconds rather than minutes.
2. Mini-apps can navigate to each other (rides to payments checkout) and be opened by deep links, universal links, push notifications and widgets.
3. Shared services: authentication and session, networking, analytics, feature flags and remote config, design system, localisation, persistence, logging and crash reporting.
4. Teams can roll out features independently through flags, with kill switches.
5. One weekly release containing all teams' changes, with clear ownership of regressions.
6. Some surfaces (home screen, promotions) can change without an app release.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Incremental build after a one-line change in a feature | under 30 s on a recent MacBook Pro |
| Clean build of the full app | under 10 minutes locally, much faster with a remote cache |
| PR validation (build plus affected tests) | p90 under 20 minutes |
| Launch time to first meaningful frame | p50 under 1 s, p90 under 2 s on a three-year-old iPhone, measured by MetricKit and Xcode Organizer |
| App download size | under 150 MB with a per-team budget |
| Crash-free sessions | 99.9 percent, with crashes attributed to owning teams |
| Independent rollouts | every user-facing change behind a flag or reversible server config |

### Scale estimates

- 120 engineers, 15 teams, around 1.5 million lines of Swift, 250 to 400 modules at maturity.
- 150 to 250 pull requests a day; each is pushed two or three times and built again in the merge queue, so CI runs roughly 450 to 1,000 validations a day. Without caching and affected-only testing, CI cost and queue time grow linearly with headcount; with them, they grow with change size.
- 4 mini-apps, each with 30 to 80 screens, each with its own entry points and deep links.
- Startup: each mini-app wants "just a little" initialisation at launch. Fifteen teams times 30 ms is 450 ms, which is why launch needs a budget and a mechanism, not good intentions.

### Out of scope

Backend architecture of each domain, the server-side BFFs, and product details of each mini-app.

### High-level architecture

```mermaid
flowchart TD
  subgraph SHELL["App shell target: thin"]
    CR["Composition root"]
    NAV["Root navigation and tab bar"]
  end
  subgraph FEATURES["Feature implementations, one team each"]
    RI["RidesFeature"]
    FO["FoodFeature"]
    GR["GroceriesFeature"]
    PA["PaymentsFeature"]
    HO["HomeFeature"]
  end
  subgraph INTERFACES["Interface modules: protocols, routes, value types"]
    RIi["RidesInterface"]
    FOi["FoodInterface"]
    PAi["PaymentsInterface"]
    AUi["AuthInterface"]
  end
  subgraph PLATFORM["Platform modules"]
    DS["DesignSystem"]
    RT["Routing"]
    NW["Networking"]
    FF["FeatureFlags"]
    AN["Analytics"]
    PS["Persistence"]
    LG["Logging"]
  end
  CR --> FEATURES
  CR --> PLATFORM
  RI --> RIi
  RI --> PAi
  FO --> FOi
  FO --> PAi
  PA --> PAi
  HO --> RIi
  HO --> FOi
  FEATURES --> PLATFORM
  INTERFACES --> RT
```

Dependency rules, which is what makes the picture work:

1. **Features depend on interfaces and platform modules, never on other features.** Rides talks to payments only through `PaymentsInterface`.
2. **Interface modules are tiny**: protocols, route enums, value types, no implementation, no heavy dependencies. Changing an implementation does not rebuild anyone else; changing an interface is a deliberate API change reviewed by both teams.
3. **Only the shell's composition root imports implementations**, wires concrete types to interfaces, and builds the dependency graph.
4. **Platform modules do not depend on features**, and lower platform layers do not depend on higher ones (Networking does not import DesignSystem).
5. **Each feature has a demo app target** that links the feature plus fakes for its interface dependencies, so a team can run its mini-app in seconds without building the rest.

### Module breakdown and layering

| Layer | Examples | Owner | Rules |
| --- | --- | --- | --- |
| App shell | `SuperApp` target, composition root, root navigation | Platform team | No business logic; only wiring and app lifecycle |
| Feature implementation | `RidesFeature`, `RidesBooking`, `RidesTracking` | Rides team | Imports interfaces and platform only |
| Feature interface | `RidesInterface`, `PaymentsInterface` | Owning team, reviewed by consumers | Protocols, routes, models; no UIKit or SwiftUI views unless as type-erased entry points |
| Feature test support | `PaymentsTestSupport` | Owning team | Fakes and builders for the interface, used by consumers' tests |
| Platform | `Networking`, `Routing`, `FeatureFlags`, `Analytics`, `Persistence` | Platform team | Stable APIs, semantic versioning inside the monorepo, deprecation policy |
| Design system | `DesignSystem`, `DesignTokens`, `Icons` | Design system team | Tokens, components, accessibility, snapshot tests |
| Foundation utilities | `Utilities`, `Concurrency` | Platform team | Small, no third-party dependencies |

Splitting big features further (`RidesBooking`, `RidesTracking`, `RidesHistory`) is the team's choice; the platform's rule is only about boundaries between teams.

### Swift Package Manager as the module system

- **Local packages in the monorepo**, one package per team or per feature, referenced by path from the app project. SPM gives each module its own access control (`public` is the API, `package` (Swift 5.9+) for sharing inside a package without making it public), its own resources bundle, and its own test target.
- **Static linking by default.** SPM library products are linked statically unless declared dynamic, which avoids per-dylib launch cost. If you need dynamic frameworks for some reason (shared between an app and extensions to save size), Xcode 15+ **mergeable libraries** let you build dynamic for debug speed and merge them into the binary for release.
- **Generated projects at scale**: with hundreds of modules, hand-maintained Xcode project files become merge-conflict machines. Tools like Tuist or XcodeGen generate the project from a manifest; Bazel (with `rules_apple` and `rules_swift`) is the step beyond, giving hermetic builds and remote caching at the cost of a dedicated build team. Say which you would pick and why: SPM plus Tuist for 100 engineers, Bazel when CI cost or build times justify a team to run it.
- **Third-party dependencies** go through one platform-owned package that pins versions, so two teams cannot declare conflicting requirements for the same library (SPM allows only one version in the graph).

### Navigation and deep link routing across modules

Problems to solve: rides must open payments checkout without importing `PaymentsFeature`; a URL like `superapp://food/restaurant/123` or `https://superapp.example/food/r/123` must reach the food team's screen; push notifications and widgets use the same mechanism.

```mermaid
sequenceDiagram
  participant OS as iOS: universal link or push
  participant SH as App shell
  participant R as DeepLinkRouter
  participant F as FoodFeature registration
  participant N as NavigationStack
  OS->>SH: onOpenURL with URL
  SH->>R: resolve URL
  R->>F: matched pattern food restaurant id
  F-->>R: AppRoute with FoodRoute.restaurant 123
  R-->>SH: AppRoute
  SH->>N: switch to Food tab, append route
  N->>F: build destination view lazily
```

Design:

- **Each feature interface defines its route type**, for example `public enum FoodRoute: Hashable { case restaurant(id: String), order(id: String) }`. Other features can construct these values to navigate without importing the implementation.
- **Each feature registers** at startup (cheaply, see launch budget): URL patterns it owns, and a builder from its route type to a view. The registry stores closures, so nothing is constructed until a route is shown.
- **The shell owns the navigation containers** (tab bar, one `NavigationStack` per tab with a `NavigationPath` of type-erased routes) and decides presentation: push, sheet, full screen, or switching tabs.
- **Cross-feature flows that return a result** (rides asks payments for checkout and needs the outcome) use an interface method rather than a fire-and-forget route: `func checkout(_ request: CheckoutRequest) async -> CheckoutOutcome`, implemented by payments, presenting its own UI through a presenter the shell provides.
- **Deep link safety**: patterns are owned and documented; unknown paths go to a fallback screen; links that perform actions (pay, cancel) never execute directly, they open a confirmation screen; links require the user to be logged in, and the router stores pending links across login.
- **Universal links** are served by one `apple-app-site-association` file the platform team owns, with path prefixes allocated per team.

### Dependency injection at scale

- **Constructor injection inside features**: view models and services receive their dependencies as initialiser parameters. Testable, explicit, compile-time checked.
- **A single composition root** in the shell creates platform services, creates each feature with its dependencies, and registers interface implementations. Features never reach into a global container.
- **A registry for cross-team interfaces** (`PaymentsEntry`, `AuthSession`) so the composition root can wire them, with **verification at startup in tests**: a unit test builds the real graph and resolves every registered interface, catching a missing registration before it becomes a runtime crash.
- **Scopes**: app scope (networking, flags), user-session scope (rebuilt on login and logout so no data leaks between accounts), and feature scope (a booking flow's state). Logout destroys the session scope; nothing user-specific lives in app scope.
- **Options at scale**: hand-written composition with a small registry is enough for most companies; compile-time DI generators (Uber's Needle is the known example) give compile-time graph validation for very large graphs; Point-Free's swift-dependencies offers a property-wrapper style with test overrides. Service-locator style globals (`Container.shared.resolve()` everywhere) are what you are trying to get away from: hidden dependencies, runtime failures, and tests that leak state.

### Feature flags and remote config

- **Platform-owned flag SDK**, vendor-agnostic interface, with typed flag definitions that each team declares in its own module: key (namespaced by team), default compiled in, owner, expiry date.
- **Evaluation at a safe point**: flags are fetched in the background and activated at the next cold start or screen entry; a flow never changes shape mid-way.
- **Exposure logged at evaluation** for experiments.
- **Kill switches per mini-app and per entry point**: the shell can hide a whole mini-app tab if its backend is down, and show a maintenance screen through remote config.
- **Hygiene enforced by CI**: a lint step fails the build if a flag is past its expiry date, which forces cleanup; a dashboard shows flags per team.
- **Remote config for budgets**: prefetch limits, polling intervals and image quality can change without a release.

### Design system package

- `DesignTokens` (colours, typography, spacing, radii, motion) generated from the design tool's tokens, so design and code share one source.
- `DesignSystem` components in SwiftUI with UIKit bridges for legacy screens: buttons, cells, sheets, forms, empty and error states, skeleton loaders, amount inputs.
- Accessibility built in: Dynamic Type, VoiceOver labels and traits, minimum touch targets, Reduce Motion, contrast; this is where accessibility scales across 15 teams.
- Snapshot tests per component in light and dark mode, several Dynamic Type sizes and right-to-left layout.
- Ownership by a small team with a contribution model: feature teams propose components, the design system team reviews and owns them afterwards. A component used by only one team stays in that team's module.
- Theming per mini-app (a food accent colour) through tokens, not forks.

### Server-driven UI: where and where not

| Use it for | Avoid it for |
| --- | --- |
| Home screen composition, promotions, campaign banners, ordering of sections | Checkout and payments, where correctness and security matter |
| Content-heavy surfaces that change weekly | Complex interactive flows with local state |
| Experiments on layout across regions | Screens that must work offline with rich behaviour |

Design rules for the part you do make server-driven:

- A **versioned component catalogue** in the design system: the server sends a tree of known component types with properties; the client renders with native components.
- **Unknown components are skipped or rendered as a fallback**, never crash; the client sends its catalogue version so the server only sends what it can render.
- **Actions are typed and limited** (open route, track event, dismiss), mapped through the router; the server cannot invoke arbitrary code.
- **Cache the last layout** for instant launch, with a compiled-in default for first run.
- App Review allows changing content and layout server-side; guideline 2.5.2 does not allow downloading code that introduces or changes features. HTML5 and JavaScript mini apps are the exception, under the extra rules of guideline 4.7. Keep SDUI as data, not logic.

> [!SENIOR]
> SDUI moves complexity from release management to schema management. It is worth it for the few surfaces where product iterates weekly and the cost of a release is the bottleneck. Making the whole app server-driven tends to produce a slow, hard-to-debug lowest common denominator. Say where you draw the line and why.

### Concurrency and app lifecycle in a modular app

- Approachable concurrency defaults: in Xcode 26 and later, new app targets default to `MainActor` isolation; for packages you choose per module. Platform modules with background work (networking, persistence) are explicitly non-isolated with actors inside; UI feature modules default to `MainActor`. Agree the setting per layer so `Sendable` boundaries are where the module boundaries are.
- Interfaces between modules use `Sendable` value types and `async` functions, which makes concurrency contracts part of the API review.
- App lifecycle events (scene active, background, memory warning, logout) are published by the shell through a platform interface; features subscribe instead of each one observing `UIApplication` notifications.

### Build times and CI at scale

Where build time goes, one level down:

- **Type checking and code generation per file** dominate clean builds; complex SwiftUI bodies and large literal expressions are the usual worst offenders. `-Xfrontend -warn-long-function-bodies=200` and `-warn-long-expression-type-checking=200` in debug find them.
- **Incremental builds** recompile files whose dependencies changed. A change to a widely imported module's public interface rebuilds everything that imports it. That is the reason for small interface modules: implementation changes stop at the module boundary.
- **Parallelism** comes from a wide, shallow module graph. A long chain of modules each waiting for the previous one serialises the build.
- **Too many tiny modules** add per-module overhead (module emission, linking, scheme management). Aim for modules sized around a team's feature area, split further only when build data says so.

CI design:

```mermaid
flowchart LR
  PR["Pull request"] --> AFF["Compute affected modules from changed files and the dependency graph"]
  AFF --> LINT["Lint: dependency rules, flag expiry, size budget"]
  AFF --> BUILD["Build affected modules and the app with remote cache"]
  BUILD --> TEST["Unit and snapshot tests for affected modules"]
  TEST --> MERGE["Merge queue: rebase, build, test"]
  MERGE --> MAIN["Main branch: full build, UI smoke tests, nightly full suite"]
```

- **Affected-only testing**: map changed files to modules, walk the reverse dependency graph, run tests only for affected modules. A change in `RidesFeature` runs rides tests; a change in `Networking` runs almost everything, which is correct.
- **Remote caching** of build outputs (Bazel remote cache, or Tuist's binary caching of modules as frameworks) so unchanged modules are downloaded, not rebuilt.
- **Merge queue** so `main` stays green with 200 merges a day: each PR is tested on top of the queue before merging.
- **Flaky test quarantine** owned by the developer-experience team: a flaky test is quarantined automatically, assigned to its owner through CODEOWNERS, and must be fixed within a set time.
- **Fast local loop**: demo apps per feature, SwiftUI previews with fakes, and a "focus" mode in the project generator that includes only the modules you are working on.

### Release trains

```mermaid
flowchart LR
  A["Monday: branch cut from main"] --> B["Mon to Wed: regression, QA sign-off per mini-app"]
  B --> C["Thursday: submit to App Store review"]
  C --> D["Phased release over 7 days"]
  D --> E["Monitor crash, launch and business metrics per team"]
  E --> F["Next train already in progress"]
```

- **The train leaves on time.** A feature that is not ready stays behind its flag, off. No team can hold the train for a feature; teams can only block for regressions.
- **Release captain rotation** across teams, supported by the release team's automation (branch cut, version bump, changelog from PR labels, build upload, App Store Connect metadata).
- **Phased release** over seven days (1, 2, 5, 10, 20, 50 and 100 percent of users with automatic updates), which can be paused if a metric degrades.
- **Hotfix policy**: only for crashes or severe regressions that a flag cannot turn off; cherry-pick onto the release branch, never ship from `main`.
- **Ownership of regressions**: crash reports are symbolicated and attributed to modules by stack frames and a module-to-team map; dashboards per team; each team is on call for its mini-app during the phased release.

### Ownership and governance

- **CODEOWNERS** maps module paths to teams; changes to an interface module need a code owner's approval and are visible to consumers.
- **Module manifest** per module: owning team, on-call channel, size budget, launch budget, test coverage expectations, public API stability (stable, experimental).
- **Architecture decision records** for cross-cutting choices (navigation pattern, DI approach) so new teams do not re-litigate them.
- **Platform team as a product team**: it has users (feature teams), a roadmap, office hours, migration guides and deprecation windows. Breaking platform APIs come with automated migrations where possible.
- **Guild or chapter forums** for iOS-wide standards (Swift version adoption, strict concurrency rollout).

### App size and launch budgets

App size:

- Measure per module using the linker map file and Xcode's app thinning size report on each release build; CI posts the size delta on every PR and fails above a threshold without approval from the owner.
- Big contributors: assets (use asset catalogs, vectors where possible, HEIC), embedded fonts, duplicated third-party SDKs, Swift generic specialisation bloat, and localisation files.
- Large rarely used content (map data, ML models, video) downloads on demand with the Background Assets framework or your own CDN, not in the binary.
- Every team has a size budget; going over needs an ADR or a trade elsewhere.

Launch:

- **Pre-main**: dynamic library loading, Objective-C class realisation and `+load`, static initialisers. Mitigation: static linking or mergeable libraries, no `+load` or heavy static initialisers in any module (lint for it), fewer third-party SDKs initialised at launch.
- **Post-main to first frame**: the composition root. Rule: **registration is cheap and lazy**. A feature registers routes, deep link patterns and factories as closures; nothing is constructed until used. A mini-app's own initialisation runs when its tab is first opened or after first frame on a low-priority task.
- **Measurement**: MetricKit (`MXAppLaunchMetric`) and Xcode Organizer launch metrics in production, `XCTApplicationLaunchMetric` performance tests in CI with a regression threshold, and signposts per module's startup work. iOS can prewarm apps, creating the process and running early launch steps long before the user taps, so a timer that starts at process start or in `main` can include idle time. Trust the system metrics, which account for this.
- **A launch budget per team** (for example 20 ms after first frame for background initialisation, 0 ms before first frame by default) enforced by a test that reads signposts.

### Evolving a monolith into this

Do not stop the world. A practical sequence over 12 to 18 months:

1. **Measure first**: build times by target and file, launch breakdown, crash ownership, merge conflicts per directory. This tells you where modules pay off and gives you before-and-after numbers.
2. **Extract leaf platform code**: utilities, logging, networking, design tokens. These have few dependencies and give every team an immediate shared base.
3. **Introduce the composition root and DI** in the monolith: stop new code from using singletons; inject through initialisers. This is the step that makes later extraction possible.
4. **Introduce routing** with route values and a registry while everything is still in one target.
5. **Extract interfaces before implementations**: create `PaymentsInterface`, make the rest of the app depend on it, then move the payments implementation into `PaymentsFeature`. The strangler fig pattern: new code goes into modules, old code moves when touched.
6. **Enforce rules with tooling** as soon as the first modules exist: dependency lint, CODEOWNERS, size and launch checks. Rules that are not enforced erode within weeks.
7. **Move to generated projects** when the number of modules makes manual project maintenance painful, and to Bazel only if build data justifies it.
8. **Report progress** with the metrics from step 1: incremental build time, CI time, merge conflicts, crash attribution, launch.

> [!TIP]
> In the interview, say what you would do in the first 30 days: measure, publish the target architecture and dependency rules as an ADR, extract one platform module and one feature end to end as the reference implementation, and set up the dependency lint. A reference migration that one team completes is more persuasive than a diagram.

### Failure modes and edge cases

| Problem | Mitigation |
| --- | --- |
| Interface modules grow into dumping grounds | Review rule: interfaces contain only what consumers need; size and dependency lint on interface modules |
| Cyclic dependencies between features | Impossible by the lint; cross-feature needs become interface methods or events through platform |
| Duplicate code across teams | Promote to platform only after a second real consumer exists; duplication is cheaper than wrong abstraction |
| One mini-app crashes the app | Crash attribution per module, kill switch to hide the mini-app, phased release pause |
| A team's slow startup work | Launch budget test fails their PR; work moves after first frame |
| Flag sprawl | Expiry lint, flag dashboards per team, cleanup sprints |
| Deep link collisions | Path prefixes allocated per team in the router, conflict detection at registration in debug builds |
| Logout leaves data in a feature | Session-scoped services rebuilt on logout; a test logs in as user A, logs out, logs in as B and checks caches |
| Build cache poisoning | Hermetic inputs, cache keys include toolchain and flags, ability to bypass the cache |
| Platform team becomes a bottleneck | Contribution model with clear review SLAs; platform owns stability, not every line |

### Testing strategy at scale

- **Unit tests per module**, using fakes from `*TestSupport` modules for interfaces; Swift Testing for new tests, with parallel execution by default.
- **Snapshot tests** for design system components and key screens.
- **Contract tests between features**: the owning team ships tests that verify its implementation honours its interface's documented behaviour; consumers rely on the fakes behaving the same way.
- **Integration tests in the shell**: the real composition root, a stubbed network, smoke tests for each mini-app entry and the main cross-feature journeys (book a ride and pay).
- **UI tests (XCTest) are few** and cover critical journeys only; they are slow and flaky at scale, so they run on `main` and nightly, not on every PR.
- **Startup and performance tests** with `XCTApplicationLaunchMetric` and memory metrics, compared against a baseline per train.

### Observability

- Crashes, hangs and errors attributed to owning teams through module maps; dashboards and alerts per team.
- Launch time, hang time (MetricKit `MXAppResponsivenessMetric`, with `MXHangDiagnostic` for the stacks), memory and disk writes per release, with breakdown by mini-app usage.
- Build and CI metrics: local incremental build times (collected from developers' machines with consent), CI queue time, cache hit rate, flaky test rate. These are the platform team's product metrics.
- Business metrics per mini-app, segmented by app version, so a release's impact on each team is visible during the phased rollout.

### Security and privacy across teams

- One networking stack with pinning, auth token refresh and request signing, so no team builds its own.
- Shared Keychain access only through the platform's secure storage interface with per-feature namespaces.
- **Privacy manifests**: each module that uses required-reason APIs or third-party SDKs carries its own `PrivacyInfo.xcprivacy` contribution, and the release process aggregates and reviews the app's privacy report. SDK additions need platform and privacy review.
- Permissions (location, camera, notifications) requested through a platform permissions service, so prompts are timed well and not duplicated across mini-apps.
- Web-based mini-apps or partner content run in `WKWebView` with a restricted JavaScript bridge that exposes a small, versioned, permission-checked API. Under guideline 4.7, exposing native APIs to such mini-apps needs Apple's permission first.

### Trade-offs to state

| Decision | Chosen | Alternative |
| --- | --- | --- |
| Module system | SPM local packages plus a project generator | Bazel: faster at very large scale, needs a build team; CocoaPods: its trunk is read-only since December 2026, avoid for new work |
| Feature isolation | Interface modules | Direct feature-to-feature imports: simpler now, build fan-out and coupling later |
| Navigation | Typed routes in interfaces, shell-owned containers | URL strings everywhere: stringly typed, no compile-time safety; global coordinator: becomes a monolith |
| DI | Constructor injection plus composition root with verification | Global service locator: easy, hidden dependencies, runtime crashes |
| Release | Weekly train with flags | Per-team releases are impossible in one binary; feature branches delay integration |
| SDUI | Only for home and campaign surfaces | Fully server-driven app: slow, hard to debug, weaker UX |
| Linking | Static or mergeable libraries | Many dynamic frameworks: slower launch |

### What a senior answer adds

- Starts from the organisation and the pain (build times, conflicts, ownership of incidents) and measures before changing.
- Makes boundaries enforceable: dependency lint, CODEOWNERS, budgets in CI, contract tests.
- Knows the mechanics: why interface modules cut rebuilds, static versus dynamic linking at launch, mergeable libraries, prewarming affecting launch measurements.
- Treats the platform team as a product team with users and service levels.
- Gives a migration path with intermediate states that each deliver value, rather than a big rewrite.
- Names costs honestly: indirection, tooling investment, and the risk of a platform bottleneck.

## Code examples

### Package manifest with interface and implementation modules

```swift
// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SuperAppModules",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "RidesFeature", targets: ["RidesFeature"]),
        .library(name: "PaymentsFeature", targets: ["PaymentsFeature"]),
    ],
    targets: [
        // Platform
        .target(name: "Routing"),
        .target(name: "Networking"),
        .target(name: "DesignSystem", resources: [.process("Resources")]),

        // Interfaces: protocols, routes and value types only. Cheap to compile, rarely change.
        .target(name: "PaymentsInterface", dependencies: ["Routing"]),
        .target(name: "RidesInterface", dependencies: ["Routing"]),

        // Implementations: depend on interfaces, never on other implementations.
        .target(name: "PaymentsFeature",
                dependencies: ["PaymentsInterface", "Networking", "DesignSystem", "Routing"]),
        .target(name: "RidesFeature",
                dependencies: ["RidesInterface", "PaymentsInterface", "Networking", "DesignSystem", "Routing"]),

        // Test support: fakes that consumers use instead of the real implementation.
        .target(name: "PaymentsTestSupport", dependencies: ["PaymentsInterface"]),
        .testTarget(name: "RidesFeatureTests",
                    dependencies: ["RidesFeature", "PaymentsTestSupport"]),
    ]
)
```

In a real monorepo each team usually has its own package directory; one manifest keeps the example short.

### An interface module

```swift
// PaymentsInterface
import Foundation

public struct CheckoutRequest: Sendable, Hashable {
    public let amountMinorUnits: Int64
    public let currency: String
    public let reference: String          // e.g. the ride ID, for receipts and support

    public init(amountMinorUnits: Int64, currency: String, reference: String) {
        self.amountMinorUnits = amountMinorUnits
        self.currency = currency
        self.reference = reference
    }
}

public enum CheckoutOutcome: Sendable, Equatable {
    case paid(receiptID: String)
    case cancelled
    case failed(reason: String)
}

/// What other mini-apps may ask the payments team for. Nothing else is visible.
@MainActor
public protocol PaymentsEntry: AnyObject {
    func checkout(_ request: CheckoutRequest) async -> CheckoutOutcome
}

/// Navigable payments screens other features may open.
public enum PaymentsRoute: Hashable, Sendable {
    case wallet
    case transaction(id: String)
}
```

Rides calls `await payments.checkout(request)` and gets a result back; it never sees a payments view controller or view model.

### Route registry and deep link router

```swift
// Routing
import SwiftUI

/// Type-erased route value stored in the shell's NavigationPath.
public struct AppRoute: Hashable {
    public let value: AnyHashable
    public init<R: Hashable>(_ route: R) { value = AnyHashable(route) }
}

@MainActor
public final class DestinationRegistry {
    private var builders: [ObjectIdentifier: (AnyHashable) -> AnyView] = [:]

    public init() {}

    /// Features register a builder per route type. Nothing is built until navigation happens.
    public func register<R: Hashable, V: View>(_ type: R.Type,
                                              @ViewBuilder build: @escaping (R) -> V) {
        let key = ObjectIdentifier(type)
        assert(builders[key] == nil, "Route type \(type) registered twice")
        builders[key] = { erased in
            guard let route = erased.base as? R else { return AnyView(EmptyView()) }
            return AnyView(build(route))
        }
    }

    public func view(for route: AppRoute) -> AnyView {
        let key = ObjectIdentifier(type(of: route.value.base))
        return builders[key]?(route.value) ?? AnyView(Text("This page is not available."))
    }
}

@MainActor
public final class DeepLinkRouter {
    public typealias Resolver = ([String: String], [URLQueryItem]) -> AppRoute?
    private var patterns: [(segments: [String], owner: String, resolve: Resolver)] = []

    public init() {}

    /// Pattern like "food/restaurant/:id". Owners are teams, for debugging and conflicts.
    public func register(_ pattern: String, owner: String, resolve: @escaping Resolver) {
        patterns.append((pattern.split(separator: "/").map(String.init), owner, resolve))
    }

    public func route(for url: URL) -> AppRoute? {
        // Works for custom schemes (host is the first segment) and universal links.
        var segments = url.pathComponents.filter { $0 != "/" }
        if url.scheme != "https", let host = url.host { segments.insert(host, at: 0) }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []

        for candidate in patterns where candidate.segments.count == segments.count {
            var parameters: [String: String] = [:]
            let matches = zip(candidate.segments, segments).allSatisfy { pattern, actual in
                if pattern.hasPrefix(":") {
                    parameters[String(pattern.dropFirst())] = actual
                    return true
                }
                return pattern == actual
            }
            if matches { return candidate.resolve(parameters, query) }
        }
        return nil
    }
}
```

### A feature registering itself, and the shell composing

```swift
// RidesFeature
import SwiftUI
import Routing
import RidesInterface
import PaymentsInterface

@MainActor
public struct RidesModule {
    private let payments: any PaymentsEntry
    private let api: RidesAPI

    public init(payments: any PaymentsEntry, api: RidesAPI) {
        self.payments = payments
        self.api = api
    }

    public func register(destinations: DestinationRegistry, deepLinks: DeepLinkRouter) {
        destinations.register(RidesRoute.self) { route in
            switch route {
            case .home: RidesHomeView(api: api)
            case .trip(let id): TripView(tripID: id, api: api, payments: payments)
            }
        }
        deepLinks.register("rides/trip/:id", owner: "rides") { parameters, _ in
            parameters["id"].map { AppRoute(RidesRoute.trip(id: $0)) }
        }
    }
}

// App shell: the only place that imports implementations.
@main
struct SuperApp: App {
    @State private var path = NavigationPath()
    private let destinations = DestinationRegistry()
    private let deepLinks = DeepLinkRouter()

    init() {
        let graph = AppGraph.live()                    // platform services, session scope
        let payments = PaymentsModule(graph: graph)
        payments.register(destinations: destinations, deepLinks: deepLinks)
        RidesModule(payments: payments.entry, api: graph.ridesAPI)
            .register(destinations: destinations, deepLinks: deepLinks)
    }

    var body: some Scene {
        WindowGroup {
            NavigationStack(path: $path) {
                HomeView()
                    .navigationDestination(for: AppRoute.self) { destinations.view(for: $0) }
            }
            .onOpenURL { url in
                if let route = deepLinks.route(for: url) { path.append(route) }
            }
        }
    }
}
```

`RidesRoute`, the views, `RidesAPI`, `PaymentsModule` and `AppGraph` are the teams' own types. The pattern to notice: registration stores closures and value types only, so it costs microseconds at launch, and the shell knows nothing about the screens it hosts. The sample leaves out login: in the real app the registry belongs to the session scope, so a new login registers features again in a new registry instead of keeping closures that hold the last user's services.

### Typed flags with owners and expiry

```swift
// FeatureFlags
import Foundation

public struct Flag<Value: Sendable>: Sendable {
    public let key: String                // namespaced: "rides.new_checkout"
    public let defaultValue: Value        // used before the first fetch and on parse errors
    public let owner: String              // team, for dashboards and cleanup
    public let expires: String?           // "2027-03-31"; CI fails after this date

    public init(_ key: String, default defaultValue: Value, owner: String, expires: String?) {
        self.key = key
        self.defaultValue = defaultValue
        self.owner = owner
        self.expires = expires
    }
}

public protocol FlagProvider: Sendable {
    func value<Value>(for flag: Flag<Value>) -> Value   // logs exposure at evaluation
}

// In RidesFeature
public enum RidesFlags {
    public static let newCheckout = Flag("rides.new_checkout", default: false,
                                         owner: "rides", expires: "2027-03-31")
    public static let killSwitch = Flag("rides.enabled", default: true,
                                        owner: "rides", expires: nil)   // permanent ops flag
}
```

### Server-driven UI decoding that never crashes on new components

```swift
import Foundation

enum HomeComponent: Decodable, Sendable {
    case banner(title: String, imageURL: URL, action: HomeAction)
    case carousel(title: String, items: [CarouselItem])
    case unsupported(type: String)        // newer server, older app: skip it

    private enum CodingKeys: String, CodingKey { case type, title, imageURL, action, items }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "banner":
            self = .banner(title: try container.decode(String.self, forKey: .title),
                           imageURL: try container.decode(URL.self, forKey: .imageURL),
                           action: try container.decode(HomeAction.self, forKey: .action))
        case "carousel":
            self = .carousel(title: try container.decode(String.self, forKey: .title),
                             items: try container.decode([CarouselItem].self, forKey: .items))
        default:
            self = .unsupported(type: type)
        }
    }
}

/// Actions are a closed set mapped through the router: the server cannot run code.
enum HomeAction: Decodable, Sendable {
    case openURL(URL)                     // resolved by DeepLinkRouter
    case unknown

    init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        // A newer server may send a shape we do not know: that is .unknown, not an error.
        let raw = (try? container.decode([String: String].self)) ?? [:]
        if raw["kind"] == "open", let link = raw["url"].flatMap(URL.init(string:)) {
            self = .openURL(link)
        } else {
            self = .unknown
        }
    }
}

struct CarouselItem: Decodable, Sendable {
    let title: String
    let imageURL: URL
}
```

For full resilience, decode the component list element by element (a wrapper that catches a malformed element and turns it into `.unsupported`), so one bad component from the server cannot blank the whole home screen.

### Enforcing the dependency rule in CI

```bash
#!/usr/bin/env bash
# Fails when a *Feature target depends on another *Feature target.
set -euo pipefail

violations=$(swift package dump-package | jq -r '
  .targets[]
  | select(.name | endswith("Feature")) as $t
  | $t.dependencies[]
  | (.byName[0] // .target[0] // .product[0] // empty) as $dep
  | select($dep | endswith("Feature"))
  | "\($t.name) -> \($dep)"')

if [[ -n "$violations" ]]; then
  echo "Feature modules must depend on interfaces, not on other features:"
  echo "$violations"
  exit 1
fi
echo "Dependency rules OK"
```

### Ownership with CODEOWNERS

```bash
# .github/CODEOWNERS: last matching pattern wins
/Modules/Platform/                @superapp/platform
/Modules/DesignSystem/            @superapp/design-system
/Modules/Rides/                   @superapp/rides
/Modules/Food/                    @superapp/food
/Modules/Payments/                @superapp/payments
# Both teams are asked to review; with required code owner review, one approval from either is enough
/Modules/Payments/PaymentsInterface/  @superapp/payments @superapp/platform
/App/                             @superapp/platform @superapp/release
```

### Affected-only CI

```yaml
name: pr-validation
on: pull_request

jobs:
  validate:
    runs-on: macos-26
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Dependency and flag lint
        run: |
          ./scripts/check-dependency-rules.sh
          ./scripts/check-flag-expiry.sh
      - name: Compute affected modules
        id: affected
        run: |
          modules=$(./scripts/affected-modules.sh origin/${{ github.base_ref }})
          echo "modules=$modules" >> "$GITHUB_OUTPUT"
      - name: Test affected modules
        if: steps.affected.outputs.modules != ''
        run: |
          for module in ${{ steps.affected.outputs.modules }}; do
            xcodebuild test -scheme "${module}Tests" \
              -destination 'platform=iOS Simulator,name=iPhone 17' \
              -resultBundlePath "results/${module}.xcresult"
          done
      - name: Size check
        run: ./scripts/size-report.sh --fail-above-kb 500
```

`affected-modules.sh` maps changed paths to modules and walks the reverse dependency graph from `swift package dump-package` or the project generator's graph output.

## Pitfalls and interview traps

> [!TRAP]
> **"We will split the app into frameworks per feature."** Without interface modules and enforced rules, features import each other, a change to one's public API can rebuild all of them, and you have a distributed monolith with slower builds than before. The value comes from the dependency rules, not the number of modules.

> [!TRAP]
> **Hundreds of dynamic frameworks.** Each one is loaded by dyld at launch. Use static linking (the SPM default) or mergeable libraries for release builds, and keep dynamic linking only where it saves size across extensions.

> [!TRAP]
> **A global service locator as "DI".** Every type reaching into `Container.shared` hides its dependencies, crashes at runtime when a registration is missing, and makes tests leak state into each other. Use constructor injection and one composition root, and verify the graph in a test.

> [!TRAP]
> **Feature teams owning their own startup work.** Each one adds "only" a few milliseconds before first frame. Make registration lazy by design and enforce a launch budget in CI.

> [!WARNING]
> **Modularising without measuring.** If you cannot show build times, launch, crash ownership and merge conflicts before and after, the migration will lose support halfway through. Measure first and report progress.

> [!WARNING]
> **Server-driven everything.** It looks like it removes releases from the critical path, but it moves complexity into schemas, makes offline and accessibility harder and produces a lowest-common-denominator UI. Use it for the surfaces that truly change weekly.

Other common misses:

- No plan for logout: user-scoped state surviving in a feature's singleton.
- Interface modules importing UIKit view controllers, dragging implementation details into the API.
- No owner for flaky tests, so CI trust collapses.
- One `apple-app-site-association` edited by every team without path allocation.
- Ignoring privacy manifests from third-party SDKs added by individual teams.

## Interview questions

### Q1. Why use interface modules instead of letting features import each other?

Two reasons: build fan-out and coupling. When rides imports the payments implementation, rides cannot build until payments has, a change to the payments public API recompiles rides and everything else that imports it, and rides can reach any public type in payments, so teams couple to internals. With a small `PaymentsInterface` containing only protocols, routes and value types, rides depends on that, and the payments implementation can change freely without rebuilding rides. Only the composition root imports implementations. Interface changes become deliberate API reviews between teams. The cost is an extra module per feature and some indirection, which is cheap compared with build time and coordination at 100 engineers.

### Q2. How does navigation work between mini-apps that cannot import each other?

Each feature's interface module defines its route type, for example `FoodRoute.restaurant(id:)`, so any feature can create a route value without importing food's implementation. At startup, each feature registers a builder from its route type to a view, and URL patterns it owns, with a registry in the routing platform module; registration stores closures, nothing is built yet. The shell owns the containers: tabs and a `NavigationStack` per tab with a path of type-erased routes, and a single `navigationDestination` that asks the registry for the view. Deep links, universal links, push and widgets all resolve to the same route values. Flows that need a result, like checkout, are interface methods returning an outcome rather than routes.

### Q3. How do you do dependency injection across 15 teams?

Constructor injection inside features so dependencies are explicit and tests are easy. One composition root in the app shell that builds platform services, creates each feature with what it needs, and wires interface implementations. Scopes for app lifetime, user session and flows, with the session scope rebuilt on logout so nothing leaks between accounts. A unit test that builds the real graph and resolves every interface, catching missing registrations before runtime. I avoid a global service locator because it hides dependencies and fails at runtime. At very large scale a compile-time DI generator gives graph validation at build time, at the cost of tooling to maintain.

### Q4. Static or dynamic linking for 300 modules, and why?

Static for release builds. Every dynamic framework is a separate image dyld must load, bind and initialise at launch, so hundreds of them add measurable pre-main time. SPM links library products statically by default. Dynamic linking can still be useful in debug builds for faster incremental linking, and for code shared between the app and extensions to avoid duplicating it in each binary. Xcode 15 and later support mergeable libraries, which build as dynamic frameworks for development and are merged into the app binary for release, giving both benefits. Whatever the choice, I measure launch with MetricKit and Organizer rather than assume.

### Q5. Builds take 20 minutes. What do you do?

Measure first: build timing summaries, the slowest files with long type-checking warnings, and the module graph's critical path. Quick wins are usually slow-to-type-check expressions and huge SwiftUI bodies. Structural wins come from splitting the monolith into modules so incremental builds stop at module boundaries, from interface modules so implementation changes do not ripple, and from a wide, shallow graph that builds in parallel. For CI, affected-only testing, a merge queue and remote caching of module outputs. For developers, demo apps per feature and a focused project that includes only the modules they work on. I report before and after numbers, because that keeps support for the work.

### Q6. How do you keep CI fast and reliable with 200 PRs a day?

Compute affected modules from the changed files and the reverse dependency graph, and only build and test those on PRs, with full suites on `main` and nightly. Use a remote cache so unchanged modules are downloaded instead of rebuilt. Use a merge queue so each PR is validated on top of what will actually merge, keeping `main` green. Quarantine flaky tests automatically and route them to owners via CODEOWNERS with a fix deadline. Keep UI tests few and focused on critical journeys. And treat CI metrics, queue time, cache hit rate and flake rate, as the developer-experience team's product metrics with targets.

### Q7. How does a weekly release train work when one team is not ready?

The train leaves on schedule. A branch is cut from `main` on a fixed day, regression and QA sign-off happen per mini-app, then submission and a seven-day phased release. Unfinished features ship in the binary but switched off behind flags, so a team that is not ready simply keeps its flag off. Teams cannot hold the train for a feature, only for a regression, and a regression is fixed on the release branch or the change is reverted. Hotfixes are for crashes and severe issues that a flag cannot turn off. Release captaincy rotates across teams with automation doing the repetitive work, and during the phased release each team watches its own dashboards.

### Q8. How do you attribute crashes and regressions to teams?

Each module has an owner in a manifest and in CODEOWNERS. Crash reports are symbolicated, and the top in-app frames are mapped to modules and therefore teams; dashboards and alerts are per team. Launch and hang metrics are broken down by signposts per module's startup work and by which mini-app was active. Business metrics per mini-app are segmented by app version so a train's impact is visible. During the phased release each team is on call for its area. This turns "the app crashed" into "the food team's new menu screen crashes on iOS 17", which is what makes ownership real.

### Q9. How do you keep launch time from creeping up as teams add features?

Make the cheap thing the default and enforce a budget. Feature registration stores closures and value types only, so registering routes, deep links and factories costs microseconds. A mini-app's real initialisation runs when its tab is first opened, or after first frame at low priority. No `+load` or heavy static initialisers, enforced by lint. Third-party SDKs initialise lazily where their vendors allow it. Each team has a launch budget measured with signposts in a CI performance test, and production launch is tracked with MetricKit and Xcode Organizer, knowing that prewarming makes home-made timers wrong: the process, and even `main`, can start long before the user taps.

### Q10. When would you use server-driven UI in a super app?

For the home screen, campaign and promotion surfaces, and section ordering, where product changes things weekly and a release is the bottleneck. I would not use it for checkout, payments or complex interactive flows. The design is a versioned component catalogue in the design system, the client sending its catalogue version, unknown components skipped or rendered as fallbacks, a closed set of typed actions mapped through the router, and the last layout cached for instant launch with a compiled-in default. It must stay data, not downloaded logic, to respect App Review rules. The trade-off is schema management and harder debugging, so I keep it to the surfaces that pay for it.

### Q11. How do you manage feature flags across many teams?

A platform-owned flag SDK behind an interface, with typed flags declared in each team's module: namespaced key, compiled-in default, owner and expiry date. Values are fetched in the background and activated at safe points, never mid-flow, and exposure is logged at evaluation. Each mini-app and entry point has a kill switch the shell honours, including hiding a whole tab. CI fails when a flag is past its expiry, which forces cleanup, and a dashboard shows flags per team. Ops flags such as kill switches are marked permanent. This lets teams release independently in a shared binary while keeping the number of code paths under control.

### Q12. How would you migrate a 40-engineer monolith without stopping feature work?

Incrementally, with measurable steps. Measure build times, launch, merge conflicts and crash ownership first. Extract leaf platform code such as logging, networking and design tokens. Introduce a composition root and constructor injection in the monolith so new code stops using singletons. Add typed routing while everything is still in one target. Then extract each feature by creating its interface module first, moving consumers to it, and moving the implementation into its own module: the strangler fig approach, with new code going into modules and old code moving when touched. Add dependency lint, CODEOWNERS and budgets as soon as the first modules exist. Generate the project when module count makes manual project files painful. Report progress against the initial metrics every quarter.

### Q13. What does the platform team own, and how do you stop it becoming a bottleneck?

It owns the shell, composition root, routing, networking, flags, analytics, persistence, the dependency rules and their tooling, and with the release team the build and CI infrastructure. It runs as a product team: feature teams are its users, it publishes a roadmap, migration guides and deprecation windows, and it measures developer experience. To avoid becoming a bottleneck, it uses a contribution model: feature teams can contribute to platform modules with review SLAs, and code moves into platform only once a second real consumer needs it. It owns stability and standards, not every line, and automated migrations accompany breaking changes.

### Q14. How do you handle logout and account switching safely in a modular app?

User-specific state lives only in a session scope that the composition root builds at login and destroys at logout. Features receive session-scoped services through their initialisers rather than reaching for singletons, so destroying the scope destroys their caches. Persistence modules namespace data by user and wipe on logout; the Keychain wrapper deletes the session's items. Pending deep links and push-opened routes are cleared or held until the next login. An integration test logs in as one user, uses each mini-app, logs out, logs in as another user and asserts that no cached data, images or drafts from the first user are visible. This is a common source of serious privacy incidents in multi-team apps, so it gets a test, not a guideline.

## Recap

- Organise modules by team: features depend on interfaces and platform, never on each other; only the composition root sees implementations.
- Interface modules are small (protocols, routes, value types) and cut rebuild fan-out and coupling.
- Typed routes in interfaces, lazy registration of builders and deep link patterns, shell-owned navigation containers.
- Constructor injection, one composition root, session scope rebuilt on logout, graph verification in tests.
- Static linking or mergeable libraries; no `+load` or heavy static initialisers; per-team launch and size budgets enforced in CI.
- CI: affected-only builds and tests, remote cache, merge queue, flaky test quarantine with owners.
- Weekly release train with flags; trains do not wait for features; phased release with per-team dashboards.
- CODEOWNERS and module manifests make ownership and crash attribution real.
- Server-driven UI for home and campaigns only, as versioned data with typed actions and fallbacks.
- Migrate a monolith incrementally: measure, extract platform, add DI and routing, interfaces first, enforce rules early.
