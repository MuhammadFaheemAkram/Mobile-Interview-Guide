---
title: Design a Modular Super-App Platform
summary: How to structure an Android super app built by 100+ engineers in 15 teams with Gradle api and impl modules, convention plugins, enforced dependency rules, Navigation 3 and deep links across modules, Hilt at scale with session scopes, Play Feature Delivery, web mini-apps, a Compose design system, build and CI at scale, release trains on Play, ownership, size and startup budgets, and a migration path from a monolith.
level: senior
tags: [android, kotlin, system-design, modularization, gradle, hilt, navigation3, play-feature-delivery, ci, release-train, super-app]
checked: 2026-12-23
---

## Overview

> "You join as a lead on an Android app that is becoming a super app: rides, food delivery, groceries and a payments wallet in one APK, each run by its own product team. Today about 40 engineers work in one huge `:app` module with a few libraries. In a year there will be over 100 engineers in 15 teams. A clean build takes 25 minutes, an incremental one several minutes, merges conflict daily, a food delivery change broke checkout last month, and cold start keeps creeping up. Design the platform that lets these teams ship independently in one app."

This round is different from the other case studies. There is no single user journey to trace. The "system" is the **codebase, the Gradle build, the release process and the organisation**. Interviewers use it for staff and lead roles because it tests whether you can turn Conway's law into an architecture: boundaries that let teams work in parallel without breaking each other, and the tooling that keeps those boundaries real after you leave the room.

The core idea to state early: **each mini-app is a set of Gradle modules owned by one team, talking to the rest of the app only through small `api` modules. A thin `:app` shell composes them through Hilt multibindings at one composition root. Shared concerns (design system, networking, navigation, flags, analytics) are `core` modules owned by a platform team. Convention plugins and CI checks enforce the dependency rules, and releases follow a weekly train that no single team can block.**

A senior answer also states the cost: more modules mean more build configuration, more indirection, slower configuration if done badly, and a platform team to staff. Modularisation is a means to team autonomy and build speed, not a goal. The general mechanics of modules (api versus implementation, by feature versus by layer) are covered in Build, Gradle & Modularization; this page designs the whole platform around them.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| One APK or several apps sharing code? | A super app shares login, wallet and navigation; separate apps split users | One app with mini-apps, plus a driver app reusing core modules |
| Native, web or mixed mini-apps? | Web mini-apps update without a release but raise security, performance and Play policy questions | Native Kotlin and Compose first; partner content in WebView |
| Team structure? | Module ownership follows teams | 12 feature teams, 1 platform team, 1 design system team, 1 developer-experience and release team |
| Monorepo? | Polyrepo slows cross-cutting changes and version alignment | Monorepo, one Gradle build, internal Maven only for the driver app |
| Release frequency? | Weekly trains need automation and flags | Weekly train through Play tracks, hotfixes by exception |
| Current state? | The migration plan depends on it | Large `:app`, some Views and Fragments, new screens in Compose, Dagger with manual components |
| UI toolkit and navigation? | Navigation across modules depends on it | Compose first (Views are in maintenance mode since I/O 2026), Navigation 3 for new code |
| minSdk and size constraints? | Emerging markets care about download size and low-RAM devices | minSdk 26, many users on 3 GB RAM devices and metered data |

### Functional requirements (of the platform)

1. Each team can build, run and test its mini-app in isolation with a sample app, in seconds rather than minutes.
2. Mini-apps can navigate to each other (rides to payments checkout) and be opened from App Links, notifications, widgets and shortcuts.
3. Shared services: authentication and session, networking, analytics, feature flags and remote config, design system, persistence, logging, crash reporting.
4. Teams roll out features independently behind flags with kill switches.
5. One weekly release containing all teams' changes, with clear ownership of regressions.
6. Some surfaces (home, promotions) change without a release; some large features download on demand.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Incremental build after a one-line change in a feature `impl` | Under 30 s with configuration cache hits |
| Gradle configuration phase | Under 10 s cold, near zero on configuration cache hit |
| PR validation (build plus affected tests) | p90 under 20 minutes |
| Cold start | p50 under 1 s, p90 under 2 s on a mid-range device; tracked in Play vitals and Macrobenchmark |
| Download size | A per-team budget inside an overall target, for example under 60 MB download for the base |
| Stability | Crash and ANR rates well below Play's bad-behaviour thresholds (1.09% and 0.47%), attributed to owning teams |
| Independent rollout | Every user-facing change behind a flag or reversible server config |

### Scale estimates

- 120 engineers, 15 teams, 1.5 to 2 million lines of Kotlin, 400 to 700 Gradle modules at maturity.
- 150 to 250 pull requests a day, each needing a build and tests: thousands of CI builds a day. Without remote caching and affected-only testing, CI cost and queue time grow with headcount; with them, they grow with change size.
- Gradle configuration time grows with module count. Hundreds of modules with heavy, imperative build scripts can take a minute just to configure, which is why convention plugins and the configuration cache are requirements, not niceties.
- Startup: each mini-app wants "just a little" initialisation in `Application.onCreate`. Fifteen teams at 30 ms each is 450 ms on the main thread before the first frame. Launch needs a budget and a mechanism, not good intentions.

### Out of scope

Backend architecture per domain, server-side BFFs, and the product details of each mini-app.

### High-level architecture

```mermaid
flowchart TD
  subgraph SHELL["app: thin shell"]
    CR["Hilt composition root"]
    NAV["NavDisplay, tabs and back stacks"]
    DL["Deep link router"]
  end
  subgraph IMPL["Feature impl modules, one team each"]
    RI["feature-rides-impl"]
    FO["feature-food-impl"]
    GR["feature-groceries-impl"]
    PA["feature-payments-impl"]
    HO["feature-home-impl"]
  end
  subgraph APIS["Feature api modules: keys, interfaces, models"]
    RIa["feature-rides-api"]
    FOa["feature-food-api"]
    PAa["feature-payments-api"]
    AUa["core-auth-api"]
  end
  subgraph CORE["Core platform modules"]
    DS["core-designsystem"]
    NV["core-navigation"]
    NW["core-network"]
    FF["core-flags"]
    AN["core-analytics"]
    DB["core-database"]
  end
  CR --> IMPL
  CR --> CORE
  RI --> RIa
  RI --> PAa
  FO --> FOa
  FO --> PAa
  PA --> PAa
  HO --> RIa
  HO --> FOa
  IMPL --> CORE
  APIS --> NV
```

Dependency rules, which make the picture work:

1. **`impl` modules depend on `api` modules and `core` modules, never on another team's `impl`.** Rides talks to payments only through `:feature:payments:api`.
2. **`api` modules are tiny**: navigation keys, interfaces, small models. No Compose UI implementations, no Retrofit services, no heavy dependencies. Changing an `impl` does not recompile anyone else; changing an `api` is a reviewed API change.
3. **Only `:app` depends on `impl` modules.** It contains no business logic, just wiring, the navigation host and lifecycle.
4. **`core` modules never depend on features**, and lower layers do not depend on higher ones (`core-network` does not import `core-designsystem`).
5. **Each feature has a sample app** (`:feature:rides:sample`) that depends on its `impl` plus fakes of the `api`s it uses, so a team runs its mini-app without building the rest.

### Module layering

| Layer | Example Gradle paths | Owner | Rules |
| --- | --- | --- | --- |
| App shell | `:app` | Platform team | Wiring, `NavDisplay`, `Application`; no feature code |
| Feature impl | `:feature:rides:impl`, `:feature:rides:booking` | Rides team | Depends on `api` and `core` only; everything `internal` by default |
| Feature api | `:feature:rides:api` | Rides team, reviewed by consumers | Keys, interfaces, models; `explicitApi()`; minimal dependencies |
| Feature testing | `:feature:payments:testing` | Payments team | Fakes and builders for the `api`, used by consumers' tests |
| Core platform | `:core:network`, `:core:navigation`, `:core:flags`, `:core:analytics` | Platform team | Stable APIs, deprecation policy |
| Design system | `:core:designsystem`, `:core:designsystem-tokens` | Design system team | Compose components, tokens, screenshot tests |
| Build logic | `build-logic/convention` (included build) | Developer-experience team | Convention plugins, checks |

Kotlin's `internal` visibility is the enforcement tool inside a module: an `impl` module exposes nothing. Even the Hilt module that binds its `api` interfaces can be `internal`, because the generated Java code still sees it. Teams split their own feature further (`booking`, `tracking`, `history`) when build data says so; the platform's rule is only about boundaries between teams.

### Gradle as the module system

- **Convention plugins in an included `build-logic` build**, applied by id (`superapp.android.feature.impl`, `superapp.android.library`, `superapp.jvm.library`). A feature module's build file is a few lines; SDK levels, Compose, Hilt, lint, test setup and checks change in one place. With AGP 9 the Kotlin plugin is built in, so convention plugins no longer apply `org.jetbrains.kotlin.android`.
- **One version catalog** (`gradle/libs.versions.toml`) and BOMs (Compose, OkHttp, Firebase). Third-party libraries are added through the platform team's review so two teams never ship two HTTP stacks.
- **`implementation` by default, `api` only when a type appears in the module's public signatures.** Leaking with `api` makes every consumer recompile on change. The Dependency Analysis Gradle plugin reports misused configurations and unused dependencies.
- **Compile avoidance**: Kotlin compiles a consumer again only when a dependency's ABI changes. Small `api` modules with stable ABIs turn most changes into "recompile one module".
- **Non-transitive R classes** (the default since AGP 8) so a resource change in one module does not ripple, and each module has its own `namespace`.
- **KSP, not kapt**, for Hilt, Room and Moshi codegen; kapt runs a stub generation step per module that adds up across hundreds of modules.
- **Configuration cache and build cache on** for everyone, with a remote build cache populated by CI. Gradle's Isolated Projects (parallel configuration) is the next step; it is still maturing in Gradle 9, so make build logic compatible with it (no cross-project access in build scripts) without depending on it yet.
- **Bazel** is the step beyond, with hermetic builds and fine-grained remote execution, at the cost of a dedicated build team and weaker Android Studio integration. Say when it would be justified: when build data shows Gradle with remote cache cannot meet the targets.

### Navigation and deep links across modules

Problems to solve: rides must open the payments checkout without importing `:feature:payments:impl`; `https://superapp.example/food/r/123` must reach the food team's screen; notifications and widgets use the same mechanism.

```mermaid
sequenceDiagram
  participant OS as Android App Link
  participant A as MainActivity
  participant R as DeepLinkRouter
  participant H as FoodDeepLinkHandler
  participant N as NavDisplay
  OS->>A: intent with https URL
  A->>R: route the URI
  R->>H: matched prefix food
  H-->>R: RestaurantKey 123
  R-->>A: target tab Food and key
  A->>N: switch to Food back stack and add key
  N->>N: entry provider builds the screen lazily
```

Design:

- **Each `api` module defines its navigation keys** as `@Serializable` types implementing `NavKey` (Navigation 3). Any feature can construct `RestaurantKey("123")` without importing the screen.
- **Each `impl` contributes an entry installer** to a Hilt multibound set: a function that registers `entry<RestaurantKey> { RestaurantScreen(it.id) }` into the shell's entry provider. Nothing is constructed until the key is on the back stack.
- **The shell owns the back stacks**: Navigation 3 lets the app own the back stack as a list of keys, so the shell keeps one back stack per tab, decides presentation (push, dialog, sheet, tab switch) and handles predictive back. Scenes give list-detail layouts on tablets and foldables.
- **Cross-feature flows that return a result** (rides needs the checkout outcome) use an interface in the `api` module, `suspend fun checkout(request): CheckoutOutcome`, implemented by payments, rather than fire-and-forget navigation plus a global event bus. A suspended call does not survive process death, so on restart rides reads the payment status from the server instead of assuming failure.
- **Deep links**: one router in `core-navigation`; each feature contributes a handler for the path prefixes it owns. Unknown paths go to a fallback screen; links that perform actions (pay, cancel) open a confirmation screen; links that need a session are stored across login.
- **App Links verification** uses one `assetlinks.json` file on the domain that the platform team owns. Intent filters can live in each feature's manifest (the manifest merger combines them), but path ownership is allocated centrally so two teams cannot claim `/food`.

### Dependency injection at scale

- **Hilt everywhere**, with constructor injection inside features. Each `impl` has `@InstallIn` modules that `@Binds` its `api` interfaces to internal implementations; consumers inject the interface.
- **Multibindings are the plugin mechanism**: `@IntoSet` for navigation entry installers, deep link handlers, startup initializers and analytics sinks; `@IntoMap` with a string key when the shell must look a contribution up by name. Adding a mini-app is adding modules to `:app`'s dependencies; the shell's code does not change.
- **Scopes**: `SingletonComponent` for app-wide services (OkHttp, flags), a **custom session component** (`@DefineComponent` with `SingletonComponent` as parent) rebuilt on login and dropped on logout so no user data survives in singletons, and `ViewModelComponent` for screen state.
- **Graph validation**: Hilt validates the graph at compile time in `:app`, which is the strongest argument for it at this scale. Missing bindings fail the build, not a user's session.
- **Build cost**: Hilt aggregates every module's contributions in the app module, so `:app` recompiles whenever any Hilt module changes. Keep `@Module` classes small and stable, use KSP, and consider Dagger's or Hilt's aggregation options when build scans show the app module dominating.
- **Alternatives**: Koin (runtime resolution, no code generation, graph errors at run time unless verified in tests), and newer compile-time options such as Metro or kotlin-inject. A service locator reachable from everywhere is what you are moving away from: hidden dependencies and test pollution.

> [!NOTE]
> Hilt does not support dynamic feature modules, because they depend on the base app rather than the other way round. In a dynamic feature, create a plain Dagger component that depends on an `@EntryPoint` interface installed in `SingletonComponent`, and build it inside the feature. This is a reason to keep on-demand modules rare.

### Feature flags and remote config

- **Platform-owned flag module** with a vendor-agnostic interface; each team declares typed flags in its own module with a namespaced key, a compiled-in default, an owner and an expiry date.
- **Evaluate at a safe point**: values are fetched in the background and activated at the next cold start or screen entry, so a flow never changes shape halfway.
- **Exposure logged at evaluation** for experiments; the analytics module owns the event schema.
- **Kill switches per mini-app and per entry point**: the shell hides a tab or shows a maintenance screen if a domain's backend is down.
- **Hygiene enforced in CI**: a test fails when a flag is past its expiry, and a dashboard lists flags per team.

### Design system module

- `core-designsystem-tokens` (colour, typography, spacing, shapes, motion) generated from the design tool's tokens; `core-designsystem` implements components in Compose with a custom theme built on `CompositionLocal`s, layered on Material 3 where it fits. Material 2 for Compose is no longer maintained, so nothing new depends on it.
- View interop for legacy screens through a small set of themed `ComposeView` wrappers rather than a parallel XML component library.
- Accessibility built in: semantics, minimum touch targets, font scaling to 200%, contrast, TalkBack labels. This is where accessibility scales across 15 teams.
- Screenshot tests per component (Roborazzi or Paparazzi) in light and dark, large font and RTL.
- **Custom lint rules** shipped from the design system module: no raw `androidx.compose.material3.Button` in feature code, no hard-coded colours, no `Color(0xFF...)` outside tokens. Rules that run in CI are what keep a design system from forking.
- Per mini-app accents through tokens, not forks.

### Server-driven UI and web mini-apps

| Use server-driven UI for | Avoid it for |
| --- | --- |
| Home composition, promotions, campaign banners, section ordering | Checkout and payments |
| Content surfaces that change weekly | Complex interactive flows with local state |
| Regional layout experiments | Screens that must work offline with rich behaviour |

Rules for the server-driven part: a versioned catalogue of known components rendered with native Compose components; unknown components skipped, never crashing; typed actions routed through the deep link router; the last layout cached with a compiled-in default.

**Play policy matters here.** An app from Google Play may not update itself outside Play or download executable code (DEX, JAR, native libraries) from elsewhere; JavaScript running in a WebView is the documented exception. Server-driven UI must stay data, not logic, and native mini-apps ship through Play.

**Web mini-apps** (partner services, campaigns) run in a WebView container owned by the platform team:

- A narrow, versioned JavaScript bridge with explicit capabilities (get user profile with consent, open payment sheet, close), implemented with `WebViewCompat.addWebMessageListener` and an allowlist of origins rather than `addJavascriptInterface`, which exposes methods to every frame that loads.
- Payments from a mini-app always go through the native payments `api` with its own confirmation, never through the web content.
- Safe Browsing on, file access off, mixed content blocked, navigation restricted to allowlisted origins.

### Play Feature Delivery: when, and what it costs

Dynamic feature modules let Play deliver parts of the app separately from the base:

| Delivery option | Example | Note |
| --- | --- | --- |
| Install-time | A feature you want separated for build reasons only | Little user benefit; mostly a build or ownership choice |
| Conditional install-time | A mini-app only for certain countries, or features needing a camera or a minimum API level | Decided by Play at install time from device and country |
| On-demand | Video editor, AR try-on, a rarely used mini-app | Downloaded through `SplitInstallManager` when first opened |

Costs to state honestly:

- **Inverted dependency**: a dynamic feature depends on `:app`, so the base cannot reference its classes directly. Entry points are found by reflection or `ServiceLoader`, and R8 keep rules must preserve them.
- **Hilt is not supported** in dynamic features (see the note above), and each feature needs `SplitCompat` handling in its activities.
- **Testing** needs bundletool's local testing mode or a fake `SplitInstallManager`; downloads fail in real life (no space, metered network, user cancel), so the UI needs states for each.
- **Benefit is size**: Play's App Bundle FAQ gives a 500 MB compressed download limit for the base and 4 GB cumulative per device, but the real reason in a super app is keeping the base small for users on slow, metered networks. Large assets (ML models, map data) usually fit Play Asset Delivery better than code modules.

The senior position: use on-demand delivery for a few large, rarely used features with measured size impact, not as the default unit of modularisation.

### Concurrency and lifecycle in a modular app

- **Dispatchers and the application scope are injected** from a core module with qualifiers (`@IoDispatcher`, `@ApplicationScope`), so every team writes testable code and nobody creates a `GlobalScope`.
- **Process lifecycle is published by the platform**: a `core` interface exposes app foreground and background, session changes, trim-memory events, and network state as flows. Features subscribe instead of each registering their own `ProcessLifecycleOwner` observers or connectivity callbacks.
- **WorkManager is configured once** in `:app` with a `HiltWorkerFactory`, unique work names namespaced by team (`rides.sync-history`), and a budget review for periodic work, because fifteen teams each adding "a small periodic sync" drains battery and shows in Play vitals.
- **Concurrency contracts cross module boundaries**: `api` interfaces expose `suspend` functions and `Flow`s with main-safety guaranteed by the implementer, which becomes part of API review.

### Build times and CI at scale

Where build time goes:

- **Configuration**: every module's build script runs before any task. Convention plugins, lazy task registration and the configuration cache keep this near zero on repeated builds.
- **Kotlin compilation**: a change to a widely used module's ABI recompiles everything downstream. That is why `api` modules are small and why `core` modules are stable.
- **Annotation processing and code generation**: kapt stubs, Hilt aggregation, Room, protobuf. KSP and moving generation out of hot modules help.
- **Graph shape**: a wide, shallow module graph builds in parallel; a long chain of modules serialises the build.
- **Too many tiny modules** add per-module overhead (configuration, R class generation, dexing). Size modules around a feature area and split further only when build scans say so.

```mermaid
flowchart LR
  PR["Pull request"] --> AFF["Affected modules from changed files and the project graph"]
  AFF --> CHK["Checks: dependency rules, lint, detekt, flag expiry, size budget"]
  AFF --> BLD["Assemble affected modules with remote build cache"]
  BLD --> TST["Unit and screenshot tests for affected modules"]
  TST --> MQ["Merge queue: rebase, build, test"]
  MQ --> MAIN["Main: full build, instrumented smoke tests on managed devices, nightly full suite"]
```

- **Affected-only testing**: map changed files to modules, walk the reverse dependency graph, and test only what is affected (Dropbox's Affected Module Detector plugin is one implementation). A change in `:feature:rides:impl` runs rides tests; a change in `:core:network` runs nearly everything, which is correct.
- **Remote build cache** filled by CI and read by developers and CI, with build scans (Develocity or similar) to find cache misses from non-deterministic tasks.
- **Merge queue** so `main` stays green with 200 merges a day.
- **Instrumented tests** on Gradle Managed Devices or a device farm, sharded, for smoke flows only; most UI testing is JVM screenshot tests.
- **Flaky test quarantine** owned by developer experience: quarantined automatically, assigned through CODEOWNERS, fixed within a deadline.
- **Fast local loop**: sample apps per feature, Compose previews with fakes, and a project "focus" mode that includes only the modules being worked on in `settings.gradle.kts`.

### Release trains on Play

```mermaid
flowchart LR
  A["Monday: cut release branch from main"] --> B["Internal track and QA sign-off per mini-app"]
  B --> C["Closed testing with employees and beta users"]
  C --> D["Production staged rollout: 1, 5, 20, 50, 100 percent"]
  D --> E["Monitor vitals and business metrics per team"]
  E --> F["Next train already on main"]
```

- **The train leaves on time.** An unfinished feature stays behind its flag, off. Teams can block the train only for regressions.
- **A rotating release captain** supported by automation: branch cut, version code bump, release notes from PR labels, upload to Play tracks through the Play Developer API.
- **Staged rollout** with halting: if the crash rate, ANR rate or a business metric regresses, halt the rollout in Play Console, fix, and resume with a new build.
- **Hotfix policy**: only for crashes or severe regressions a flag cannot switch off; cherry-pick onto the release branch, never ship from `main`.
- **Minimum supported version** enforced by the API, and Play in-app updates (flexible for normal releases, immediate for security fixes).

### Ownership and governance

- **CODEOWNERS** maps module paths to teams; changes to an `api` module need the owner's approval and are visible to consumers.
- **A module manifest** per module (owner, on-call channel, size budget, startup budget, API stability) read by CI and dashboards.
- **Crash attribution**: package names follow module ownership (`com.superapp.rides.*`), so a crash's top in-app frame, after R8 retrace, maps to a team. Crashes in `core` go to the platform team with the calling feature attached.
- **Architecture decision records** for cross-cutting choices (navigation, DI, state management) so new teams do not reopen them.
- **The platform team runs like a product team**: its users are feature teams, it publishes a roadmap, migration guides and deprecation windows, and ships automated migrations (OpenRewrite recipes or IDE-assisted refactors) for breaking changes.

### App size and startup budgets

App size:

- Measure per module with bundletool (`get-size total` on the APK set) and module-level attribution tools such as Spotify's Ruler; CI posts the size delta on each PR and fails above a threshold without the owner's approval.
- Big contributors: native libraries (and since November 2025 every native library in an app targeting Android 15+ must support 16 KB page sizes, so each team's SDK choice matters), large SDKs pulled in twice under different versions, images not converted to WebP or vectors, unused resources, and reflection-heavy libraries that defeat R8.
- R8 full mode with consumer keep rules shipped by each module, optimised resource shrinking (default in AGP 9), and a per-team budget that only grows with an ADR or a trade elsewhere.

Startup:

- **No ContentProvider initialisation.** Third-party SDKs that auto-initialise through providers are disabled in the merged manifest (`tools:node="remove"`) and initialised through the platform's initializer registry or the App Startup library.
- **Registration is cheap and lazy.** Features contribute entry installers, deep link handlers and factories; nothing is constructed until used. A mini-app's own initialisation runs when its tab is first opened or after first frame.
- **Initializer phases**: `BEFORE_FIRST_FRAME` is an allowlist owned by the platform team (crash reporting, session restore); `AFTER_FIRST_FRAME` runs on background dispatchers with trace sections per owner, and truly optional work waits for idle.
- **Baseline Profiles** generated for the app and consumed from library modules, including a startup profile for DEX layout; a Macrobenchmark startup test in CI with a regression threshold, and Play vitals startup metrics in production.

### Evolving a monolith into this

Do not stop the world. A practical sequence over 12 to 18 months:

1. **Measure first**: build scans (configuration time, task times, cache hits), startup trace, crash ownership, merge conflicts per directory. These give before and after numbers.
2. **Introduce `build-logic` and the version catalog** before splitting anything. Every later module is then cheap to create.
3. **Extract leaf `core` modules**: utilities, logging, networking, design tokens. Few dependencies, immediate shared value.
4. **Move DI to Hilt with constructor injection** inside the monolith and stop new singletons. This makes later extraction a move, not a rewrite.
5. **Introduce navigation keys and the router** while everything is still in `:app`.
6. **Extract `api` modules before `impl`**: create `:feature:payments:api`, make the rest of the app depend on it, then move the payments code into `:feature:payments:impl`. New code goes into modules; old code moves when touched (the strangler fig pattern).
7. **Enforce rules as soon as the first modules exist**: dependency checks, CODEOWNERS, size and startup checks. Unenforced rules erode in weeks.
8. **Report progress** with the step 1 metrics.

> [!TIP]
> In the interview, say what you would do in the first 30 days: measure, publish the target architecture and dependency rules as an ADR, add convention plugins, extract one core module and one feature end to end as the reference implementation, and switch on the dependency check. A reference migration one team has completed persuades more than a diagram.

### Failure modes and edge cases

| Scenario | Correct handling |
| --- | --- |
| A team adds a dependency on another team's `impl` | CI dependency check fails the PR with the rule and the owner to talk to |
| An `api` change breaks consumers | Caught at compile time in the PR because affected modules build; owner and consumers review |
| Missing Hilt binding for a new interface | Compile-time error in `:app`, not a runtime crash |
| Two features register the same deep link path | Router startup check in a unit test fails on duplicate prefixes |
| A mini-app's backend is down | Kill switch hides the tab or shows maintenance; other mini-apps unaffected |
| A library silently adds a dangerous permission through manifest merge | CI compares merged manifest permissions with an allowlist |
| Startup regresses by 120 ms | Macrobenchmark gate fails; trace sections name the initializer and owner |
| On-demand module download fails | Feature screen shows retry and storage states; core flows never depend on it |
| Logout leaves user data in a singleton | Session component dropped; Dagger rejects a singleton that injects a session-scoped type, and an account-switch test catches singletons that cache user data by hand |
| Two teams ship different versions of one SDK | Version catalog and dependency locking reject it |
| A crash spike in the staged rollout | Halt rollout, attribute by module, flag off or hotfix through the release branch |

### Testing strategy at scale

- **Fakes over mocks**, published by the owning team in `:feature:x:testing` modules (or Gradle `testFixtures`), so consumers test against realistic behaviour and owners keep fakes in step with the real implementation.
- **Per-module JVM tests and screenshot tests** run on affected modules for every PR; instrumented tests are a thin smoke layer.
- **Graph tests**: a Hilt test in `:app` that injects every multibound set (entry installers, deep link handlers, initializers) and checks invariants: unique keys, unique deep link prefixes, initializers in allowed phases.
- **Contract tests for `api` modules**: the owner's tests run against the real implementation and the fake with the same cases, so the fake cannot drift.
- **Release candidate checks**: a smoke suite across mini-apps on a few device profiles (low-RAM, large screen, latest Android) before promoting from the internal track.

### Observability

- Every analytics event, log and crash carries the owning module or team, the app version and the flag state relevant to the screen.
- Per-team dashboards: crash and ANR rate, startup contribution, size contribution, flag exposure, funnel metrics.
- Developer productivity metrics owned by developer experience: local build times from build scans, CI queue time, flaky test rate, time from merge to production.

### Security and privacy across teams

- **Third-party SDKs** go through a platform review (what data they collect, their permissions, their startup cost, their native libraries) because every SDK lands in the same process with the same permissions.
- **Merged manifest checks**: exported components, permissions and queries are diffed in CI, since any library can add them through manifest merging.
- **Data safety form** is aggregated from per-module declarations kept next to the code, so a team adding data collection updates it in the same PR.
- **Session data** lives only in the session component and session-scoped storage, wiped on logout; the payments mini-app keeps its own security model (see the payments case study).

### Trade-offs to state

| Decision | Chosen | Alternative and why not |
| --- | --- | --- |
| Module boundary | `api` and `impl` per team, `core` platform | By layer (`data`, `domain`, `ui`) makes every feature change touch three modules and every team share them |
| Build system | Gradle with convention plugins, configuration and remote cache | Bazel needs a build team; justify with data |
| DI | Hilt with multibindings, compile-time graph | Koin is simpler but fails at run time; service locators hide dependencies |
| Navigation | Navigation 3 keys in `api`, shell owns back stacks | Nav2 string routes across modules are stringly typed; direct activity starts couple features |
| Dynamic delivery | A few on-demand modules where size is measured | Everything dynamic adds reflection, testing cost and no Hilt |
| Remote UI | Server-driven home and campaigns, WebView mini-apps for partners | Fully server-driven app is slow to build and debug, and executable code downloads break Play policy |
| Release | Weekly train, flags off for unfinished work | Team-specific release dates cannot work in one APK |

### What a senior answer adds

- Treats the organisation as the system: team boundaries, ownership, release process and enforcement tooling, not just a module diagram.
- Explains why `api` modules make builds faster (ABI-stable, compile avoidance, non-transitive R) and where the build time actually goes.
- Uses Hilt multibindings as the plugin mechanism and puts user data in a session scope that logout destroys.
- Knows Android-specific constraints: Play's code download policy, the inverted dependency and missing Hilt support in dynamic features, manifest merging, ContentProvider initialisation, 16 KB page sizes for native libraries.
- Puts budgets (size, startup, CI time) in CI with owners, because good intentions do not survive fifteen teams.
- Proposes an incremental migration with metrics, and staffs a platform team that serves feature teams rather than gating them.

## Code examples

### A convention plugin for feature `impl` modules

```kotlin
// build-logic/convention/src/main/kotlin/FeatureImplConventionPlugin.kt
import com.android.build.api.dsl.LibraryExtension
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.VersionCatalogsExtension
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.dependencies
import org.gradle.kotlin.dsl.getByType

class FeatureImplConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        // AGP 9 has built-in Kotlin: no org.jetbrains.kotlin.android plugin.
        pluginManager.apply("com.android.library")
        pluginManager.apply("org.jetbrains.kotlin.plugin.compose")
        pluginManager.apply("com.google.devtools.ksp")
        pluginManager.apply("com.google.dagger.hilt.android")
        pluginManager.apply("superapp.module.rules")          // dependency rule check, below

        extensions.configure<LibraryExtension> {
            compileSdk = 37
            defaultConfig { minSdk = 26 }
            buildFeatures { compose = true }
            testOptions { unitTests.isIncludeAndroidResources = true }
        }

        val libs = extensions.getByType<VersionCatalogsExtension>().named("libs")
        dependencies {
            add("implementation", project(":core:designsystem"))
            add("implementation", project(":core:navigation"))
            add("implementation", platform(libs.findLibrary("androidx-compose-bom").get()))
            add("implementation", libs.findLibrary("hilt-android").get())
            add("ksp", libs.findLibrary("hilt-compiler").get())
            add("testImplementation", project(":core:testing"))
        }
    }
}
```

A feature's own build file then needs only its identity and its `api` dependencies:

```kotlin
// feature/food/impl/build.gradle.kts
plugins { id("superapp.android.feature.impl") }

android { namespace = "com.superapp.food" }

dependencies {
    implementation(projects.feature.food.api)        // type-safe project accessors
    implementation(projects.feature.payments.api)    // allowed: another team's api
    // implementation(projects.feature.payments.impl) would fail verifyModuleDependencies
}
```

### Enforcing the dependency rules in Gradle

```kotlin
// build-logic/convention/src/main/kotlin/ModuleRules.kt
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.ProjectDependency
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.TaskAction

sealed interface ModuleKind {
    data object App : ModuleKind
    data object Core : ModuleKind
    data object Other : ModuleKind
    data class FeatureApi(val feature: String) : ModuleKind
    data class FeatureImpl(val feature: String) : ModuleKind
    data class FeatureTesting(val feature: String) : ModuleKind

    companion object {
        fun of(path: String): ModuleKind {
            val parts = path.trim(':').split(':')
            return when {
                path == ":app" -> App
                parts.first() == "core" -> Core
                parts.first() == "feature" && parts.size >= 3 -> when (parts.last()) {
                    "api" -> FeatureApi(parts[1])
                    "testing" -> FeatureTesting(parts[1])
                    else -> FeatureImpl(parts[1])
                }
                else -> Other
            }
        }
    }
}

fun isAllowed(from: ModuleKind, to: ModuleKind): Boolean = when (from) {
    ModuleKind.App, ModuleKind.Other -> true
    ModuleKind.Core -> to == ModuleKind.Core
    is ModuleKind.FeatureApi -> to == ModuleKind.Core || to is ModuleKind.FeatureApi
    is ModuleKind.FeatureImpl -> when (to) {
        is ModuleKind.FeatureImpl -> to.feature == from.feature   // split inside one team only
        ModuleKind.App -> false
        else -> true
    }
    is ModuleKind.FeatureTesting -> to !is ModuleKind.FeatureImpl && to != ModuleKind.App
}

@CacheableTask
abstract class VerifyModuleDependenciesTask : DefaultTask() {
    @get:Input abstract val modulePath: Property<String>
    @get:Input abstract val dependencyPaths: ListProperty<String>
    @get:OutputFile abstract val report: RegularFileProperty

    @TaskAction
    fun verify() {
        val from = ModuleKind.of(modulePath.get())
        val violations = dependencyPaths.get().filterNot { isAllowed(from, ModuleKind.of(it)) }
        report.get().asFile.writeText(violations.joinToString("\n"))
        if (violations.isNotEmpty()) {
            throw GradleException(
                "${modulePath.get()} must not depend on $violations. " +
                    "Depend on the owning team's :api module instead (see docs/adr/0003-module-rules.md)."
            )
        }
    }
}

class ModuleRulesPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        // Resolved lazily at configuration time into plain strings: configuration-cache safe.
        val deps = provider {
            configurations
                .filter { c -> listOf("implementation", "api", "compileOnly", "runtimeOnly").any { c.name.endsWith(it, ignoreCase = true) } }
                .flatMap { c -> c.dependencies.withType(ProjectDependency::class.java).map { it.path } }
                .distinct()
        }
        val projectPath = path                     // the project's path, not the task's
        val verify = tasks.register("verifyModuleDependencies", VerifyModuleDependenciesTask::class.java) {
            modulePath.set(projectPath)
            dependencyPaths.set(deps)
            report.set(layout.buildDirectory.file("reports/module-dependencies.txt"))
        }
        tasks.matching { it.name == "check" }.configureEach { dependsOn(verify) }
    }
}
```

The rule set fits on a screen, lives with the build, runs in every PR, and its error message tells the developer what to do instead. That is the difference between an architecture diagram and an architecture.

### Navigation 3 keys in `api` modules, entries contributed by `impl` modules

```kotlin
// :core:navigation
import androidx.navigation3.runtime.EntryProviderScope
import androidx.navigation3.runtime.NavKey

interface Navigator {
    fun navigate(key: NavKey)
    fun back()
}

/** Each impl module contributes one of these through a Hilt multibinding. */
interface EntryInstaller {
    fun EntryProviderScope<NavKey>.install(navigator: Navigator)
}

// :feature:food:api
import kotlinx.serialization.Serializable

@Serializable data class RestaurantKey(val restaurantId: String) : NavKey
@Serializable data object FoodHomeKey : NavKey

// :feature:payments:api
@Serializable data class CheckoutKey(val orderId: String) : NavKey

// :feature:food:impl
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet

internal object FoodEntries : EntryInstaller {
    override fun EntryProviderScope<NavKey>.install(navigator: Navigator) {
        entry<FoodHomeKey> { FoodHomeRoute(onRestaurant = { navigator.navigate(RestaurantKey(it)) }) }
        entry<RestaurantKey> { key ->
            RestaurantRoute(
                restaurantId = key.restaurantId,
                onCheckout = { orderId -> navigator.navigate(CheckoutKey(orderId)) },  // payments api only
            )
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal object FoodNavigationModule {
    @Provides @IntoSet fun entries(): EntryInstaller = FoodEntries
    @Provides @IntoSet fun deepLinks(): DeepLinkHandler = FoodDeepLinks
}
```

The shell installs every contribution without knowing which features exist:

```kotlin
// :app
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.navigation3.runtime.NavKey
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay

@Composable
fun SuperAppNavHost(installers: Set<EntryInstaller>, startKey: NavKey) {
    val backStack = rememberNavBackStack(startKey)          // the app owns the back stack
    val navigator = remember(backStack) {
        object : Navigator {
            override fun navigate(key: NavKey) { backStack.add(key) }
            // Never empty the stack: NavDisplay needs at least one entry.
            override fun back() { if (backStack.size > 1) backStack.removeLastOrNull() }
        }
    }
    NavDisplay(
        backStack = backStack,
        onBack = { backStack.removeLastOrNull() },
        entryDecorators = listOf(
            rememberSaveableStateHolderNavEntryDecorator(),
            rememberViewModelStoreNavEntryDecorator(),      // ViewModels per entry, not per activity
        ),
        entryProvider = entryProvider {
            installers.forEach { installer -> with(installer) { install(navigator) } }
        },
    )
}
```

A production shell keeps one back stack per tab, decides presentation per key (dialog and bottom sheet scenes), and passes scene strategies for list-detail on large screens. Keys are `@Serializable`, so `rememberNavBackStack` restores the stack after process death.

### A deep link router with owned prefixes

```kotlin
// :core:navigation
import android.net.Uri
import androidx.navigation3.runtime.NavKey
import javax.inject.Inject
import javax.inject.Singleton

interface DeepLinkHandler {
    val pathPrefixes: Set<String>           // first path segment(s) this team owns
    fun resolve(uri: Uri): NavKey?
}

@Singleton
class DeepLinkRouter @Inject constructor(
    handlers: Set<@JvmSuppressWildcards DeepLinkHandler>,
) {
    private val byPrefix: Map<String, DeepLinkHandler> = buildMap {
        for (handler in handlers) for (prefix in handler.pathPrefixes) {
            check(put(prefix, handler) == null) { "Deep link prefix '$prefix' is claimed twice" }
        }
    }

    fun route(uri: Uri): NavKey? {
        if (uri.scheme != "https" || uri.host != HOST) return null
        val prefix = uri.pathSegments.firstOrNull() ?: return null
        return byPrefix[prefix]?.resolve(uri)              // null means fallback screen
    }

    private companion object { const val HOST = "superapp.example" }
}

// :feature:food:impl
internal object FoodDeepLinks : DeepLinkHandler {
    override val pathPrefixes = setOf("food")
    override fun resolve(uri: Uri): NavKey? {
        val segments = uri.pathSegments                    // ["food", "r", "123"]
        return when {
            segments.size == 3 && segments[1] == "r" -> RestaurantKey(segments[2])
            segments.size == 1 -> FoodHomeKey
            else -> null
        }
    }
}
```

The duplicate-prefix `check` runs when Hilt first creates the router; a graph test that injects the router turns a collision into a failing PR instead of a production surprise.

### A session scope that logout destroys

```kotlin
// :core:session
import dagger.BindsInstance
import dagger.hilt.DefineComponent
import dagger.hilt.EntryPoint
import dagger.hilt.EntryPoints
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Provider
import javax.inject.Scope
import javax.inject.Singleton

@Scope @Retention(AnnotationRetention.BINARY) annotation class SessionScoped

// No access token here: tokens rotate, so the auth module's token store owns them.
data class UserSession(val userId: String)

@SessionScoped
@DefineComponent(parent = SingletonComponent::class)
interface SessionComponent

@DefineComponent.Builder
interface SessionComponentBuilder {
    fun session(@BindsInstance session: UserSession): SessionComponentBuilder
    fun build(): SessionComponent
}

/** Features read session-scoped objects through entry points on the current component. */
@EntryPoint
@InstallIn(SessionComponent::class)
interface SessionEntryPoint {
    fun session(): UserSession
}

@Singleton
class SessionManager @Inject constructor(
    private val builder: Provider<SessionComponentBuilder>,
) {
    @Volatile var component: SessionComponent? = null
        private set

    fun onLogin(session: UserSession) {
        component = builder.get().session(session).build()
    }

    fun onLogout() {
        component = null          // nothing here keeps @SessionScoped objects alive any more
    }

    fun currentSession(): UserSession? =
        component?.let { EntryPoints.get(it, SessionEntryPoint::class.java).session() }
}
```

Teams install `@Module`s in `SessionComponent` for carts, order history caches and anything else tied to a user. Dagger refuses to compile a `@Singleton` that injects a `@SessionScoped` type, because a parent component cannot see its child's bindings. What the compiler cannot catch is a singleton or a running coroutine that holds on to a value it read from `SessionManager`, so cancel the session's coroutine scope on logout and keep an account-switch test.

### Startup initializers with phases and owners

```kotlin
// :core:startup
import android.os.SystemClock
import androidx.tracing.trace
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import javax.inject.Inject

enum class InitPhase { BEFORE_FIRST_FRAME, AFTER_FIRST_FRAME }

interface AppInitializer {
    val owner: String                       // team, for budgets and dashboards
    val phase: InitPhase
    fun initialize()
}

interface StartupMetrics { fun record(owner: String, phase: InitPhase, millis: Long) }

class InitializerRunner @Inject constructor(
    private val initializers: Set<@JvmSuppressWildcards AppInitializer>,
    @ApplicationScope private val scope: CoroutineScope,
    @DefaultDispatcher private val background: CoroutineDispatcher,
    private val metrics: StartupMetrics,
) {
    /** Called from Application.onCreate. Allowlisted owners only, enforced by a test. */
    fun runBeforeFirstFrame() =
        initializers.filter { it.phase == InitPhase.BEFORE_FIRST_FRAME }.forEach(::timed)

    /** Called by the shell once the first frame is drawn. */
    fun onFirstFrameDrawn() {
        scope.launch(background) {
            initializers.filter { it.phase == InitPhase.AFTER_FIRST_FRAME }.forEach(::timed)
        }
    }

    private fun timed(initializer: AppInitializer) {
        val start = SystemClock.elapsedRealtime()
        trace("init:${initializer.owner}") { initializer.initialize() }   // visible in Perfetto
        metrics.record(initializer.owner, initializer.phase, SystemClock.elapsedRealtime() - start)
    }
}
```

`@ApplicationScope` and `@DefaultDispatcher` are qualifiers from the core module. A graph test injects the set and fails if an owner outside the allowlist uses `BEFORE_FIRST_FRAME`; a Macrobenchmark startup test with a threshold catches the rest.

### Downloading an on-demand mini-app

```kotlin
import android.content.Context
import com.google.android.play.core.splitinstall.SplitInstallException
import com.google.android.play.core.splitinstall.SplitInstallManagerFactory
import com.google.android.play.core.splitinstall.SplitInstallRequest
import com.google.android.play.core.splitinstall.SplitInstallSessionState
import com.google.android.play.core.splitinstall.SplitInstallStateUpdatedListener
import com.google.android.play.core.splitinstall.model.SplitInstallSessionStatus
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.conflate

sealed interface InstallState {
    data class Downloading(val bytes: Long, val total: Long) : InstallState
    data class NeedsConfirmation(val state: SplitInstallSessionState) : InstallState  // large download
    data object Installed : InstallState
    data object Canceled : InstallState
    data class Failed(val errorCode: Int) : InstallState
}

class OnDemandModules(context: Context) {
    private val manager = SplitInstallManagerFactory.create(context)

    fun isInstalled(module: String) = module in manager.installedModules

    fun install(module: String): Flow<InstallState> = callbackFlow<InstallState> {
        val listener = SplitInstallStateUpdatedListener { state ->
            if (module !in state.moduleNames()) return@SplitInstallStateUpdatedListener
            when (state.status()) {
                SplitInstallSessionStatus.DOWNLOADING ->
                    trySend(InstallState.Downloading(state.bytesDownloaded(), state.totalBytesToDownload()))
                SplitInstallSessionStatus.REQUIRES_USER_CONFIRMATION ->
                    trySend(InstallState.NeedsConfirmation(state))
                SplitInstallSessionStatus.INSTALLED -> { trySend(InstallState.Installed); close() }
                SplitInstallSessionStatus.FAILED -> { trySend(InstallState.Failed(state.errorCode())); close() }
                SplitInstallSessionStatus.CANCELED -> { trySend(InstallState.Canceled); close() }
                else -> Unit
            }
        }
        manager.registerListener(listener)
        manager.startInstall(SplitInstallRequest.newBuilder().addModule(module).build())
            .addOnSuccessListener { sessionId ->
                // 0 means already installed: no session, so the listener never fires.
                if (sessionId == 0) { trySend(InstallState.Installed); close() }
            }
            .addOnFailureListener { e ->
                trySend(InstallState.Failed((e as? SplitInstallException)?.errorCode ?: -1))
                close()
            }
        awaitClose { manager.unregisterListener(listener) }
    }.conflate()                  // slow collector: skip old progress, never lose the final state
}
```

Once installed, the base finds the feature's entry point by reflection on a class name declared in the feature's `api` contract (kept by an R8 rule), and the feature's activities call `SplitCompat.install`. That extra machinery is why on-demand modules are the exception.

## Pitfalls and interview traps

> [!TRAP]
> **Modularising by layer.** `:data`, `:domain` and `:ui` modules shared by every team mean every feature change touches three shared modules, every team edits the same files, and a change in `:domain` recompiles everything. Modularise by feature and team, with layers inside a feature if the team wants them.

> [!TRAP]
> **Fat `api` modules.** Putting screens, repositories or Retrofit services in `api` makes it change constantly, so every consumer recompiles on every change and the boundary buys nothing. `api` holds keys, interfaces and small models.

> [!TRAP]
> **Using `api(...)` dependencies "to make it compile".** It leaks transitive dependencies into every consumer's compile classpath, breaks compile avoidance and hides real dependencies. Default to `implementation`; let the Dependency Analysis plugin flag misuse.

> [!TRAP]
> **Making every feature a dynamic feature module.** It inverts dependencies, drops Hilt, adds reflection and testing cost, and gives no size benefit for install-time delivery. Dynamic delivery is for a few large, rarely used features with measured size impact.

> [!TRAP]
> **Downloading mini-app code at run time.** Play policy forbids an app from Play loading executable code (DEX, JAR, `.so`) from outside Play. Server-driven UI must stay data; web mini-apps run JavaScript in a WebView with a narrow bridge.

> [!WARNING]
> **Every team initialising its SDKs in `Application.onCreate` or through ContentProviders.** Startup grows by tens of milliseconds per team until Play vitals flag it. Remove auto-initialising providers, run initialisers by phase, and gate startup in CI.

> [!WARNING]
> **Rules without enforcement.** A dependency rule in a wiki erodes within weeks. Put module rules, size budgets, startup budgets and flag expiry in CI with messages that say what to do instead.

## Interview questions

### Q1. Why use `api` modules instead of letting features depend on each other?

Because they make team boundaries and build speed work together. Rides depends on `:feature:payments:api`, which contains keys, interfaces and small models, never on `:feature:payments:impl`. Payments can change its implementation freely without recompiling rides, since Kotlin only recompiles consumers when a dependency's ABI changes. Changing the `api` is a deliberate, reviewed act seen by consumers. And `impl` modules can be swapped for fakes in tests and sample apps, so each team runs its mini-app without building the others.

### Q2. How does rides open payments checkout without importing the payments implementation?

Payments defines `CheckoutKey` as a serialisable `NavKey` in its `api` module. Rides adds that key to the back stack through a `Navigator` interface from `core-navigation`. The payments `impl` contributes an entry installer through a Hilt `@IntoSet` binding that maps `CheckoutKey` to its screen, and the shell's `NavDisplay` installs all contributions. When rides needs the result, I prefer a `suspend fun checkout(request): CheckoutOutcome` on a payments `api` interface, so the contract is typed and testable instead of an event bus.

### Q3. Why Navigation 3 for a modular super app?

Because the app owns the back stack as a plain list of keys. That fits module boundaries: keys live in `api` modules, entries are contributed by `impl` modules, and the shell decides presentation, per-tab back stacks and predictive back. Keys are `@Serializable`, so the stack survives process death, and scenes handle list-detail on large screens. Nav2 with type-safe routes works too and is in many codebases, but it is in maintenance mode, and its graph-builder model makes the shell know more about each feature.

### Q4. How do you do dependency injection across 15 teams?

Hilt with constructor injection inside features, `@Binds` from internal implementations to `api` interfaces in each `impl` module, and multibindings as the plugin mechanism for navigation entries, deep link handlers and initializers. Scopes: singleton for app services, a custom session component rebuilt on login and dropped on logout, and ViewModel scope for screens. The compile-time graph check in `:app` is the main reason to choose Hilt at this scale: a missing binding fails the build. The costs are aggregation in the app module and no support for dynamic features, which I handle with Dagger component dependencies and `@EntryPoint`.

### Q5. Builds take 25 minutes clean and several minutes incremental. What do you do?

Measure with build scans first: configuration time, the slowest tasks, cache misses. Typical wins in order: convention plugins and the configuration cache to remove configuration cost; KSP instead of kapt; a remote build cache filled by CI; splitting the monolith along feature lines with small `api` modules so most changes recompile one module; `implementation` instead of `api`; non-transitive R classes; and moving code generation out of hot modules. I report incremental build time for a one-line change in a feature as the headline metric, because that is what developers feel every few minutes.

> [!SENIOR]
> Explain where time goes, not just the tricks: configuration scales with module count and script complexity, compilation scales with how far an ABI change ripples, and parallelism depends on graph width. Then show the metric you would track weekly.

### Q6. How do you keep CI fast and reliable with 200 PRs a day?

Affected-only builds and tests from the project graph, so a rides change runs rides tests and a `core-network` change runs nearly everything. A remote build cache shared by CI and developers. A merge queue so `main` stays green. Most UI coverage as JVM screenshot tests; instrumented tests only for smoke flows, sharded on managed devices. Flaky tests quarantined automatically and assigned to owners. And CI time is owned by a developer-experience team with a dashboard, because it degrades silently as headcount grows.

### Q7. How does a weekly release train work when one team is not ready?

The train leaves on time. A feature that is not ready is merged behind a flag that is off, so it ships dark and turns on later without a release. Monday the release branch is cut, it goes to the internal track and QA, then closed testing, then a staged production rollout that can be halted on crash, ANR or business metric regressions. Teams can block only for regressions. Hotfixes are cherry-picked onto the release branch, never shipped from `main`. A rotating release captain runs it with automation for version codes, notes and Play uploads.

### Q8. How do you attribute crashes and regressions to teams?

Package names follow module ownership, so after R8 retrace the first in-app frame of a stack trace maps to a module and a team through a module manifest. Crashes in core modules go to the platform team with the calling feature attached. Analytics events and logs carry the owning module. Per-team dashboards show crash and ANR rate, startup and size contribution for each release, and the owning team is on call for its mini-app during the staged rollout.

### Q9. How do you stop cold start from creeping up as teams add features?

A mechanism plus a budget. Auto-initialising ContentProviders from SDKs are removed in the merged manifest. Teams contribute initializers with an owner and a phase; before-first-frame is an allowlist the platform team owns, everything else runs after the first frame on background dispatchers with trace sections. Registration of routes and handlers is lazy. Baseline Profiles cover startup. A Macrobenchmark startup test in CI fails on regression and the trace names the owner; Play vitals confirm in production.

### Q10. When would you use Play Feature Delivery in a super app?

For a few large, rarely used features where the size saving is measured: a video editor, AR try-on, or a mini-app available only in some countries through conditional delivery. Not as the default way to modularise, because dynamic features depend on the base (entry points by reflection or `ServiceLoader`), Hilt does not support them, they need `SplitCompat`, and downloads can fail or need user confirmation. Large data such as ML models or map tiles usually belongs in Play Asset Delivery instead.

### Q11. Can mini-apps be updated without a Play release?

Content and layout can, code cannot. Server-driven UI changes home and campaign surfaces with a versioned component catalogue rendered natively. Partner mini-apps can be web apps in a WebView container, because Play allows JavaScript in a WebView, with a narrow bridge built on `addWebMessageListener` and an origin allowlist; payments always go through the native payments `api`. Downloading DEX, JAR or native code from outside Play is against Play policy, so native mini-apps ship in the binary and evolve behind flags.

### Q12. How would you migrate a 40-engineer monolith without stopping feature work?

Measure first, then add `build-logic` and the version catalog, extract leaf core modules, move to Hilt constructor injection inside the monolith, introduce navigation keys and the router while everything is still in `:app`, then extract `api` modules before `impl` modules, one feature at a time (strangler fig). Turn on the dependency rule check as soon as the first modules exist. One team does the reference migration end to end, and progress is reported with the same metrics measured at the start.

### Q13. What does the platform team own, and how do you stop it becoming a bottleneck?

It owns the shell, core modules, build logic, CI checks, the design system and release automation. To avoid becoming a gate, it works like a product team: published roadmap, office hours, migration guides, deprecation windows, automated migrations for breaking changes, and a contribution model where feature teams propose changes to core modules. Ownership of feature code stays with feature teams; the platform enforces boundaries through tools, not through reviews of every PR.

### Q14. How do you make logout and account switching safe in a modular app?

User-specific state lives only in a session-scoped Hilt component created on login and discarded on logout, together with its coroutine scope, so nothing in the graph keeps cached carts or history alive. Tokens are deleted from the token store. Persistent stores are partitioned by user or wiped on logout through a platform `SessionCleaner` that each feature contributes to by multibinding. Unique WorkManager jobs tied to the session are cancelled by tag. Dagger refuses to compile a singleton that injects a session-scoped type; for singletons that cache user data by hand, an instrumented test logs in as one user, switches to another, and checks no screen shows the first user's data.

> [!SENIOR]
> Point out that this is a design-for-correctness problem across 15 teams: no amount of code review catches every singleton cache. The scope structure and the account-switch test make the leak impossible or loud.

## Problem solving

### Problem 1: Compute affected modules for a pull request

Given the project dependency edges (`from` depends on `to`) and the set of modules containing changed files, return every module whose tests must run: the changed modules and everything that depends on them, directly or transitively.

#### Solution

```kotlin
fun affectedModules(
    edges: List<Pair<String, String>>,         // from depends on to
    changed: Set<String>,
): Set<String> {
    // Reverse graph: for each module, who depends on it.
    val dependents = HashMap<String, MutableList<String>>()
    for ((from, to) in edges) dependents.getOrPut(to) { mutableListOf() }.add(from)

    val affected = LinkedHashSet<String>(changed)
    val queue = ArrayDeque(changed)
    while (queue.isNotEmpty()) {
        val module = queue.removeFirst()
        for (dependent in dependents[module].orEmpty()) {
            if (affected.add(dependent)) queue.addLast(dependent)
        }
    }
    return affected
}

// affectedModules(
//     listOf(":feature:rides:impl" to ":feature:payments:api", ":app" to ":feature:rides:impl",
//            ":feature:payments:impl" to ":feature:payments:api"),
//     setOf(":feature:payments:api"),
// ) == setOf(":feature:payments:api", ":feature:rides:impl", ":app", ":feature:payments:impl")
```

Breadth-first search over the reverse graph, O(V + E). It shows why `api` stability matters: a change to `:feature:payments:api` affects every consumer, while a change to `:feature:payments:impl` affects only itself and `:app`. Production tools add file-to-module mapping, treat changes to build logic or the version catalog as "affects everything", and cache the graph.

### Problem 2: Detect a dependency cycle and give a build order

Given the same edges, return modules in an order where every module comes after its dependencies, or report a cycle with the modules involved.

#### Solution

```kotlin
sealed interface BuildOrder {
    data class Ordered(val modules: List<String>) : BuildOrder
    data class Cycle(val involved: Set<String>) : BuildOrder
}

fun buildOrder(modules: Set<String>, edges: List<Pair<String, String>>): BuildOrder {
    val remainingDeps = modules.associateWith { 0 }.toMutableMap()
    val dependents = HashMap<String, MutableList<String>>()
    for ((from, to) in edges) {
        remainingDeps[from] = (remainingDeps[from] ?: 0) + 1
        remainingDeps.putIfAbsent(to, 0)          // a dependency missing from `modules` is not a cycle
        dependents.getOrPut(to) { mutableListOf() }.add(from)
    }
    val ready = ArrayDeque(remainingDeps.filterValues { it == 0 }.keys.sorted())
    val order = mutableListOf<String>()
    while (ready.isNotEmpty()) {
        val module = ready.removeFirst()
        order += module
        for (dependent in dependents[module].orEmpty()) {
            val left = remainingDeps.getValue(dependent) - 1
            remainingDeps[dependent] = left
            if (left == 0) ready.addLast(dependent)
        }
    }
    return if (order.size == remainingDeps.size) BuildOrder.Ordered(order)
    else BuildOrder.Cycle(remainingDeps.filterValues { it > 0 }.keys)
}
```

Kahn's algorithm, O(V + E): modules with no unbuilt dependencies are built first; anything never reaching zero is in or behind a cycle. Gradle refuses cyclic project dependencies, but cycles appear in disguise across `api` modules or through test fixtures, and the reported set tells the owners where to cut. The order's layers also show graph width: many modules ready at once means a parallel build; a long chain means a serial one.

## Recap

- The system is the codebase, build, release process and organisation; boundaries follow teams.
- Feature `api` modules hold keys, interfaces and small models; `impl` modules depend only on `api` and `core`; only `:app` sees `impl`.
- Convention plugins, version catalog, configuration and remote build cache, KSP, `implementation` by default, non-transitive R.
- Navigation 3 keys in `api`, entry installers and deep link handlers contributed through Hilt multibindings, one shell owning back stacks.
- Hilt for a compile-time graph, a session component that logout destroys, Dagger entry points for the rare dynamic feature.
- Play Feature Delivery for a few large, rarely used features; server-driven UI and WebView mini-apps for content, never downloaded code.
- Startup and size budgets with owners, enforced in CI by Macrobenchmark and size checks.
- Affected-only CI, merge queue, screenshot tests, flaky quarantine.
- Weekly train through Play tracks with staged rollout and flags; teams block only for regressions.
- Migrate incrementally: measure, build logic, core modules, DI, navigation, `api` before `impl`, enforce early.
