---
title: Navigation and Routing
summary: Navigator 1.0 and the Router API, go_router in depth with shells, guards and typed routes, deep links on both platforms, predictive back, Add-to-App navigation, restoration, testing and modular route architecture.
level: senior
tags: [flutter, navigation, go_router, deep-links, router, add-to-app]
checked: 2026-12-23
---

## Overview

The order screen has worked for a year, because everybody opens it from the order list. Then marketing puts a link to it in an e-mail. Customers who tap that link get the app, and in the app a plain grey page.

```dart
GoRoute(
  path: '/orders/:id',
  builder: (context, state) => OrderScreen(order: state.extra! as Order),
),
```

The list passes the whole order in `extra`. A link carries only the URL, so `extra` is null and the `!` throws. Grey is what a release build paints where a widget failed to build. The id was in the path all along, and nothing read it. A screen that has an address must be able to open from the address alone.

Navigation in Flutter has two layers. **Navigator 1.0** is an imperative stack of routes: push and pop. The **Router API** (often called Navigator 2.0) is declarative: the app state produces a list of pages, and the URL or the OS can change that state. `go_router`, maintained by the Flutter team, sits on top of the Router API and gives you URL-based routing, nested navigation, redirects and deep linking without writing a `RouterDelegate` yourself.

Senior candidates are expected to explain why the declarative API exists, keep each tab's stack alive, write auth guards that react to logout, set up verified deep links, and organise routes so that features stay decoupled.

## How it works under the hood

### Navigator 1.0

`Navigator` is a `StatefulWidget` that manages a stack of `Route`s and shows them through an `Overlay`. Each route contributes overlay entries (a modal barrier and the page for a `ModalRoute`). `Navigator.push` adds a route and returns a `Future<T?>` that completes with the value passed to `Navigator.pop(context, result)`.

**Named routes** (`routes:` map or `onGenerateRoute`) map strings to routes. `onGenerateRoute` receives `RouteSettings` with a name and arguments and returns a route, so it is the natural place to parse parameters (with a plain `routes:` map, the screen reads them itself from `ModalRoute.settingsOf(context)?.arguments`). Named routes in 1.0 are discouraged today: they cannot express nested stacks well, deep link handling always pushes on top of the existing stack, and browser forward does not work properly on web.

### The Router API (Navigator 2.0)

```mermaid
flowchart LR
  A["OS or browser: URL, deep link"] --> B["RouteInformationProvider"]
  B --> C["RouteInformationParser: URL to typed config"]
  C --> D["RouterDelegate: setNewRoutePath updates app state"]
  D --> E["build: Navigator with pages list"]
  E --> F["Screens"]
  D -->|"currentConfiguration"| C
  C -->|"restoreRouteInformation"| B
```

- **RouteInformationParser** converts a `RouteInformation` (with a `uri`) into a typed configuration object, and back again with `restoreRouteInformation` so the browser URL stays in sync.
- **RouterDelegate** holds the navigation state, rebuilds when it changes (it is usually a `ChangeNotifier`), and in `build` returns a `Navigator` whose `pages` list is derived from state. Its `currentConfiguration` reports the current state for the URL bar.
- **Pages** are immutable descriptions (`MaterialPage`, `CupertinoPage`) with keys. The `Navigator` diffs the new pages list against the old one, like widgets, and animates additions and removals.
- When the user pops a page (back button, swipe), the `Navigator` calls `onDidRemovePage` (which replaced the deprecated `onPopPage`) so the delegate can update its state to match.
- **BackButtonDispatcher** routes the Android back button to the right delegate; nested routers use `ChildBackButtonDispatcher`.

The benefit is that navigation becomes a function of state: deep links, browser history, restoration and "rebuild the stack after login" all become "set the state and let the pages list follow". The cost is a lot of boilerplate, which is why few teams write a raw `RouterDelegate` today.

**Pageless routes** (dialogs, bottom sheets, anything pushed imperatively with `Navigator.push`) attach to the page below them. When that page is removed from the pages list, its pageless routes are removed with it. That is why a dialog disappears when a redirect replaces the page underneath.

### Why go_router exists

`go_router` implements the parser and delegate for you, driven by a tree of routes keyed by URL paths. You get:

- Path parameters (`/trips/:id`), query parameters, and `extra` for in-memory objects.
- Nested routes that build a stack from the URL hierarchy: `/trips/42/receipt` produces trips, trip 42 and receipt pages.
- `ShellRoute` and `StatefulShellRoute` for persistent UI such as a bottom navigation bar, with separate navigators per branch.
- Top-level and per-route `redirect` for guards, re-evaluated when a `refreshListenable` notifies.
- `errorBuilder` for unknown locations, and `onExit` to confirm leaving a route.
- Typed routes through the `go_router_builder` code generator.
- Deep links and web URLs handled through the same route table.

### go vs push

| Call | Effect on the stack | URL | Typical use |
| --- | --- | --- | --- |
| `context.go('/trips/42')` | Replaces the stack with the pages the route hierarchy implies | Updated | Switching sections, deep links, after login |
| `context.push('/trips/42')` | Pushes one page on top of the current stack | Not updated on web by default (`GoRouter.optionURLReflectsImperativeAPIs` is false) | Drill-down where back should return to the exact previous screen |
| `context.pushReplacement(...)` | Replaces the top page | Like `push`, unless it replaced the only page | Replace a step in a flow |
| `context.pop(result)` | Pops the top page or pageless route | Updated when the popped page was part of the URL | Back, returning a result |

`go` is declarative: the destination's parent routes define what is underneath. `push` is imperative and returns a `Future` with the popped result. Mixing them carelessly is a common source of "back goes to the wrong place".

### Shells and preserved tab state

A **ShellRoute** wraps its child routes in a builder that receives the child page, and uses its own nested navigator, so the scaffold with the bottom bar stays while pages change inside it. It has one navigator, so switching tabs loses each tab's stack.

**StatefulShellRoute** keeps one navigator per **branch**. `StatefulShellRoute.indexedStack` builds all visited branches into an `IndexedStack`, so each tab keeps its navigation stack, scroll positions and widget state. The builder receives a `StatefulNavigationShell` with `currentIndex` and `goBranch(index)`. Routes can set `parentNavigatorKey` to the root navigator key to display above the shell, for full-screen flows like checkout.

### Redirects and guards

A redirect is a function `(BuildContext context, GoRouterState state) => FutureOr<String?>`. Returning a location redirects; returning `null` continues. The top-level redirect runs on every navigation; route-level redirects run when that route matches. `redirectLimit` prevents loops. Because redirects only run on navigation, you pass a `Listenable` (for example the auth state) as `refreshListenable`; when it notifies, go_router re-runs redirects against the current location, so logging out from anywhere sends the user to the login screen.

### extra and why it is fragile

`extra` passes any object to the destination without putting it in the URL. It is convenient for passing an already-loaded model, but it is not part of the URL, so it is lost on web refresh and cannot come from a deep link. A model object is also dropped by browser back and forward and by state restoration unless you configure an `extraCodec` (only plain JSON values are encoded without one). Routes should be able to rebuild from the path and query parameters alone, using `extra` only as an optional cache.

### Deep links and verified app links

A **deep link** opens a specific screen from a URL. **Android App Links** and **iOS Universal Links** are verified https links: the OS checks a file on your domain that proves the app owns it, and opens the app directly instead of asking the user or opening the browser.

| | Android App Links | iOS Universal Links |
| --- | --- | --- |
| App side | `intent-filter` with `android:autoVerify="true"`, `https` scheme and host | Associated Domains capability with `applinks:example.com` |
| Domain side | `/.well-known/assetlinks.json` with package name and signing certificate SHA-256 fingerprints | `/.well-known/apple-app-site-association` with `appIDs` (team id plus bundle id) and path `components` |
| Flutter flag | `flutter_deeplinking_enabled` meta-data in `AndroidManifest.xml` | `FlutterDeepLinkingEnabled` in `Info.plist` |
| Test | `adb shell am start -a android.intent.action.VIEW -d "https://example.com/trips/42"` | `xcrun simctl openurl booted "https://example.com/trips/42"` |

With the Flutter flag enabled, the embedding passes the incoming URL to the Router as a new route information, so go_router handles it like any navigation, including redirects. Recent Flutter versions enable the flag by default; set it explicitly, and turn it off if a plugin such as `app_links` handles links instead, otherwise both will react.

Common failures: a Play App Signing fingerprint missing from `assetlinks.json` (the store-signed app has a different key from your upload key, and with hybrid signing more than one; list all that Play Console shows), the AASA file served with a redirect or wrong content type, and caching by Apple's CDN delaying changes.

### PopScope and predictive back

`PopScope` replaced the deprecated `WillPopScope`. `canPop: false` blocks system back for that route, and `onPopInvokedWithResult(didPop, result)` is called after a pop attempt, with `didPop` telling you whether it happened. (With the iOS swipe-back gesture, `canPop: false` disables the gesture itself, so the callback is not called.) To confirm before leaving, set `canPop: false`, show a dialog in the callback when `didPop` is false, and pop manually if the user confirms.

Android 13 added the API for **predictive back**, and since Android 15 its system animations are shown to all users of apps that opted in: the system shows a preview of the destination while the user swipes, so the app must declare ahead of time whether back is allowed. That is why the API moved from an async "may I pop?" callback to a declarative `canPop`. Opt in with `android:enableOnBackInvokedCallback="true"` in the manifest (apps that target API 36 are opted in by default on Android 16 and later). In-app route previews come from `PredictiveBackPageTransitionsBuilder`, the default Android page transition since Flutter 3.38; a custom `pageTransitionsTheme` must keep it.

### Dialogs and bottom sheets

`showDialog` and `showModalBottomSheet` push pageless `PopupRoute`s. The defaults differ: `showDialog` uses the root navigator (`useRootNavigator: true`), so it covers the bottom bar, while `showModalBottomSheet` uses the nearest one (`useRootNavigator: false`), so inside a tab it opens above the tab's content but not over the bar. They return a `Future` with the popped value. They are not in the URL. If a sheet must be deep-linkable, model it as a route with a custom page (for example a `Page` whose `createRoute` returns a `ModalBottomSheetRoute`).

### Nested navigators

A nested `Navigator` gives a part of the UI its own stack: a multi-step onboarding flow, a tab, a master-detail pane on tablets. `Navigator.of(context)` finds the nearest one; `Navigator.of(context, rootNavigator: true)` targets the app's root. Back button handling must be delegated to the active nested navigator, which go_router and `StatefulShellRoute` do for you.

### Navigation in Add-to-App

When Flutter screens are embedded in a native app, the native side owns the top-level navigation and Flutter owns navigation inside its view.

- **Starting at a route**: on Android, set `flutterEngine.navigationChannel.setInitialRoute("/trip/42")` before running the Dart entrypoint; on iOS, `engine.run(withEntrypoint: nil, initialRoute: "/trip/42")`. The initial route only applies when the engine first starts.
- **Pre-warmed engines**: a cached engine is already running, so to open a different screen, send a message (Pigeon or a method channel) that calls `router.go(location)` before showing the view.
- **Returning results**: Flutter calls a host API such as `closeWithResult(result)`; the native side dismisses the `FlutterViewController` or finishes the `FlutterActivity` with `setResult`, and forwards the result to the caller.
- **Back**: when Flutter's stack is at its root, system back should leave the Flutter screen. Calling `SystemNavigator.pop()` asks the host to pop; on iOS in Add-to-App it is better to call your own host API that dismisses the view controller explicitly.
- **Multiple Flutter screens**: `FlutterEngineGroup` creates engines that share resources, each with its own entrypoint or initial route, so several Flutter screens can live in different native stacks.

### State restoration

On Android the OS can kill a backgrounded app and later recreate it, expecting it to look the same. Flutter's restoration framework stores small amounts of state in the platform's saved-instance-state bundle. Set `restorationScopeId` on `MaterialApp.router` and on `GoRouter` so the navigation stack is restored. Shells need more: an id on the shell route and on each `StatefulShellBranch` (branch ids without the shell's own fail an assert), plus a `pageBuilder` whose page has a `restorationId`. Then use `RestorationMixin` with `RestorableInt`, `RestorableTextEditingController` and similar for widget state. Restoration is not persistence: it is for process death while the user is away, not for app restarts.

## Code examples

### Navigator 1.0: returning a result

```dart
Future<void> pickPaymentMethod(BuildContext context) async {
  // push returns a Future that completes with the value passed to pop.
  final method = await Navigator.of(context).push<PaymentMethod>(
    MaterialPageRoute(builder: (_) => const PaymentMethodsScreen()),
  );
  if (!context.mounted || method == null) return; // user backed out
  context.read<CheckoutModel>().select(method);
}

// Inside PaymentMethodsScreen:
// Navigator.of(context).pop(selectedMethod);
```

### go_router with a stateful bottom navigation shell and auth guard

```dart
final _rootKey = GlobalKey<NavigatorState>();

GoRouter buildRouter(AuthController auth) {
  return GoRouter(
    navigatorKey: _rootKey,
    initialLocation: '/home',
    restorationScopeId: 'router',
    refreshListenable: auth, // re-run redirects when auth state changes
    redirect: (context, state) {
      final loggedIn = auth.isLoggedIn;
      final atLogin = state.matchedLocation == '/login';
      if (!loggedIn && !atLogin) {
        // Remember where the user wanted to go.
        return Uri(path: '/login', queryParameters: {'from': state.uri.toString()})
            .toString();
      }
      if (loggedIn && atLogin) {
        return state.uri.queryParameters['from'] ?? '/home';
      }
      return null; // no redirect
    },
    errorBuilder: (context, state) => NotFoundScreen(uri: state.uri),
    routes: [
      GoRoute(path: '/login', builder: (_, _) => const LoginScreen()),
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) => HomeShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(path: '/home', builder: (_, _) => const HomeScreen()),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/trips',
                builder: (_, _) => const TripsScreen(),
                routes: [
                  // /trips/:id builds TripsScreen underneath TripDetail.
                  GoRoute(
                    path: ':id',
                    builder: (context, state) => TripDetailScreen(
                      id: state.pathParameters['id']!,
                      // Optional cache only; the screen must load by id.
                      initial: state.extra as Trip?,
                    ),
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(path: '/account', builder: (_, _) => const AccountScreen()),
            ],
          ),
        ],
      ),
      // Full-screen flow shown above the shell, hiding the bottom bar.
      GoRoute(
        path: '/checkout',
        parentNavigatorKey: _rootKey,
        builder: (_, _) => const CheckoutScreen(),
      ),
    ],
  );
}

class HomeShell extends StatelessWidget {
  const HomeShell({super.key, required this.shell});

  final StatefulNavigationShell shell;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: shell, // IndexedStack of branch navigators, state preserved
      bottomNavigationBar: NavigationBar(
        selectedIndex: shell.currentIndex,
        onDestinationSelected: (i) => shell.goBranch(
          i,
          // Tapping the active tab again pops it to its root.
          initialLocation: i == shell.currentIndex,
        ),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.home_outlined), label: 'Home'),
          NavigationDestination(icon: Icon(Icons.receipt_long), label: 'Trips'),
          NavigationDestination(icon: Icon(Icons.person_outline), label: 'Account'),
        ],
      ),
    );
  }
}
```

The `(_, _)` parameter names use Dart 3.7 wildcard variables.

### Typed routes with go_router_builder

```dart
import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

part 'routes.g.dart';

@TypedGoRoute<TripsRoute>(
  path: '/trips',
  routes: [TypedGoRoute<TripDetailRoute>(path: ':id')],
)
class TripsRoute extends GoRouteData with $TripsRoute {
  const TripsRoute();

  @override
  Widget build(BuildContext context, GoRouterState state) => const TripsScreen();
}

class TripDetailRoute extends GoRouteData with $TripDetailRoute {
  const TripDetailRoute({required this.id, this.tab});

  final String id; // path parameter
  final String? tab; // becomes a query parameter

  @override
  Widget build(BuildContext context, GoRouterState state) =>
      TripDetailScreen(id: id, initialTab: tab);
}

// Navigation is type-checked: a missing id is a compile error.
// const TripDetailRoute(id: '42', tab: 'receipt').go(context);
// final router = GoRouter(routes: $appRoutes);
```

### Confirming before leaving a form

```dart
class EditAddressScreen extends StatefulWidget {
  const EditAddressScreen({super.key});

  @override
  State<EditAddressScreen> createState() => _EditAddressScreenState();
}

class _EditAddressScreenState extends State<EditAddressScreen> {
  bool _dirty = false;

  @override
  Widget build(BuildContext context) {
    return PopScope<Object?>(
      canPop: !_dirty, // declared up front so predictive back can preview
      onPopInvokedWithResult: (didPop, result) async {
        if (didPop) return; // already popped, nothing to do
        final leave = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('Discard changes?'),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('Keep editing'),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Discard'),
              ),
            ],
          ),
        );
        if (leave == true && context.mounted) {
          Navigator.of(context).pop(); // pop manually after confirmation
        }
      },
      child: AddressForm(onChanged: () => setState(() => _dirty = true)),
    );
  }
}
```

### Android App Links and iOS Universal Links

```xml
<!-- android/app/src/main/AndroidManifest.xml, inside the main activity -->
<meta-data android:name="flutter_deeplinking_enabled" android:value="true" />
<intent-filter android:autoVerify="true">
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="https" android:host="rides.example.com" />
</intent-filter>
```

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.example.rides",
      "sha256_cert_fingerprints": ["AB:CD:...:EF"]
    }
  }
]
```

```json
{
  "applinks": {
    "details": [
      {
        "appIDs": ["TEAMID1234.com.example.rides"],
        "components": [{ "/": "/trips/*" }, { "/": "/promo/*" }]
      }
    ]
  }
}
```

On iOS, add the Associated Domains capability with `applinks:rides.example.com` and set `FlutterDeepLinkingEnabled` to `YES` in `Info.plist`.

### Add-to-App: opening a Flutter route and returning a result

```kotlin
// Android host: open the Flutter rating screen from a cached engine.
class RateTripLauncher(private val activity: ComponentActivity) {
    fun open(tripId: String) {
        val engine = FlutterEngineCache.getInstance().get("main") ?: return
        activity.lifecycleScope.launch {
            // The engine is already running, so tell the router where to go.
            // Since Pigeon 28, Kotlin calls into Dart are suspend functions.
            HostToFlutterApi(engine.dartExecutor.binaryMessenger)
                .navigate("/rate/$tripId")
            activity.startActivity(
                FlutterActivity.withCachedEngine("main").build(activity)
            )
        }
    }
}
```

```dart
// Flutter side: a Pigeon FlutterApi implementation that drives go_router.
// Register it once at start-up: HostToFlutterApi.setUp(HostNavigationHandler(router));
class HostNavigationHandler implements HostToFlutterApi {
  HostNavigationHandler(this.router);
  final GoRouter router;

  @override
  void navigate(String location) => router.go(location);
}

// When the user submits a rating, hand the result to native and close.
Future<void> finishRating(int stars) async {
  await FlutterToHostApi().closeWithResult(stars); // native dismisses the screen
}
```

`HostToFlutterApi` and `FlutterToHostApi` are interfaces you define in a Pigeon schema; Pigeon generates the Dart, Kotlin and Swift sides.

### Testing navigation

```dart
testWidgets('unauthenticated user is redirected to login and back', (tester) async {
  final auth = FakeAuthController(loggedIn: false);
  final router = buildRouter(auth);

  await tester.pumpWidget(MaterialApp.router(routerConfig: router));
  router.go('/trips/42');
  await tester.pumpAndSettle();

  expect(find.byType(LoginScreen), findsOneWidget);

  auth.logIn(); // notifies refreshListenable, redirects re-run
  await tester.pumpAndSettle();

  expect(find.byType(TripDetailScreen), findsOneWidget);
  expect(
    router.routerDelegate.currentConfiguration.uri.toString(),
    '/trips/42',
  );
});
```

For widget tests of a single screen, wrap it with `InheritedGoRouter` and a mocked `GoRouter` (with `mocktail`) and verify calls such as `go('/checkout')`, so the test does not depend on the whole route table.

### Route registration per feature module

```dart
// packages/core_navigation: the only shared contract.
abstract interface class FeatureRoutes {
  /// Top-level routes this feature contributes.
  List<RouteBase> get routes;
}

/// Locations other features may navigate to, without importing them.
abstract final class AppLocations {
  static String trip(String id) => '/trips/$id';
  static const checkout = '/checkout';
}

// packages/feature_trips
class TripsFeature implements FeatureRoutes {
  const TripsFeature();

  @override
  List<RouteBase> get routes => [
        GoRoute(
          path: '/trips',
          builder: (_, _) => const TripsScreen(),
          routes: [
            GoRoute(
              path: ':id',
              builder: (_, state) =>
                  TripDetailScreen(id: state.pathParameters['id']!),
            ),
          ],
        ),
      ];
}

// app/: composition root assembles features.
const features = <FeatureRoutes>[TripsFeature(), PaymentsFeature(), AccountFeature()];
final routes = [for (final f in features) ...f.routes];
```

## Pitfalls and interview traps

> [!TRAP]
> "Navigator 2.0 replaced Navigator 1.0." It did not. The `Navigator` widget is the same and still supports `push`. The Router API adds a declarative layer that produces the `pages` list. Imperative pushes on top become pageless routes tied to the page below.

> [!TRAP]
> Passing the whole model in `extra` and building the screen only from it. A deep link, a web refresh or a restored process has no `extra`, so the screen crashes or shows nothing. Every route must work from its path and query parameters; `extra` is only a cache.

> [!TRAP]
> Using `ShellRoute` for bottom navigation and then wondering why each tab resets. `ShellRoute` has one navigator. Use `StatefulShellRoute.indexedStack` for independent stacks per tab.

> [!WARNING]
> An auth redirect without `refreshListenable` only runs on the next navigation. After a token expires and the user is logged out, they stay on a protected screen until they tap something. Connect the auth state as `refreshListenable`.

> [!WARNING]
> Using `context` after `await` in navigation code without checking `context.mounted`. The screen may have been popped while awaiting, and navigating with a defunct context throws or navigates the wrong navigator.

> [!TRAP]
> "App links work on my debug build, so they will work in production." The production APK or AAB is re-signed by Google Play with the app signing key. If `assetlinks.json` only lists your upload key's fingerprint, verification fails in production and links open the browser.

## Interview questions

### Q1. What is the difference between Navigator 1.0 and the Router API?

Navigator 1.0 is imperative: you push and pop routes and the stack is whatever sequence of calls happened. The Router API is declarative: a `RouterDelegate` builds a `Navigator` with a `pages` list derived from app state, and a `RouteInformationParser` maps URLs to that state and back. The declarative model makes deep links, browser history, restoration and stack rebuilding after login natural, because they are all "change the state". It is more code, so most apps use it through go_router or a similar package. Both use the same `Navigator` widget underneath.

### Q2. How do you return a value from a screen?

With `Navigator.push<T>` you `await` the returned future and the destination calls `Navigator.pop(context, value)`. go_router mirrors this: `final value = await context.push<T>('/path')` and `context.pop(value)`. Dialogs and sheets return values the same way. Always check `context.mounted` after the await, and handle `null` because the user can dismiss with back. For results that must survive process death or come back to a native host, pass them through state or a platform API instead of a future.

### Q3. What do RouteInformationParser and RouterDelegate do?

The parser converts between the platform's `RouteInformation` (a URI and optional state) and your typed configuration, in both directions: `parseRouteInformation` for incoming URLs and `restoreRouteInformation` for updating the browser URL. The delegate owns navigation state, applies new configurations in `setNewRoutePath`, reports `currentConfiguration`, notifies listeners when state changes, and builds the `Navigator` with the `pages` list. It also handles the system back button through `popRoute`, usually via `PopNavigatorRouterDelegateMixin`.

### Q4. When do you use context.go versus context.push in go_router?

`go` sets the location and rebuilds the stack from the route hierarchy, so the pages under the destination are its parent routes. It is right for switching sections, handling deep links, and post-login navigation. `push` adds a page on top of whatever is there and returns a future with a result, which is right for drill-down flows where back must return exactly to the previous screen, or for picking a value. Using `push` for top-level navigation leads to ever-growing stacks; using `go` for a picker loses the result.

### Q5. How do you build bottom navigation where each tab keeps its own stack?

`StatefulShellRoute.indexedStack` with one `StatefulShellBranch` per tab. Each branch has its own navigator; the shell builder receives a `StatefulNavigationShell` that you place in the `Scaffold` body and use for `currentIndex` and `goBranch`. Visited branches stay alive in an `IndexedStack`, so stacks, scroll positions and state survive switching. Re-tapping the current tab can reset it with `goBranch(i, initialLocation: true)`. Full-screen routes that should cover the bar use `parentNavigatorKey` set to the root navigator's key.

### Q6. How do you implement an auth guard with go_router?

A top-level `redirect` that reads the auth state: if not logged in and not on a public route, return the login location with the original destination in a query parameter; if logged in and on the login route, return the saved destination. Pass the auth state as `refreshListenable` so redirects re-run when it changes, which handles logout and token expiry from anywhere. Keep redirects synchronous and fast where possible: resolve the initial session before creating the router (or show a splash route while it resolves), rather than doing network calls inside redirect.

> [!SENIOR]
> For a large app, guards are not only auth. You may need onboarding completion, forced app updates, account suspension, feature flags per market and KYC status. Model these as an ordered list of small guard functions evaluated in the top-level redirect, each owning one concern and each unit tested, with a single combined `Listenable` for refresh. This keeps the redirect readable and lets features add guards without editing a giant if-else.

### Q7. How do deep links reach your Flutter router?

The OS delivers the URL to the app's activity or scene. With Flutter's deep linking flag enabled, the embedding forwards it to the framework as a route information update, so the `Router` parses it and go_router navigates, running redirects. For verified https links, the OS first checks `assetlinks.json` on Android or the apple-app-site-association file on iOS. For links while the app is running, the same path pushes a new route information. If a third-party link plugin handles links instead, disable the Flutter flag so links are not processed twice.

### Q8. Walk through setting up verified links on Android and iOS, and how you debug them.

Android: an intent filter with `autoVerify="true"`, `https` scheme and the host, plus `/.well-known/assetlinks.json` listing the package name and the SHA-256 fingerprints of every signing key that matters, including the Play App Signing key. Debug with `adb shell am start` with the URL and check the app's link verification state in system settings or with `adb shell pm get-app-links`. iOS: the Associated Domains capability with `applinks:host`, and the apple-app-site-association file served over https without redirects, listing `appIDs` and path components. Debug with `xcrun simctl openurl` and the device's associated domains diagnostics in developer settings. In both cases, route handling should be tested separately with widget tests that call `router.go` with the same URLs.

### Q9. What is PopScope and how does it relate to predictive back?

`PopScope` controls whether a route can be popped by the system back gesture or button. `canPop` declares it up front, and `onPopInvokedWithResult` is called after a pop attempt with `didPop`. Predictive back on Android needs to know before the gesture finishes whether back will leave the route, so it can show a preview of the destination. An async "ask then decide" callback, like the old `WillPopScope`, cannot support that, so the API became declarative. For confirm-before-leave flows you set `canPop: false`, show a dialog when `didPop` is false, and pop manually.

### Q10. Why does my dialog disappear when a redirect happens?

Dialogs are pageless routes pushed imperatively on a navigator. In the Router API, pageless routes are attached to the page below them. When a redirect or `go` removes or replaces that page, the navigator removes its pageless routes too. If a dialog must survive navigation, show it after navigation completes, show it on a page that stays, or model it as a page in the route table.

### Q11. How do you handle navigation in an Add-to-App setup?

Native owns the top-level stack; Flutter owns navigation within its view. To open a specific Flutter screen, either set the initial route before the engine starts or, with a pre-warmed cached engine, send a message through Pigeon that calls `router.go`. Results return through a host API that the native side implements to dismiss the Flutter view and deliver the value. Back at Flutter's root should exit the Flutter screen. With several Flutter entry points, use `FlutterEngineGroup` so engines share resources. Analytics and deep links must be coordinated so both sides agree on screen names and URLs.

### Q12. How do you test navigation?

At the integration level, pump `MaterialApp.router` with the real router built from fakes (fake auth, fake repositories), call `router.go` or tap UI, `pumpAndSettle`, and assert the visible screen and `currentConfiguration.uri`. That covers redirects and deep link URLs. At the unit level, test guard functions directly with a fake `GoRouterState` or by extracting the decision into plain functions. For single-screen widget tests, provide a mocked `GoRouter` through `InheritedGoRouter` and verify the navigation call. End-to-end deep links on devices are tested with `adb` and `simctl` or Patrol on CI.

### Q13. How would you design navigation for a large modular app with many feature teams?

Each feature package exports its routes through a small interface, and the app's composition root assembles them into one router. Features never import each other's screens; they navigate through shared location builders or typed routes in a thin navigation package, so features can be developed, tested and even removed independently. Guards are composed in the app layer. Deep links map to locations owned by features, documented as a public contract with the backend and marketing. I would also add a route manifest test that asserts every documented deep link resolves to a screen, so a refactor cannot silently break campaign links.

### Q14. How does state restoration work for navigation, and is it the same as persistence?

Restoration saves a small serialised snapshot when the OS may kill a background process and restores it when the user returns, so the stack, scroll positions and inputs look unchanged. Enable it with `restorationScopeId` on the app and router (and on shells and their branches), and use `RestorationMixin` and restorable properties in widgets. A model object passed via `extra` needs a codec or will not restore. It is not persistence: on a fresh launch, nothing is restored, and the app should start at its normal entry point. Data the user expects to keep across launches belongs in storage.

## Problem solving

### Problem 1: A deep link opens the wrong back stack

Marketing sends a link to `/trips/42/receipt`. Users who open it from email see the receipt, but pressing back shows the home screen instead of the trip. The route was registered as a top-level `GoRoute(path: '/receipt/:id')` and the link handler calls `context.push`. Fix the design.

#### Solution

Model the hierarchy in the route tree so the URL implies the stack, and navigate with `go`:

```dart
GoRoute(
  path: '/trips',
  builder: (_, _) => const TripsScreen(),
  routes: [
    GoRoute(
      path: ':id',
      builder: (_, state) => TripDetailScreen(id: state.pathParameters['id']!),
      routes: [
        GoRoute(
          path: 'receipt',
          builder: (_, state) => ReceiptScreen(tripId: state.pathParameters['id']!),
        ),
      ],
    ),
  ],
)
```

With deep linking enabled, the OS delivers `/trips/42/receipt` to the router, which builds Trips, Trip 42 and Receipt as the page stack, so back goes to trip 42 and then to the list. Remove the custom `push`-based handler, which was adding a single page on top of whatever was open. Add a widget test that calls `router.go('/trips/42/receipt')`, then simulates back twice and asserts each screen.

## Recap

- Navigator 1.0 is an imperative route stack; the Router API derives a `pages` list from state and syncs it with URLs.
- Pageless routes (dialogs, sheets, imperative pushes) are removed with the page below them.
- go_router: `go` rebuilds the stack from the URL hierarchy, `push` stacks and returns a result.
- `StatefulShellRoute.indexedStack` gives each tab its own navigator and preserved state; `parentNavigatorKey` covers the shell.
- Guards live in `redirect`, re-run with `refreshListenable`; compose small guard functions.
- Routes must work from path and query parameters; `extra` is only a cache.
- Verified links: `assetlinks.json` with every Play signing key fingerprint, apple-app-site-association plus Associated Domains.
- `PopScope` with `canPop` and `onPopInvokedWithResult` supports predictive back.
- Add-to-App: initial route or a Pigeon call to `router.go`, results through a host API, `FlutterEngineGroup` for many screens.
- Modular apps: features export routes, share only locations or typed routes, and the app composes them.
