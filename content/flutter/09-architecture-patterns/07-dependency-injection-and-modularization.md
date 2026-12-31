---
title: Dependency Injection & Modularization
summary: DI principles, get_it and injectable vs Provider and Riverpod, scopes and lifetimes, flavors, testing with DI, and modularising a large Flutter app with packages, pub workspaces, Melos, Mason and CODEOWNERS.
level: senior
tags: [architecture, dependency-injection, get_it, injectable, riverpod, modularization, monorepo, melos]
checked: 2026-12-23
---

## Overview

The rides feature gets one new dependency and one new import, and the change is approved in two minutes:

```dart
import 'package:feature_profile/feature_profile.dart';
```

The trip screen needs the driver's photo, and the profile package already has a widget for it. The profile package imported rides months ago, to list past trips. Pub and the compiler accept two packages that depend on each other, so nothing turns red. From that day, neither team can change, test or remove its package without the other one, and there are two folders where there used to be two features. How does the trip screen get the photo without that import?

**Dependency injection (DI)** means a class receives its collaborators from outside instead of creating or looking them up itself. **Modularisation** means splitting an app into packages with explicit, enforced dependencies. The two are linked: DI decides **how objects find each other at runtime**, modularisation decides **which code is allowed to know about which other code at compile time**.

These are the core of the interview question "how would you structure a 50-engineer Flutter codebase?", with follow-ups on singletons versus DI, navigation between features and enforcing boundaries. A strong answer covers the runtime wiring (containers, scopes, lifetimes, flavors, test overrides) and the compile-time structure (packages, dependency direction, contracts, tooling, ownership, build times).

## How it works under the hood

### The three forms of DI

| Form | How it looks | Verdict |
| --- | --- | --- |
| Constructor injection | `RideRepository(this._api, this._store)` | Default. Dependencies are visible, required and compile-checked |
| Setter or field injection | `repo.api = api;` after construction | Avoid. Objects exist in a half-built state |
| Method injection | `formatFare(fare, locale)` | Good for values that change per call |

A **composition root** is the single place where the object graph is assembled: usually `main.dart` plus one registration function per feature. Everything outside the composition root receives dependencies; only the root creates them.

### Container options in Flutter

| | `get_it` (service locator) | `injectable` (codegen on get_it) | Provider | Riverpod |
| --- | --- | --- | --- | --- |
| Lookup | `getIt<T>()` anywhere | Same, registrations generated from annotations | `context.read<T>()` in the tree | `ref.watch(provider)` in providers and widgets |
| Needs `BuildContext` | No | No | Yes | No for providers, a `WidgetRef` in widgets |
| Missing dependency detected | Runtime | Build-time warning for the generated graph (an error with `throwOnMissingDependencies: true`), runtime for lookups | Runtime (`ProviderNotFoundException`) | Compile time: a provider is a global symbol |
| Lifetimes | Singleton, lazy singleton, factory, scopes | Same via annotations | Tied to the widget subtree | Cached, `autoDispose`, family keys, scoped overrides |
| Test overrides | Re-register or push a scope | Environments, re-register | Wrap with test providers | `ProviderScope(overrides: [...])` or `ProviderContainer` |
| Reactive | No, DI only | No | Partly | Yes, DI and state in one model |

The key distinction: get_it is a **registry you query**; Provider and Riverpod are **dependency graphs you declare**, and Riverpod's graph is reactive, so a provider that depends on the auth state rebuilds its value when the user changes.

### Lifetimes and scopes

| Lifetime | Meaning | Use for |
| --- | --- | --- |
| Singleton (eager) | Created at registration, lives forever | Cheap objects needed at start-up: config, logger |
| Lazy singleton | Created on first request, then reused | `Dio`, database, analytics, repositories |
| Factory | New instance on every request | View models, blocs, short-lived controllers |
| Scoped | Lives as long as a scope, such as a signed-in session or a feature flow | Session caches, the chat socket, a checkout flow's state |

```mermaid
flowchart TD
  A["App scope: Dio, Config, Analytics"] --> B["Session scope: User, ChatSocket, caches"]
  B --> C["Flow scope: CheckoutDraft"]
  C --> D["Factory: CheckoutViewModel per screen"]
```

Scopes prevent the most common DI bug in mobile apps: session data surviving logout because it was registered as a process-wide singleton.

## Code examples

### Constructor injection and a hand-written composition root

Before any library, plain Dart is enough for small apps.

```dart
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Composition root: the only place that calls constructors of services.
  final config = await AppConfig.load();
  final dio = Dio(BaseOptions(baseUrl: config.apiBaseUrl));
  final analytics = FirebaseAnalyticsAdapter(FirebaseAnalytics.instance);
  final rides = RideRepositoryImpl(api: RidesApi(dio), store: ActiveRideStore(SharedPreferencesAsync()));

  runApp(App(rides: rides, analytics: analytics));
}
```

It is explicit and compile-checked; it stops scaling when the graph grows to hundreds of objects with different lifetimes, which is where a container helps.

### get_it: registrations, async init and scopes

```dart
final di = GetIt.instance;

Future<void> configureCore(AppConfig config) async {
  di
    ..registerSingleton<AppConfig>(config)
    ..registerLazySingleton<Dio>(() => buildDio(config, tokenStore: di()))
    ..registerLazySingleton<AnalyticsTracker>(
        () => MultiTracker([FirebaseAnalyticsAdapter(FirebaseAnalytics.instance)]))
    ..registerSingletonAsync<AppDatabase>(AppDatabase.open); // async factory

  await di.allReady(); // waits for every async singleton
}

void configureRides() {
  di
    ..registerLazySingleton<RideRepository>(() => RideRepositoryImpl(api: RidesApi(di()), store: di()))
    ..registerFactory<RequestRide>(() => RequestRide(rides: di(), balance: di()));
}

/// Session scope: everything registered here disappears on logout.
void onSignedIn(Session session) {
  di.pushNewScope(
    scopeName: 'session',
    init: (scope) {
      scope
        ..registerSingleton<Session>(session)
        ..registerLazySingleton<ChatSocket>(
          () => ChatSocket(session.token),
          dispose: (socket) => socket.close(), // runs when the scope is dropped
        );
    },
  );
}

Future<void> onSignedOut() => di.dropScope('session');
```

> [!TRAP]
> `di<T>()` inside a widget's `build` or a view model's method is **service location**, not injection, even though the package is often described as DI. The class now hides its dependencies and tests must configure the global container. Call the locator only in composition-root code (route builders, `main`, registration functions) and pass the results into constructors.

### injectable: codegen for get_it, with environments

`injectable` generates the registration code from annotations, which removes hand-written wiring in large graphs.

```dart
// di/injection.dart
@InjectableInit()
Future<void> configureDependencies(String environment) async {
  await getIt.init(environment: environment); // async because of @preResolve below
}

final getIt = GetIt.instance;

// A module registers third-party types you cannot annotate.
@module
abstract class NetworkModule {
  @lazySingleton
  Dio dio(AppConfig config) => Dio(BaseOptions(baseUrl: config.apiBaseUrl));

  @preResolve // awaited during init
  @singleton
  Future<SharedPreferencesWithCache> prefs() => SharedPreferencesWithCache.create(
        cacheOptions: const SharedPreferencesWithCacheOptions(),
      );
}

// Bound to its interface; different implementations per environment.
@LazySingleton(as: PaymentProvider, env: [Environment.prod])
class StripePaymentProvider implements PaymentProvider {
  StripePaymentProvider(this._dio);
  final Dio _dio;
  // ...
}

@LazySingleton(as: PaymentProvider, env: [Environment.dev, Environment.test])
class SandboxPaymentProvider implements PaymentProvider {
  // Always approves, used for QA builds and integration tests.
}

@injectable // factory by default: new instance per lookup
class CheckoutViewModel extends ChangeNotifier {
  CheckoutViewModel(this._payments, this._analytics);
  final PaymentProvider _payments;
  final AnalyticsTracker _analytics;
}
```

```dart
// main_prod.dart and main_dev.dart differ only in the environment string.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await configureDependencies(Environment.prod);
  runApp(const App());
}
```

Run `dart run build_runner build` to generate the `init` extension.

### Riverpod as DI

Riverpod providers are a declared, typed dependency graph. A provider that reads another provider is constructor injection done by the framework.

```dart
// keepAlive: one instance for the whole app. Plain @riverpod would dispose it
// whenever nobody listens.
@Riverpod(keepAlive: true)
Dio dio(Ref ref) {
  final config = ref.watch(appConfigProvider);
  return Dio(BaseOptions(baseUrl: config.apiBaseUrl));
}

@Riverpod(keepAlive: true)
RideRepository rideRepository(Ref ref) =>
    RideRepositoryImpl(api: RidesApi(ref.watch(dioProvider)), store: ref.watch(activeRideStoreProvider));

// Session-scoped by construction: it is rebuilt whenever the session changes.
@riverpod
ChatSocket chatSocket(Ref ref) {
  final session = ref.watch(sessionProvider);
  final socket = ChatSocket(session.token);
  ref.onDispose(socket.close); // closed when the session changes or nobody listens
  return socket;
}
```

```dart
// Test: override any node of the graph.
final container = ProviderContainer(
  overrides: [
    rideRepositoryProvider.overrideWith((ref) => FakeRideRepository()),
  ],
);
addTearDown(container.dispose);
```

Riverpod also supports **flavors** naturally: override `appConfigProvider` in `main_dev.dart` and every dependent provider picks up the dev configuration.

### Provider and InheritedWidget as DI

`InheritedWidget` is Flutter's built-in DI mechanism: any descendant can obtain an object with `context.dependOnInheritedWidgetOfExactType`. `provider` is a convenience layer over it. Scoping falls out of the tree: providers above a route exist only while that route exists.

```dart
// A checkout flow scope: the draft exists only under the checkout shell route.
ShellRoute(
  builder: (context, state, child) => ChangeNotifierProvider(
    create: (context) => CheckoutDraft(payments: context.read<PaymentProvider>()),
    child: child, // every checkout step can context.read<CheckoutDraft>()
  ),
  routes: [
    GoRoute(path: '/checkout/method', builder: (_, _) => const PaymentMethodStep()),
    GoRoute(path: '/checkout/review', builder: (_, _) => const ReviewStep()),
  ],
);
```

The limitation: no `BuildContext`, no access. Push handlers and some Add-to-App entry points cannot reach tree-based DI, which is one reason teams combine a locator at the root with tree or Riverpod injection in the UI. A background isolate shares no objects with the main one, so it has to build its own graph whichever tool you use; the main isolate's `GetIt` registrations do not exist there.

### Testing with DI

The payoff of DI is that tests replace one node of the graph:

```dart
void main() {
  setUp(() async {
    await GetIt.instance.reset(); // isolate tests from each other
    GetIt.instance
      ..registerSingleton<RideRepository>(FakeRideRepository())
      ..registerSingleton<BalanceRepository>(FakeBalance(Money(12000)))
      ..registerSingleton<AnalyticsTracker>(RecordingTracker());
  });

  testWidgets('shows the unpaid balance message', (tester) async {
    final rides = GetIt.instance<RideRepository>() as FakeRideRepository;
    await tester.pumpWidget(const TestApp(child: ConfirmRideRoute()));
    await tester.tap(find.text('Confirm ride'));
    await tester.pumpAndSettle();
    expect(find.textContaining('settle'), findsOneWidget);
    expect(rides.requests, 0);
  });
}
```

Constructor-injected classes need no container at all in unit tests: `RequestRide(rides: FakeRides(), balance: FakeBalance(...))`.

### Modularising a large app

#### Package layout

```text
my_app/                         # repository root, a pub workspace
  pubspec.yaml                  # workspace root, Melos config
  apps/
    passenger/                  # thin app shell: main, DI root, router, flavors
    driver/
  packages/
    core/
      core_network/             # Dio setup, interceptors, Result
      core_analytics/           # AnalyticsTracker contract
      core_storage/
    design_system/              # tokens, theme, components, goldens
    features/
      rides/                    # one package per feature, layers inside
      payments/
      chat/
      profile/
    contracts/
      rides_api/                # tiny interfaces other features may depend on
      navigation/               # route definitions and typed route args
    adapters/
      analytics_firebase/       # vendor SDKs live only here
      maps_google/
```

#### Dependency direction

```mermaid
flowchart TD
  APP["apps passenger"] --> F1["feature rides"]
  APP --> F2["feature payments"]
  APP --> F3["feature chat"]
  APP --> AD["adapters"]
  F1 --> C["contracts"]
  F2 --> C
  F3 --> C
  F1 --> DS["design_system"]
  F2 --> DS
  F1 --> CORE["core packages"]
  F2 --> CORE
  AD --> CORE
  DS --> CORE
```

Rules:

1. **Features never depend on other features.** They depend on `contracts`, `core` and `design_system` only.
2. **The app shell depends on everything** and is the composition root: it wires adapters to contracts and registers every feature.
3. **Vendor SDKs live only in adapter packages.** Feature packages never list `firebase_*` or `google_maps_flutter` in their `pubspec.yaml`.
4. **Core packages do not depend on Flutter unless they must.** Pure Dart packages test faster and also run outside Flutter.
5. **No cycles.** A cycle means the boundary is wrong; extract the shared part into a contract.

#### Pub workspaces

**Pub workspaces** (Dart 3.6+) let multiple packages in one repository share a single resolution and a single `pubspec.lock`, so every package uses the same version of every dependency and `flutter pub get` runs once at the root.

```yaml
# pubspec.yaml at the repository root
name: ride_workspace
publish_to: none
environment:
  sdk: ^3.14.0
workspace:
  - apps/passenger
  - apps/driver
  - packages/core/core_network
  - packages/design_system
  - packages/features/rides
  - packages/features/payments
  # ... every package listed (or a glob such as packages/features/*, since Dart 3.11)
dev_dependencies:
  melos: ^8.0.0
```

```yaml
# packages/features/rides/pubspec.yaml
name: rides
publish_to: none
resolution: workspace # resolve with the workspace root
environment:
  sdk: ^3.14.0
dependencies:
  flutter:
    sdk: flutter
  core_network:
  design_system:
  navigation_contracts:
```

Inside a workspace, a dependency on a sibling package with no version constraint resolves to the local package.

#### Melos

**Melos** adds monorepo tooling on top: run scripts across packages, filter to changed packages, version and publish. Recent Melos versions build directly on pub workspaces and read their configuration from a `melos:` section of the root `pubspec.yaml` instead of a separate `melos.yaml`.

```yaml
# continued in the root pubspec.yaml
melos:
  scripts:
    analyze:
      run: melos exec -- dart analyze --fatal-infos .
    test:changed:
      # Dependents are added after filtering, so --dir-exists does not apply to them.
      run: melos exec --diff=origin/main...HEAD --include-dependents --dir-exists=test -- flutter test
      description: Test only packages changed since main, and their dependents.
    gen:
      run: melos exec --depends-on=build_runner -- dart run build_runner build
```

The `--diff` filter is what keeps CI fast in a large repository, and `--include-dependents` keeps it safe: a change to `chat` runs the `chat` tests and the app shell's tests, not the payments suite.

#### Inter-feature navigation and communication contracts

Features must open each other's screens and share small pieces of data without importing each other.

```dart
// packages/contracts/navigation/lib/routes.dart
// Typed route definitions owned by no feature.
sealed class AppRoute {
  const AppRoute();
  String get location;
}

final class ChatWithDriverRoute extends AppRoute {
  const ChatWithDriverRoute(this.rideId);
  final String rideId;
  @override
  String get location => '/chat/ride/$rideId';
}

final class PaymentMethodsRoute extends AppRoute {
  const PaymentMethodsRoute({this.returnTo});
  final String? returnTo;
  @override
  String get location => Uri(
        path: '/payments/methods',
        // null, not an empty map: an empty map would leave a trailing '?'.
        queryParameters: returnTo == null ? null : {'returnTo': returnTo},
      ).toString();
}

abstract interface class AppNavigator {
  void go(AppRoute route);
  Future<T?> push<T>(AppRoute route);
}
```

```dart
// packages/contracts/rides_api/lib/rides_api.dart
// What other features may know about rides. Nothing else leaks.
abstract interface class ActiveRideReader {
  Stream<ActiveRideSummary?> watchActiveRide();
}

final class ActiveRideSummary {
  const ActiveRideSummary({required this.rideId, required this.driverName});
  final String rideId;
  final String driverName;
}
```

The rides feature implements `ActiveRideReader`; the chat feature depends on the contract; the app shell registers the implementation and implements `AppNavigator` with `go_router`. Each feature package exports its own `List<RouteBase>` that the shell composes into the router.

```dart
// apps/passenger/lib/router.dart
final router = GoRouter(
  routes: [
    ...ridesRoutes,     // exported by package:rides
    ...chatRoutes,      // exported by package:chat
    ...paymentsRoutes,  // exported by package:payments
  ],
);
```

> [!TIP]
> Keep contract packages **tiny and stable**: interfaces and value types only, no implementations, very few dependencies. A change to a contract affects every consumer, so it deserves the strictest review. If a contract grows large, the two features are probably one feature.

#### Mason bricks for scaffolding

**Mason** generates files from templates called bricks. A "feature" brick encodes the team's agreed structure so nobody copies an old feature with its old mistakes.

```text
bricks/feature/
  brick.yaml
  __brick__/
    packages/features/{{name.snakeCase()}}/
      pubspec.yaml
      lib/{{name.snakeCase()}}.dart
      lib/src/data/{{name.snakeCase()}}_repository.dart
      lib/src/ui/{{name.snakeCase()}}_view_model.dart
      lib/src/ui/{{name.snakeCase()}}_screen.dart
      test/{{name.snakeCase()}}_view_model_test.dart
```

```bash
mason make feature --name "trip receipts"
```

#### Code ownership

```text
# .github/CODEOWNERS
/packages/features/payments/   @org/payments-team
/packages/features/rides/      @org/rides-team
/packages/design_system/       @org/design-system
/packages/contracts/           @org/mobile-architecture
/apps/passenger/lib/di/        @org/mobile-architecture
/pubspec.yaml                  @org/mobile-architecture
```

Ownership by path works only because the folder structure matches team structure. Contracts, the DI root and the dependency list get architecture-group review, because those are where boundaries erode.

#### Enforcing boundaries

| Mechanism | What it enforces | Strength |
| --- | --- | --- |
| Package boundaries | Dependencies are declared per package in `pubspec.yaml` | Strong only with the next lint: inside a pub workspace an undeclared import still resolves and compiles |
| `depend_on_referenced_packages` lint | Every imported package is declared | In the standard lint sets, but only an info: fail CI with `--fatal-infos`. Also catches transitive imports |
| `implementation_imports` lint | No imports of another package's `lib/src` | Keeps public APIs honest |
| Custom lints (`custom_lint`, or analyzer plugins via `analysis_server_plugin`) | Rules like "no `package:dio` in feature `ui/`" | Flexible, team-specific |
| CI dependency graph check | "features must not depend on features", no cycles | Simple script over all `pubspec.yaml` files |
| CODEOWNERS | Who must approve changes to contracts and DI | Social and procedural |

#### Build times

Modularisation affects build and CI time in both directions:

- **Analysis and tests** get faster because you can analyse and test only changed packages and their dependents.
- **Incremental compilation** of the app is not automatically faster: Flutter still compiles the whole app into one kernel and one AOT snapshot. Splitting packages does not create separately compiled binaries the way Gradle modules do.
- **Code generation** gets faster when `build_runner` runs per package, since each package only scans its own files. One giant package with `freezed`, `json_serializable` and `injectable` can take minutes per build.
- **Cold `pub get`** is faster with a pub workspace (one resolution) than with dozens of independent packages.

## Pitfalls and interview traps

> [!TRAP]
> "We use get_it, so we do dependency injection" is the classic trap. If classes call `GetIt.instance<T>()` internally, it is a service locator, with hidden dependencies and runtime failures. Say clearly: get_it is a container; injection happens only when classes receive dependencies through their constructors.

> [!TRAP]
> Splitting into 60 packages does not make Flutter compile in parallel like Android modules. The Dart front end compiles the whole program for the final app. The real wins are enforced boundaries, faster per-package analysis and tests, and ownership. Promising faster release builds from modularisation is a red flag to an experienced interviewer.

> [!WARNING]
> A `core` or `common` package that every feature depends on and everyone adds to becomes the new monolith. Every change to it invalidates every package's tests. Keep core packages small and purpose-named (`core_network`, `core_analytics`) and reject "utils" packages in review.

> [!TRAP]
> Registering a view model or bloc as a singleton keeps stale state across visits and leaks listeners. View models and blocs are **factories** (or `autoDispose` providers), created per screen and disposed with it.

## Interview questions

### Q1. What is dependency injection and why does it matter in Flutter?

It means a class receives its collaborators from outside rather than constructing them or looking them up globally. It matters because it makes dependencies explicit in constructors, lets tests replace the network, storage, clock or SDK with fakes, lets flavors swap implementations without code changes, and keeps lifetimes (app, session, screen) in one place. In Flutter it also decouples business logic from `BuildContext`, so the same repository class works in widgets, background isolates (each builds its own instance) and Add-to-App entry points.

### Q2. Singleton vs DI: defend your choice.

They answer different questions. Singleton is a **lifetime**: one instance. DI is a **delivery mechanism**: the instance is given to you. I use both together: one `Dio`, one database, one analytics client, registered once in the composition root and injected through constructors. What I reject is the global-access singleton, `Analytics.instance` called inside business logic, because it hides dependencies, leaks state between tests, cannot vary by flavor and makes logout handling fragile. So my defended position is "single instances, injected", with session-scoped objects in a scope that is destroyed on sign-out.

### Q3. get_it or Riverpod for DI?

get_it is a simple, fast service locator that works anywhere, including outside the widget tree, and with `injectable` it scales to large graphs. Its weaknesses are runtime resolution errors and the temptation to call it from everywhere. Riverpod gives compile-time-safe providers, reactive dependencies (a provider that depends on the session rebuilds when the user changes), automatic disposal and easy test overrides, but it is also a state management choice that the whole team must learn. For a new app I prefer Riverpod for DI and state together. For an existing app with BLoC, get_it plus injectable at the root and constructor injection everywhere else is a solid, common setup.

### Q4. Explain the lifetimes singleton, lazy singleton, factory and scoped, with examples.

An eager singleton is created at registration: configuration, logger. A lazy singleton is created on first use and reused: `Dio`, the database, repositories, which avoids slowing cold start. A factory creates a new instance each time: view models and blocs, which must not share state across screens. A scoped registration lives as long as a scope: the signed-in user's session, the chat socket, session caches; or a flow such as checkout. Scopes are what make logout safe: drop the session scope and everything user-specific is disposed.

### Q5. How do you set up flavors or environments with DI?

One entry point per flavor (`main_dev.dart`, `main_staging.dart`, `main_prod.dart`), each passing an environment to the composition root, combined with native flavors for bundle IDs, app names and icons, and `--dart-define-from-file` for config values. Those values are compiled into the app, so they are never a place for secrets. With injectable, implementations are annotated with `env: [Environment.dev]` and the generated `init` registers the right ones. With Riverpod, each `main` overrides the config provider. Implementations that differ by environment are usually the API base URL, payment sandbox versus live, analytics sinks (log locally in dev) and feature flag defaults. The rest of the code never checks the environment.

### Q6. How do you test widgets and view models with DI in place?

Unit tests use constructor injection directly with hand-written fakes; no container is needed. Widget tests either pass fakes into the screen's constructor or override the container: `ProviderScope(overrides: [...])` for Riverpod, wrapping providers for Provider, or re-registering in get_it after `reset()` in `setUp`. Integration tests run the real app with a test environment, for example a sandbox payment provider and a mock server. The key discipline is resetting global containers between tests so state does not leak.

### Q7. How would you structure a 50-engineer Flutter codebase?

A monorepo with a pub workspace and Melos. A thin app shell per app (passenger, driver) that owns `main`, flavors, the DI root and the router. One package per feature, each owned by one team, with data, domain-where-needed and UI inside. Shared code split into small core packages (networking, analytics contract, storage), a design system package with its own goldens and owners, adapter packages that are the only place vendor SDKs appear, and tiny contract packages for cross-feature interfaces and typed routes. Rules: features never depend on features, no cycles, contracts are reviewed by an architecture group. Tooling: a Mason brick for new features, Melos scripts that test only changed packages and dependents, CODEOWNERS by path, custom lints for layer rules, and a dependency-graph check in CI. One state management approach and one reference feature everyone copies.

> [!SENIOR]
> At this scale the architecture is mostly about **people**: how many teams can ship on the same day without blocking each other. Measure it. Track PR lead time per package, CI time per change, how often a change touches more than one team's packages, and how often contracts change. If cross-team changes are frequent, a boundary is in the wrong place. Present the structure as a way to let 8 teams release on the same train with independent review paths, not as a diagram.

### Q8. How do features navigate to each other without depending on each other?

Through a navigation contract. A small package defines typed routes (`ChatWithDriverRoute(rideId)`) and an `AppNavigator` interface. Each feature exports its own route list; the app shell composes them into `go_router` and implements `AppNavigator`. A feature that needs to open chat calls `navigator.go(ChatWithDriverRoute(rideId))` and never imports the chat package. For results, `push<T>` returns a value typed in the contract. Deep links work the same way because they resolve through the same route table.

### Q9. How do two features share data, such as the active ride shown in the chat header?

Through a contract interface owned by the providing feature's domain but published in a contract package: `ActiveRideReader.watchActiveRide()` returning a small value type. The rides feature implements it, the shell registers it, and chat depends only on the contract. I avoid sharing repositories or models directly, because then chat starts depending on rides' internal model and every change to it becomes a two-team change. For broadcast-style signals such as session expiry, a typed app event stream is acceptable, used sparingly.

### Q10. How do you enforce architecture boundaries?

In layers of strength. First, package boundaries: each feature declares its dependencies in its own `pubspec.yaml`. Second, the lints that give those declarations teeth: `depend_on_referenced_packages` and `implementation_imports`, failing CI. Without the first one, an undeclared import of `payments` still resolves in a pub workspace, because all members share one package config. Third, custom rules for what packages cannot express, such as "no `package:dio` imports under `lib/src/ui/`" or "no `GetIt.instance` outside the DI folder", written with `custom_lint` or the analyzer plugin system, or a banned-imports rule in a lint tool. Fourth, a CI script that reads every `pubspec.yaml` and fails on feature-to-feature dependencies or cycles. Fifth, CODEOWNERS on contracts, the DI root and the root `pubspec.yaml`. Wiki pages without automation erode within a quarter.

### Q11. Does modularisation speed up Flutter builds?

Partly. It speeds up analysis, code generation and testing, because tools can run per package and CI can run only changed packages and their dependents. It does not split the final compilation: the app is still compiled as one Dart program into one snapshot, unlike Android's Gradle modules which compile in parallel. Hot reload is unaffected. Pub workspaces speed up dependency resolution by resolving once. So I sell modularisation on boundaries, ownership and CI time, not on release build time.

### Q12. What goes into a design system package and how do you keep it from becoming a bottleneck?

Tokens (colours, typography, spacing, radii, motion), the `ThemeData` and `ThemeExtension`s, and components built only from those tokens, each with golden tests and a gallery app (Widgetbook or a simple catalogue). It must not depend on any feature or on networking. To avoid a bottleneck: a dedicated owning team with a clear contribution process, versioned changes with deprecation periods instead of breaking edits, and the rule that features may compose components locally and propose them upstream when a second feature needs them.

### Q13. When is modularising into packages premature?

For a small team (under about 5 to 8 engineers) on a single app, where everyone knows the codebase and a well-organised feature-first `lib/` with lint-enforced import rules gives most of the benefit. Packages add `pubspec.yaml` maintenance, export files, version alignment and a learning curve. I modularise when there are several teams, a second app sharing code (driver and passenger), white-label variants, CI times above about 15 minutes, or repeated boundary violations that lints alone did not stop. Moving a well-structured feature folder into a package later is a mechanical change.

## Recap

- Constructor injection is the default; the composition root is the only place that constructs services.
- get_it is a container; calling it inside classes is service location, not injection.
- injectable generates get_it registrations and handles environments with `env:` annotations.
- Provider and Riverpod are declared dependency graphs; Riverpod's graph is reactive and compile-checked.
- Lifetimes: eager singleton, lazy singleton, factory, scoped. Scope session objects so logout disposes them.
- Modular app: thin shell, feature packages, small core packages, design system, adapters for vendor SDKs, tiny contract packages.
- Features never depend on features; navigation and data sharing go through typed contracts.
- Pub workspaces share one resolution; Melos runs scripts and tests per changed package.
- Mason bricks encode the feature template; CODEOWNERS maps folders to teams.
- Enforce boundaries with packages, lints, custom rules and CI checks; modularisation speeds analysis and tests, not final compilation.
