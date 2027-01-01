---
title: "Design a Modular White-Label Super App"
summary: One Flutter codebase shipping many branded apps and hosting many feature teams, covering package layout, build-time versus runtime tenant configuration, design tokens per brand, feature flags per tenant, module contracts and deep link routing, mini-app options, the multi-tenant build pipeline, module versioning, performance and governance.
level: senior
tags: [system-design, white-label, modularization, design-system, feature-flags, ci-cd, super-app, go-router]
checked: 2026-12-23
---

## Overview

> "Your company sells a mobile platform to large enterprise clients. Each client gets its own branded app in the stores, with its own name, icon, colours, login provider and a different subset of features: loyalty, payments, store locator, ordering, support chat, employee tools. Ten feature teams build those features. Some clients want partner mini-apps inside their app. Design the architecture so you can ship 40 branded apps from one codebase, and grow to 100."

This is a **platform** design question. There is little realtime or offline complexity; the difficulty is **variation at scale**: many brands, many feature combinations, many teams, many store accounts, one codebase. Interviewers use it to test whether you can design boundaries (packages, contracts, configuration layers), a build and release pipeline that does not collapse at 80 binaries per release, and governance that keeps ten teams from turning the code into a monolith.

The core idea: **a stable platform core, features as independent packages behind contracts, and every difference between tenants expressed as configuration, split deliberately between build time and runtime.** No tenant-specific `if` statements in feature code.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption |
| --- | --- | --- |
| How deep is customisation: theme only, or custom screens per tenant? | Custom screens break the "configuration only" model | Theme, copy, feature set and flows are configurable; custom code per tenant only through extension points, rarely |
| Whose store accounts? | Signing, access, release ownership, and App Store guidelines 4.2.6 and 4.3, which reject template apps not submitted by the content's provider | The client's own developer accounts |
| Same version for all tenants? | Release train vs per-tenant branches | One release train; tenants can pin for a limited time |
| Who builds mini-apps: internal teams or third parties? | Compiled modules vs sandboxed web or server-driven content | Internal teams compiled in; selected partners as sandboxed web mini-apps |
| Per-tenant backends or one multi-tenant backend? | Endpoints, auth, data isolation | Multi-tenant backend with per-tenant endpoints for some clients; per-tenant identity providers |
| Regulatory differences? | Some features must not even be in the binary in some markets | Yes, payments and crypto-related features vary by market |

### Functional requirements

1. Build a branded app per tenant: name, bundle ID, icons, splash, colours, typography, copy, store metadata.
2. Enable a subset of feature modules per tenant, with per-tenant configuration of each module.
3. Per-tenant authentication (OIDC or SAML through the tenant's identity provider) and backend endpoints.
4. Feature flags and kill switches per tenant and per segment.
5. Navigation and deep links between modules; universal links and app links per tenant domain.
6. Host partner mini-apps with a controlled bridge to platform capabilities.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Onboarding a new tenant | Under one week, no feature code changes |
| Release cadence | Every two weeks for all tenants |
| Build time per release | All binaries built and smoke-tested within a working day |
| App size | Each tenant ships only the modules and assets it uses; budget agreed per tenant |
| Cold start | Independent of the number of modules in the codebase |
| Team autonomy | A feature team can build, test and release changes to its module without touching others |
| Isolation | One tenant's binary contains no other tenant's config, secrets or assets |

### Back-of-envelope numbers

Assumptions:

- 40 tenants x 2 platforms = **80 store binaries per release**, growing to 200 at 100 tenants.
- A clean release build takes 10 to 20 minutes on CI. 80 builds sequentially is 13 to 27 hours, so the pipeline must parallelise and cache. macOS runners are the bottleneck and the main CI cost.
- About 30 feature modules; a typical tenant enables 10 to 15.
- Brand assets: icons, splash, illustrations and fonts, roughly 1 to 5 MB per brand. Shipping all brands' assets in every binary would add 40 to 200 MB; each binary must contain only its own brand.
- Runtime config per tenant: 10 to 50 KB of JSON (enabled modules, module settings, copy overrides, flags), fetched at startup and cached.
- 10 feature teams plus a platform team of 4 to 8 engineers.

### Out of scope

The backend multi-tenancy model, billing of tenants, the web admin console for tenants (other than as the source of runtime config).

## High-level architecture

```mermaid
flowchart TD
  subgraph SHELL["Generated tenant shell"]
    MAIN["Entry point and tenant build config"]
    NATIVE["Native project config: bundle id, icons, signing, links"]
    ASSETS["Brand assets for this tenant only"]
  end
  subgraph CORE["Platform core packages"]
    HOST["Module host and registry"]
    ROUTER["Router assembly and deep links"]
    DS["Design system and brand tokens"]
    NET["Networking, auth, tenant endpoints"]
    CFG["Tenant config and feature flags"]
    OBS["Analytics, logging, crash reporting"]
    BRIDGE["Mini-app bridge"]
  end
  subgraph FEAT["Feature module packages"]
    F1["loyalty"]
    F2["payments"]
    F3["store_locator"]
    F4["support_chat"]
  end
  subgraph API["Contract packages"]
    C1["payments_api"]
    C2["identity_api"]
  end
  MAIN --> HOST
  HOST --> FEAT
  FEAT --> CORE
  FEAT --> API
  CFG --> CS["Tenant config service"]
  NET --> BFF["Backend for frontend, per tenant routing"]
  NET --> IDP["Tenant identity provider"]
  BRIDGE --> WEB["Partner web mini-apps"]
  OBS --> TEL["Telemetry with tenant and module tags"]
```

What to say while drawing:

- **Tenant shells are generated**, not hand-written: a thin entry point, native project configuration and the brand's assets, produced by a generator from a tenant manifest.
- **The platform core** owns cross-cutting concerns: module host, router, design system, networking and auth, config and flags, observability, the mini-app bridge.
- **Feature modules** depend on core and on **contract packages**, never on each other's implementation.
- **Configuration has two layers**: build time (identity, signing, which code is compiled in) and runtime (which compiled modules are active, settings, copy, flags).

## How it works under the hood

### Repository and package layout

| Folder | Contents |
| --- | --- |
| `pubspec.yaml` at the root | Pub workspace root (Dart 3.6+) or Melos configuration |
| `apps/host_app/` | The one Flutter app that every tenant build uses |
| `packages/core_*` | `core_design_system`, `core_network`, `core_config`, `core_router`, `core_observability`, `core_module_host` |
| `features/<name>/` | One package per feature: `loyalty`, `payments`, `store_locator`, `support_chat` |
| `features/<name>_api/` | Contract packages: interfaces and models only, for example `payments_api` |
| `tenants/<tenant>.yaml` | Tenant manifests: identity, store accounts, domains, modules, brand |
| `brands/<tenant>/` | Icons, splash, fonts and design token JSON for one brand |
| `tooling/` | Generator scripts and Mason bricks for tenant shells and new modules |

Two ways to produce many apps:

| Approach | How | Works up to | Problems |
| --- | --- | --- | --- |
| Flavors per tenant | One Gradle product flavor and one Xcode scheme and configuration per tenant | About 5 to 10 tenants | Gradle and Xcode files explode, merge conflicts, every tenant's native config sits in one app project, slow sync |
| Generated configuration per build | One app; CI generates native config, assets and a Dart define file for one tenant before building | Hundreds | Needs a generator and validation; local development uses a "current tenant" switch |

At 40 to 100 tenants, **generate per build**. Flavors are still useful for environments (dev, staging, prod), which are few and fixed.

### Build-time versus runtime configuration

| Setting | Build time | Runtime | Why |
| --- | --- | --- | --- |
| Bundle ID, app name, icons, splash | Yes | | The store and OS read them before your code runs |
| Signing identities, push credentials, Firebase or analytics project files | Yes | | Per tenant account |
| Associated domains, app links, URL schemes | Yes | | Declared in native config and verified by domain files |
| Which modules are compiled into the binary | Yes | | App size, store review, legal exclusion per market |
| Brand tokens (colours, typography, radii) | Yes, as defaults | Optional overrides | Must render offline on first launch; small tweaks without a release |
| Which compiled modules are active, order of tabs | | Yes, with compiled defaults | Enable a module for a tenant without a store release |
| Module settings, copy, legal texts, links | | Yes | Changed by tenant admins |
| Feature flags, experiments, kill switches | | Yes | Operational control |
| Backend endpoints | Yes, as defaults | Yes, with care | Endpoint changes at runtime must be signed or come from a trusted config service |

Rules:

- **Compile-time exclusion uses `const` values** from `--dart-define-from-file`, so disabled modules are tree-shaken. A runtime flag only hides code; the code still ships, increases size, and is visible to store review and reverse engineering.
- **Every runtime setting has a compiled default**, so a first launch without network works.
- **Runtime config is validated against a schema** in the config service and in the app; invalid config falls back to the last valid cached version, not to a crash.

> [!SENIOR]
> The senior framing: every tenant difference must land in exactly one of four places, chosen on purpose. Generated native config for identity, `const` defines for what is compiled in, runtime config for what tenant admins change, and platform extension points for the rare genuinely custom behaviour. If a request does not fit one of the four, it is a platform feature to design, not a tenant `if` to add.

### Design system and theming per brand

- **Tokens, not themes in code**: each brand has a token file (colour roles, typography scale and font families, spacing, radii, elevation, motion durations). A generator turns token JSON into Dart: a `ColorScheme`, a `TextTheme`, and `ThemeExtension` classes for tokens that Material does not model (brand gradients, illustration style, corner style).
- **Components consume tokens only.** No hard-coded colours, fonts or radii in feature code; a lint rule or a CI grep enforces it.
- **Light and dark** token sets per brand, generated and checked together.
- **Automated accessibility checks** in CI: every brand's foreground and background token pairs must meet WCAG AA contrast (4.5 to 1 for body text). Brands supply their palette; the pipeline rejects one that fails rather than shipping an unreadable app.
- **Golden tests** for each component against a small set of representative brands (light, dark, a high-contrast brand, one with a large-x-height font), not against all 40, plus a per-tenant screenshot smoke test.
- **Fonts**: licensed per brand, bundled only in that brand's binary, subset where licences allow.
- With Flutter 3.50 the Material and Cupertino widgets move to standalone packages (`material_ui` and `cupertino_ui`); the design system package is the single place that depends on them, which keeps that migration contained.

### Feature flags per tenant

Resolution order, from least to most specific:

```mermaid
flowchart LR
  A["Compiled default"] --> B["Global rollout"]
  B --> C["Tenant entitlement"]
  C --> D["Tenant setting"]
  D --> E["Segment or experiment"]
  E --> F["Kill switch override"]
```

- **Entitlements** (what the tenant paid for) are different from **release toggles** (is the feature ready). Keep them as separate concepts so a release toggle cannot accidentally enable an unpaid module.
- **Kill switches** win over everything and can be scoped to tenant, platform, app version and module.
- **Entitlements and kill switches are gates, not overrides**: they can only turn a module off. A tenant setting, segment or experiment later in the chain never enables something the tenant has not paid for.
- Flags are evaluated by the platform core and exposed to modules through a small interface; modules never read the raw config.
- Config changes roll out in stages (one internal tenant, then 10 percent of tenants, then all), because a bad config is a production change without a release.

### Module contracts and the module host

Each feature is a package that exposes one entry object implementing a contract defined in core:

- `id`, display metadata, and the routes it contributes.
- Deep link patterns it handles.
- Navigation entries it offers (tab, menu item, home card), each with an order hint.
- Dependencies on platform services, declared and injected by the host.
- An `initialize` hook that runs **lazily**, the first time the module is used, not at app startup.
- Required capabilities (camera, location, payments) so the host can check permissions and entitlements.

The **registry is generated at build time** from the tenant manifest: Flutter has no runtime reflection on mobile, and a generated list whose entries are guarded by `const` flags lets the compiler tree-shake modules that are not included.

**Cross-module communication**:

- Through **contract packages** (`payments_api` defines `PaymentLauncher` and its models), implemented by the owning module and resolved through the host's service registry. The loyalty module can launch a payment without importing the payments implementation.
- Through **navigation by route name** with typed arguments defined in the contract package.
- Through a small **event bus** for broadcast facts (user logged out, tenant config changed), never for request and response.

### Routing and deep links

- The host builds a single `GoRouter` from all compiled modules' routes; a redirect blocks the inactive ones, so a module can be switched on or off while the app runs. Each module's routes live under its own path prefix (`/loyalty/...`, `/payments/...`) to avoid collisions.
- A top-level `redirect` enforces cross-cutting rules: authentication, module entitlement (route belongs to a disabled module goes to a "not available" page or home), forced update.
- Tabs are a `StatefulShellRoute` whose branches come from the navigation entries of active modules, ordered by tenant config. The branches are fixed when the router is created, so a new tab layout normally applies at the next launch.
- **Deep links per tenant**: each tenant has its own domain for universal links and app links (`apple-app-site-association` and `assetlinks.json` hosted per tenant domain), generated with the native config. The path part is shared across tenants, so one routing table serves all.
- Unknown or disabled routes from old links resolve to a safe page, never a crash.

### Mini-apps: what can run inside the host

A super app hosts features from many teams and sometimes from partners. Options:

| Option | Who it suits | Strengths | Limits |
| --- | --- | --- | --- |
| Compiled Dart modules | Internal teams | Native performance, full design system, type-safe contracts | Ship with the app's release train; cannot be added after release |
| Web mini-apps in a WebView with a JavaScript bridge | Partners, fast-changing content | Independent release, sandboxed, any web stack | Web performance and look, bridge must be carefully permissioned |
| Server-driven UI | Simple forms, promotions, content pages | Changes without a release, native rendering | Limited to the component catalogue, needs versioning for old clients |
| Code push for the host's own Dart code (for example Shorebird) | Hot fixes of our own code | Fast fixes without store review | Must stay within store policies; not a way to add third-party features |
| Android deferred components | Large optional modules on Android | Download Dart code on demand through Play Feature Delivery | Android only; iOS has no equivalent, so it cannot be the cross-platform design |

App Store rules (guideline 2.5.2) do not allow downloading new executable code that changes an app's features. The exception is HTML5 and JavaScript mini apps, under the extra rules of guideline 4.7. On iOS Flutter's release code is compiled ahead of time anyway. So **third-party mini-apps are web or server-driven**, and native-quality mini-apps are **internal modules compiled in**.

The **mini-app bridge** exposes a narrow, versioned, permission-checked API to web mini-apps: get a scoped token for the partner (never the user's main token), open a payment sheet hosted by the platform, read limited profile fields with user consent, navigate to host routes, close. Every call is checked against the partner's declared and approved permissions and logged. On iOS, guideline 4.7.2 requires Apple's permission before the bridge exposes native platform APIs to mini-apps.

### The build pipeline for many branded apps

```mermaid
flowchart LR
  M["Tenant manifests"] --> V["Validate schema and assets"]
  V --> G["Generate shell: native config, icons, splash, define file"]
  G --> B["Build matrix: tenant by platform"]
  B --> S["Smoke test each binary"]
  S --> U["Upload to store tracks per tenant account"]
  U --> R["Staged rollout per tenant"]
```

- **Tenant manifest** (YAML in the repo): identity, store accounts, modules, brand, domains, environments. Schema-validated in CI on every change.
- **Generator**: a Mason brick or a Dart script that writes the native config (bundle ID, display name, entitlements, associated domains), places icons and splash assets (tools such as `flutter_launcher_icons` and `flutter_native_splash` can generate platform icon sets), copies only this brand's assets and fonts, and writes the Dart define file.
- **Build matrix**: one job per tenant and platform, run in parallel. Cache the pub cache, Gradle caches and Swift packages; build Android on Linux runners and iOS on a pool of macOS runners. With 10 macOS runners and 15-minute builds, 40 iOS builds take about an hour.
- **Signing**: per tenant credentials stored in a secrets manager; iOS certificates and profiles managed with a tool such as fastlane match; store upload through App Store Connect and Google Play API keys scoped per tenant account.
- **Smoke tests per binary**: install on an emulator or simulator, launch, assert brand name and primary colour on the first screen, assert the right modules are present. Catches broken generation before the store does.
- **Release**: one version number across tenants, staged rollout per tenant, and the ability to halt one tenant without affecting others. Store metadata and screenshots are generated per tenant too.
- **Only rebuild when needed**: config-only changes go through the config service with no build; asset changes for one tenant rebuild only that tenant between releases.

### Versioning modules

- **Monorepo at a single version** (all packages at HEAD, released together) is the simplest and the right default for internal teams: no compatibility matrix, atomic refactors across modules, one CI.
- **Independently versioned packages** (private package registry, semantic versioning) give team autonomy and let tenants pin module versions, at the cost of a compatibility matrix, diamond dependency conflicts and slower cross-cutting changes. Use it when modules come from separate organisations.
- Either way, **contract packages change slowly**: additive changes only, deprecations marked with `@Deprecated` and a removal release, breaking changes through an RFC.
- Module manifests declare the minimum core version they need; the host refuses to build an incompatible combination.

### Performance with many features

- **Startup is independent of module count**: the host registers modules (cheap metadata) at startup and initialises a module only when its first route opens or its home card becomes visible. Heavy services (maps, chat sockets, payment SDKs) start lazily.
- **Compile out what a tenant does not use**: `const` module flags from the define file mean excluded modules and their dependencies are tree-shaken. Native SDK dependencies of excluded plugins are harder: a plugin listed in `pubspec.yaml` is linked even if unused, so the generator also writes the tenant's dependency list and leaves the module's import and entry out of the registry, or the module's native SDK is behind its own plugin package that is only added when the module is enabled.
- **Deferred loading** with `deferred as` reduces initial download on web and on Android through deferred components; on iOS all code is in the binary, so do not rely on it for iOS size.
- **Assets per brand**: only the tenant's brand assets are copied into the build; Flutter's flavor-conditional assets help for small sets, the generator for large ones.
- **Measure per tenant**: app size with `flutter build appbundle --analyze-size --target-platform android-arm64` (or `flutter build ipa --analyze-size`), cold start and memory on reference devices, with budgets in CI that fail the build when a tenant's binary grows beyond its budget.

### Governance for many teams

- **Ownership**: each package has a `CODEOWNERS` entry; the platform team owns core, the design system and the pipeline.
- **Dependency rules enforced by CI**: features may depend on core and contract packages, never on other features; core may not depend on features. A script checks every `pubspec.yaml` and import graph.
- **Module certification checklist** before a module can be enabled for any tenant: accessibility, localisation and right-to-left, analytics events in the shared schema, performance budget, offline and error states, security review for data handling, golden tests against representative brands.
- **RFCs** for contract changes and new cross-cutting dependencies.
- **Shared quality gates**: analyzer with shared lint rules, formatting, tests and coverage per package, size and start-up budgets.
- **Release train**: feature freeze, stabilisation, staged rollout; modules not ready ship behind release toggles.
- **On-call and incidents**: crashes and errors are attributed to modules by package path in stack traces and by module tags on logs; the owning team is paged; per-tenant status communication goes through account managers.

### Security and tenant isolation

- One binary per tenant contains only that tenant's configuration, keys and assets; the generator never copies others.
- Per-tenant identity: OIDC with PKCE through the system browser (for example via an AppAuth-based plugin), tenant issuer and client ID from build config; SAML tenants go through a broker that speaks OIDC to the app.
- Tokens are scoped to the tenant; the backend enforces tenant isolation on every request using claims, never a header the app could change.
- Runtime config is fetched over TLS from a trusted service and, if it can change endpoints, is signed.
- Mini-apps get scoped partner tokens and a permissioned bridge.

### Observability

| Dimension | Why |
| --- | --- |
| Tenant, module, app version, platform on every event and crash | Route issues to the right team and client |
| Per-tenant crash-free rate, start-up time, app size | Contract and SLA reporting per client |
| Module-level errors and performance budgets | Accountability per feature team |
| Config version applied on the device | Correlate incidents with config changes |
| Flag evaluations and kill switch activations | Audit and debugging |

### Testing

- Unit and widget tests per module against fakes of core services.
- Contract tests: every implementation of a contract package passes a shared test suite.
- Golden tests per component for representative brands, and per-tenant screenshot smoke tests.
- Config schema tests and a "render every tenant's home screen" test in CI using each tenant's manifest and default config.
- Router tests: every route of every module reachable; deep links resolve for each tenant domain.
- End-to-end tests for the top journeys on a few tenants with the most modules.

## Code examples

### Tenant build configuration from a define file

A tenant define file (generated from the manifest), passed with `flutter build ipa --dart-define-from-file=build/tenant.json`:

```json
{
  "TENANT_ID": "acme",
  "TENANT_NAME": "Acme Rewards",
  "API_BASE_URL": "https://api.acme.example.com",
  "OIDC_ISSUER": "https://login.acme.example.com",
  "MODULE_LOYALTY": true,
  "MODULE_PAYMENTS": true,
  "MODULE_STORE_LOCATOR": false,
  "MODULE_SUPPORT_CHAT": true
}
```

```dart
/// Compile-time constants: disabled modules are tree-shaken from the binary.
abstract final class TenantBuild {
  static const id = String.fromEnvironment('TENANT_ID');
  static const name = String.fromEnvironment('TENANT_NAME');
  static const apiBaseUrl = String.fromEnvironment('API_BASE_URL');
  static const oidcIssuer = String.fromEnvironment('OIDC_ISSUER');

  static const loyalty = bool.fromEnvironment('MODULE_LOYALTY');
  static const payments = bool.fromEnvironment('MODULE_PAYMENTS');
  static const storeLocator = bool.fromEnvironment('MODULE_STORE_LOCATOR');
  static const supportChat = bool.fromEnvironment('MODULE_SUPPORT_CHAT');

  /// Call first in main(). Throws rather than asserts: asserts are removed
  /// from the release binaries that the CI smoke tests launch.
  static void validate() {
    if (id.isEmpty) {
      throw StateError('TENANT_ID missing: was --dart-define-from-file passed?');
    }
    if (!apiBaseUrl.startsWith('https://')) {
      throw StateError('API_BASE_URL must be https');
    }
  }
}
```

### Module contract, registry and router assembly

```dart
import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

/// Services the host injects into modules. Modules never construct these.
abstract interface class PlatformServices {
  bool isEnabled(String flagKey);
  Future<String?> accessToken();
  void track(String event, Map<String, Object?> properties);
  T resolve<T extends Object>(); // contract implementations, e.g. PaymentLauncher
}

final class NavEntry {
  const NavEntry({required this.label, required this.icon, required this.path, this.order = 100});
  final String label;
  final IconData icon;
  final String path;
  final int order;
}

/// The contract every feature module implements.
abstract interface class FeatureModule {
  String get id;
  String get pathPrefix; // e.g. '/loyalty'
  List<RouteBase> routes(PlatformServices services);
  List<NavEntry> navEntries();
  Future<void> initialize(PlatformServices services); // called lazily
}

class ModuleHost {
  ModuleHost(this._modules, this._services, {required this.isActive});

  final List<FeatureModule> _modules; // generated, compile-time list
  final PlatformServices _services;
  final bool Function(String moduleId) isActive; // runtime tenant config
  final _initialized = <String, Future<void>>{};

  List<FeatureModule> get active => _modules.where((m) => isActive(m.id)).toList();

  /// Concurrent callers share one run. A failed run is not cached, so the
  /// next visit tries again.
  Future<void> ensureInitialized(String moduleId) async {
    final module = _modules.firstWhere((m) => m.id == moduleId);
    final running = _initialized[moduleId] ??= module.initialize(_services);
    try {
      await running;
    } catch (_) {
      if (identical(_initialized[moduleId], running)) {
        _initialized.remove(moduleId);
      }
      rethrow;
    }
  }

  GoRouter buildRouter({
    required bool Function() isSignedIn,
    required Listenable refresh, // notifies when the session or tenant config changes
  }) {
    return GoRouter(
      initialLocation: '/home',
      refreshListenable: refresh, // runs the redirect again
      onException: (context, state, router) => router.go('/unavailable'), // unknown links
      routes: [
        GoRoute(path: '/home', builder: (context, state) => const SizedBox()),
        GoRoute(path: '/login', builder: (context, state) => const SizedBox()),
        GoRoute(path: '/unavailable', builder: (context, state) => const SizedBox()),
        // All compiled modules: the redirect below blocks inactive ones.
        for (final module in _modules) ...module.routes(_services),
      ],
      redirect: (context, state) async {
        final location = state.matchedLocation;
        if (location == '/login') {
          // After sign-in, continue to where the user was going.
          return isSignedIn() ? state.uri.queryParameters['from'] ?? '/home' : null;
        }
        if (!isSignedIn()) {
          return Uri(path: '/login', queryParameters: {'from': '${state.uri}'}).toString();
        }
        for (final module in _modules) {
          final prefix = module.pathPrefix;
          if (location != prefix && !location.startsWith('$prefix/')) continue;
          // A deep link into a module that is switched off for this tenant.
          if (!isActive(module.id)) return '/unavailable';
          try {
            await ensureInitialized(module.id); // lazy module start-up
          } catch (_) {
            _services.track('module_init_failed', {'module': module.id});
            return '/unavailable';
          }
        }
        return null;
      },
    );
  }
}
```

The generated registry for one tenant:

```dart
// GENERATED from tenants/acme.yaml. Do not edit.
// Each entry is guarded by a const, so excluded modules are tree-shaken.

List<FeatureModule> buildModuleList() => [
      if (TenantBuild.loyalty) LoyaltyModule(),
      if (TenantBuild.payments) PaymentsModule(),
      if (TenantBuild.storeLocator) StoreLocatorModule(),
      if (TenantBuild.supportChat) SupportChatModule(),
    ];

// Stubs standing in for the real module packages in this example.
class LoyaltyModule extends _StubModule {
  LoyaltyModule() : super('loyalty', '/loyalty');
}

class PaymentsModule extends _StubModule {
  PaymentsModule() : super('payments', '/payments');
}

class StoreLocatorModule extends _StubModule {
  StoreLocatorModule() : super('store_locator', '/stores');
}

class SupportChatModule extends _StubModule {
  SupportChatModule() : super('support_chat', '/support');
}

abstract class _StubModule implements FeatureModule {
  _StubModule(this.id, this.pathPrefix);

  @override
  final String id;
  @override
  final String pathPrefix;

  @override
  List<RouteBase> routes(PlatformServices services) => [
        GoRoute(path: pathPrefix, builder: (context, state) => const SizedBox()),
      ];

  @override
  List<NavEntry> navEntries() => const [];

  @override
  Future<void> initialize(PlatformServices services) async {}
}
```

### Cross-module call through a contract package

```dart
// package:payments_api — interfaces and models only, no implementation.
final class PaymentRequest {
  const PaymentRequest({
    required this.amountMinor,
    required this.currency,
    required this.reference,
    required this.idempotencyKey,
  });

  final int amountMinor;
  final String currency;
  final String reference;
  final String idempotencyKey;
}

sealed class PaymentOutcome {
  const PaymentOutcome();
}

final class PaymentSucceeded extends PaymentOutcome {
  const PaymentSucceeded(this.transactionId);
  final String transactionId;
}

final class PaymentCancelled extends PaymentOutcome {
  const PaymentCancelled();
}

/// The provider definitely declined the payment.
final class PaymentFailed extends PaymentOutcome {
  const PaymentFailed(this.code);
  final String code;
}

/// Timeout, 5xx or app killed: the money may have moved. The payments module
/// checks the status with the same idempotency key.
final class PaymentPending extends PaymentOutcome {
  const PaymentPending();
}

abstract interface class PaymentLauncher {
  Future<PaymentOutcome> pay(PaymentRequest request);
}

// In the loyalty module: depends on payments_api, not on payments.
enum BuyPointsResult { bought, notBought, pending, unavailable }

class BuyPointsUseCase {
  BuyPointsUseCase(this._services);
  final PlatformServices _services;

  /// Price and currency come from the server's offer. The caller saves
  /// [idempotencyKey] before the first call and reuses it for the same purchase.
  Future<BuyPointsResult> buy({
    required int points,
    required int amountMinor,
    required String currency,
    required String idempotencyKey,
  }) async {
    if (!_services.isEnabled('payments')) {
      return BuyPointsResult.unavailable; // tenant may not have it
    }
    final outcome = await _services.resolve<PaymentLauncher>().pay(
          PaymentRequest(
            amountMinor: amountMinor,
            currency: currency,
            reference: 'points:$points',
            idempotencyKey: idempotencyKey,
          ),
        );
    return switch (outcome) {
      PaymentSucceeded() => BuyPointsResult.bought,
      PaymentPending() => BuyPointsResult.pending, // show "checking", never "try again"
      PaymentCancelled() || PaymentFailed() => BuyPointsResult.notBought,
    };
  }
}
```

### Brand tokens as a ThemeExtension

```dart
import 'dart:ui' show lerpDouble;

import 'package:material_ui/material_ui.dart';

@immutable
class BrandTokens extends ThemeExtension<BrandTokens> {
  const BrandTokens({
    required this.heroGradient,
    required this.cardRadius,
    required this.illustrationTint,
  });

  final List<Color> heroGradient;
  final double cardRadius;
  final Color illustrationTint;

  /// Built from the brand's generated token JSON. Colours are 'AARRGGBB'.
  factory BrandTokens.fromJson(Map<String, Object?> json) => BrandTokens(
        heroGradient: [
          for (final v in (json['heroGradient'] as List<Object?>))
            Color(int.parse(v! as String, radix: 16)),
        ],
        cardRadius: (json['cardRadius'] as num).toDouble(),
        illustrationTint: Color(int.parse(json['illustrationTint']! as String, radix: 16)),
      );

  @override
  BrandTokens copyWith({List<Color>? heroGradient, double? cardRadius, Color? illustrationTint}) =>
      BrandTokens(
        heroGradient: heroGradient ?? this.heroGradient,
        cardRadius: cardRadius ?? this.cardRadius,
        illustrationTint: illustrationTint ?? this.illustrationTint,
      );

  @override
  BrandTokens lerp(covariant BrandTokens? other, double t) {
    if (other == null) return this;
    return BrandTokens(
      heroGradient: [
        for (var i = 0; i < heroGradient.length && i < other.heroGradient.length; i++)
          Color.lerp(heroGradient[i], other.heroGradient[i], t)!,
      ],
      cardRadius: lerpDouble(cardRadius, other.cardRadius, t)!,
      illustrationTint: Color.lerp(illustrationTint, other.illustrationTint, t)!,
    );
  }
}

ThemeData buildBrandTheme({
  required ColorScheme scheme, // generated from the brand's colour tokens
  required String fontFamily,
  required BrandTokens tokens,
}) {
  return ThemeData(
    colorScheme: scheme,
    fontFamily: fontFamily,
    extensions: [tokens],
    cardTheme: CardThemeData(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(tokens.cardRadius)),
    ),
  );
}

// Components read tokens, never literals.
class HeroBanner extends StatelessWidget {
  const HeroBanner({super.key, required this.title});
  final String title;

  @override
  Widget build(BuildContext context) {
    final tokens = Theme.of(context).extension<BrandTokens>()!;
    final scheme = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(colors: tokens.heroGradient),
        borderRadius: BorderRadius.circular(tokens.cardRadius),
      ),
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Text(title, style: TextStyle(color: scheme.onPrimary)),
      ),
    );
  }
}
```

### Runtime tenant config with defaults and validation

```dart
final class TenantRuntimeConfig {
  const TenantRuntimeConfig({
    required this.version,
    required this.activeModules,
    required this.tabOrder,
    required this.flags,
  });

  final int version;
  final Set<String> activeModules;
  final List<String> tabOrder;
  final Map<String, bool> flags;

  /// Compiled default: the app works on first launch with no network.
  static TenantRuntimeConfig compiledDefault(Set<String> compiledModules) =>
      TenantRuntimeConfig(
        version: 0,
        activeModules: compiledModules,
        tabOrder: compiledModules.toList(),
        flags: const {},
      );

  /// Returns null for invalid input, so the caller keeps the last good config.
  static TenantRuntimeConfig? tryParse(
    Map<String, Object?> json, {
    required Set<String> compiledModules,
  }) {
    final version = json['version'];
    final modules = json['activeModules'];
    final tabs = json['tabOrder'];
    final flags = json['flags'];
    if (version is! int || modules is! List || tabs is! List || flags is! Map) {
      return null;
    }
    // A runtime config can only activate modules that are compiled in.
    final active = modules.whereType<String>().where(compiledModules.contains).toSet();
    return TenantRuntimeConfig(
      version: version,
      activeModules: active,
      tabOrder: tabs.whereType<String>().where(active.contains).toSet().toList(), // no duplicates
      flags: {
        for (final entry in flags.entries)
          if (entry.key is String && entry.value is bool) entry.key as String: entry.value as bool,
      },
    );
  }
}
```

### CI build matrix

```yaml
# .github/workflows/release.yml (excerpt)
jobs:
  build:
    strategy:
      fail-fast: false # one tenant's failure must not cancel the others
      matrix:
        tenant: [acme, globex, initech]
        platform: [android, ios]
    runs-on: ${{ matrix.platform == 'ios' && 'macos-latest' || 'ubuntu-latest' }}
    steps:
      - uses: actions/checkout@v7
      - uses: subosito/flutter-action@v2
        with:
          channel: stable
          cache: true
      - name: Generate tenant shell
        run: dart run tooling/generate_tenant.dart --tenant ${{ matrix.tenant }}
      - name: Build Android
        if: matrix.platform == 'android'
        working-directory: apps/host_app # the generator writes build/tenant.json here
        run: flutter build appbundle --release --dart-define-from-file=build/tenant.json
      - name: Build iOS
        if: matrix.platform == 'ios'
        working-directory: apps/host_app
        run: flutter build ipa --release --dart-define-from-file=build/tenant.json
      - name: Smoke test
        run: dart run tooling/smoke_test.dart --tenant ${{ matrix.tenant }} --platform ${{ matrix.platform }}
```

## Pitfalls and interview traps

> [!TRAP]
> **Tenant checks in feature code.** `if (tenant == 'acme')` scattered through features works for three tenants and is unmaintainable at forty. Every difference must be configuration: a flag, a setting, a token, or an extension point defined by the platform.

> [!TRAP]
> **Runtime flags to exclude features for legal or size reasons.** A hidden feature is still in the binary: it adds size, store reviewers and reverse engineers can find it, and it may violate market regulations. Exclude at build time with `const` values so the Dart code is tree-shaken, and drop the module's plugins from that tenant's dependencies, because native SDKs are linked even when unused.

> [!TRAP]
> **"Partners can ship Dart mini-apps that we download at runtime."** On iOS, release Dart code is compiled ahead of time, and the App Store does not allow downloading new executable code that adds features. Third-party mini-apps are web-based in a sandboxed WebView with a permissioned bridge (guideline 4.7 allows them), or server-driven UI.

> [!TRAP]
> **One flavor per tenant.** Fine for five, unmanageable for fifty: enormous Gradle and Xcode files, every tenant's native config in one project, painful merges. Generate one tenant's configuration per build.

> [!WARNING]
> **Unvalidated runtime config.** A typo in one tenant's JSON becomes a production incident on every device of that tenant at the next launch, without any release. Validate with a schema at publish time and in the app, keep the last good config, and roll config out in stages.

Other common misses:

- Every module initialising its SDKs at startup, so cold start grows with the codebase.
- Feature packages importing each other, creating cycles and coupled releases.
- Shipping all brands' assets in every binary.
- No per-tenant smoke test, so a broken icon or bundle ID is discovered by the store.
- Mixing entitlements with release toggles.

## Interview questions

### Q1. How do you produce 40 branded apps from one Flutter codebase?

One host app plus a generator. Each tenant has a manifest describing identity, store accounts, domains, brand and modules. For each build, CI runs the generator to write the native configuration (bundle ID, name, entitlements, associated domains), icons and splash, copies only that brand's assets, and writes a Dart define file. Then it builds with `--dart-define-from-file`, smoke tests the binary and uploads it with that tenant's credentials. Flavors stay for environments only, because one flavor per tenant does not scale.

### Q2. What goes into build-time configuration and what into runtime configuration?

Build time: anything the OS or store reads before code runs (bundle ID, name, icons, signing, push credentials, associated domains) and which modules are compiled in, because exclusion must remove code for size, review and legal reasons. Runtime: which compiled modules are active, tab order, module settings, copy, legal texts, flags and kill switches, all with compiled defaults so a first offline launch works. Brand tokens are compiled defaults with optional runtime overrides; endpoints are build-time defaults that runtime config may change only from a trusted, signed source.

### Q3. How do you theme many brands without forking widgets?

Design tokens per brand, generated into a `ColorScheme`, `TextTheme` and `ThemeExtension`s for anything Material does not model. Components read tokens only, enforced by lint or CI checks against literals. CI validates contrast for every brand's token pairs in light and dark, golden tests cover representative brands, and each tenant binary gets a screenshot smoke test. Fonts and assets are bundled per brand only.

### Q4. How do feature modules talk to each other without depending on each other?

Through contract packages that contain only interfaces and models, for example `payments_api` with a `PaymentLauncher`. The payments module implements it and registers it with the host; the loyalty module depends on the contract and resolves the implementation through platform services. Navigation between modules uses route names and typed arguments from contracts. Broadcast facts go through a small event bus. CI rejects any feature-to-feature dependency.

### Q5. How does routing work when modules are optional per tenant?

The host assembles one `GoRouter` from the routes of all compiled modules, each module under its own path prefix. A top-level redirect enforces authentication, entitlement (inactive modules are blocked) and forced update, and lazily initialises a module on first navigation. Tabs come from active modules' navigation entries in an order from tenant config. Deep links share paths across tenants with per-tenant domains for universal and app links; a link into a disabled or unknown module resolves to a safe page.

### Q6. How would you let partners add mini-apps to the super app?

Not as downloadable Dart code, because App Store rules forbid downloading executable code that adds features and iOS release builds are ahead-of-time compiled. HTML5 and JavaScript mini apps are the exception, under guideline 4.7. So partners ship web mini-apps loaded in a sandboxed WebView, talking to the host through a narrow, versioned, permission-checked bridge: scoped partner tokens, platform-hosted payment sheets, consented profile fields, navigation. Simple content can be server-driven UI. Internal teams that need native quality build compiled modules on the release train. Android deferred components can download Dart code on demand, but only on Android, so they are an optimisation, not the architecture.

### Q7. How do you keep cold start fast when the codebase has 30 modules?

Modules contribute cheap metadata at startup and initialise lazily on first use; heavy SDKs start only when their module is opened. Modules a tenant does not include are excluded at compile time with `const` flags so they are tree-shaken, and their native SDKs are only linked when their plugin is in that tenant's generated dependency list. I measure cold start and size per tenant in CI with budgets that fail the build, and use deferred loading where it helps on Android and web, knowing it does nothing on iOS.

### Q8. Monorepo at one version, or independently versioned module packages?

For internal teams, a monorepo at one version: atomic refactors, no compatibility matrix, one CI, and every tenant built from the same commit. Independently versioned packages with a private registry make sense when modules come from different organisations or tenants must pin module versions, but they bring diamond dependencies and slow cross-cutting changes. In both cases, contract packages change additively, with deprecations and RFCs for breaking changes.

### Q9. How do you organise the CI pipeline for 80 binaries per release?

A matrix of tenant by platform, run in parallel with `fail-fast` off so one tenant does not cancel others. Generation and schema validation first, cached dependencies, Android on Linux runners and iOS on a pool of macOS runners, per-tenant signing from a secrets manager, smoke tests on every binary, upload to each tenant's store account, and staged rollout per tenant with the ability to halt one. Config-only changes skip builds entirely. With ten macOS runners, 40 iOS builds fit in about an hour.

### Q10. How do you separate tenant entitlements from feature flags?

They answer different questions. Entitlement: has this tenant bought the module, set by contracts and the admin console. Release toggle: is the feature ready to show, set by engineering. Experiments: which variant does this user get. Kill switch: turn it off now. They are resolved in a defined order; entitlements and kill switches can only turn things off, and kill switches win, evaluated by the platform core, and exposed to modules through one interface. Keeping them separate prevents a release toggle from enabling a module a tenant has not paid for.

### Q11. How do you govern ten teams working in one app?

Clear ownership with `CODEOWNERS`, dependency rules enforced in CI, a module certification checklist (accessibility, localisation, analytics schema, performance budget, error and offline states, security review), RFCs for contract and core changes, shared lint and test gates, and a release train with release toggles for unfinished work. Crashes and errors are tagged with module and tenant, so the owning team is paged. The platform team acts as a product team for the other teams, with its own roadmap and support channel.

### Q12. A config change breaks one tenant's app in production. How should the system have prevented it, and how do you recover?

Prevention: schema validation in the config service at publish time, the same validation in the app, compiled defaults, and staged rollout of config across tenants and users. Recovery: the app keeps the last valid config when it receives an invalid one, so the blast radius is limited to logic errors in valid config. Operators revert the config version, which takes effect at the next fetch. If the bad config crashes the app before it can fetch, a crash-loop guard starts it with the compiled defaults after a few failed launches. Every event carries the applied config version, so the dashboards show the correlation immediately.

### Q13. How do you make sure one tenant's binary contains nothing from another tenant?

The generator works from a single tenant manifest and copies only that tenant's assets, fonts, config and credentials into the build; nothing tenant-specific lives in the shared app sources. A CI check scans each built artifact for other tenants' identifiers, domains and asset names. Secrets are injected per job from a secrets manager. Runtime config and tokens are scoped by tenant on the backend, which enforces isolation from token claims rather than anything the app sends.

## Recap

- Platform core plus feature packages behind contracts; every tenant difference is configuration.
- Generate one tenant's native config, assets and define file per build; flavors only for environments.
- Build time for identity, signing, links and compiled modules; runtime for activation, settings, copy and flags, always with compiled defaults.
- Exclude code with `const` defines so it is tree-shaken; runtime flags only hide.
- Brand tokens generated into themes and extensions; components read tokens only; contrast checks and goldens in CI.
- Module contract with routes, nav entries and lazy initialisation; generated registry; one router with entitlement redirects.
- Cross-module calls through contract packages; no feature-to-feature dependencies.
- Partner mini-apps are web or server-driven with a permissioned bridge; downloadable Dart is not an option on iOS.
- CI matrix tenant by platform, parallel, cached, per-tenant signing, smoke tests and staged rollout.
- Governance: ownership, dependency rules, certification checklist, RFCs, module-tagged observability.
