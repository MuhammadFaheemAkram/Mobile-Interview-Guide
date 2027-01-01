---
title: Brownfield Integration & the App Lifecycle
summary: Embedding React Native 0.89 in an existing Swift or Kotlin app with RCTReactNativeFactory, ReactHost and surfaces, packaging it for native teams, talking across the boundary, and handling AppState, background work, push notifications, permissions and links correctly.
level: senior
tags: [react-native, brownfield, add-to-app, appstate, push-notifications, permissions, linking, scenedelegate, lifecycle]
checked: 2026-12-23
---

## Overview

**Brownfield** means adding React Native to an app that already exists in Swift, Objective-C, Kotlin or Java, rather than starting with React Native (greenfield). It is how most large companies adopt React Native: one flow first (settings, a help centre, a promotions hub), then more screens, with native code still owning the shell, navigation, authentication and the performance-critical screens. Super apps go further and let many teams ship React Native "mini apps" inside one native host.

The second half of this topic is the **app lifecycle** as JavaScript sees it: `AppState` and the new `useAppState()` hook (0.89), what happens to JavaScript in the background, background tasks, push notifications, runtime permissions and deep links. These belong together because in a brownfield app the native host owns most of the lifecycle, and many classic bugs come from JavaScript assuming it does.

Interviewers for senior and lead roles use brownfield questions to test architecture judgement: how many React Native instances you run, who owns navigation and auth, how you ship React Native to native teams that do not use Node, how you keep startup fast, how you handle version conflicts between the host's dependencies and React Native's, and how you roll it out safely. The system design case "Design a super app and brownfield platform" builds on this topic.

> [!NOTE]
> **Coming from Flutter or iOS:** this is Flutter **Add-to-App**. A `ReactHost` (Android) or the host behind `RCTReactNativeFactory` (iOS) is the `FlutterEngine`: expensive to create, worth pre-warming. A React Native **surface** is a `FlutterViewController` or `FlutterFragment` attached to that engine. The big difference: one React Native host serves **many surfaces at once** from a single JavaScript runtime, so ten React Native screens cost one runtime, whereas multiple simultaneous Flutter views need a `FlutterEngineGroup` to share resources and still create one engine per view.

## How it works under the hood

### One host, many surfaces

```mermaid
flowchart TB
  N["Native app shell"] --> H["React Native host: Hermes runtime, JS bundle, TurboModules"]
  H --> S1["Surface: HelpCentre"]
  H --> S2["Surface: Promotions"]
  H --> S3["Surface: TripReceipt"]
  B["JS bundle: AppRegistry.registerComponent for each entry"] --> H
  S1 --> V1["UIViewController or Fragment"]
  S2 --> V2["UIViewController or Fragment"]
  S3 --> V3["Embedded view inside a native screen"]
```

- The **host** owns the Hermes runtime, the loaded bundle, the TurboModule registry and the Fabric scheduler. Create it once per process and keep it.
- A **surface** is one React root: a native view rendering a component registered with `AppRegistry.registerComponent('HelpCentre', () => HelpCentre)`. Each surface has its own React tree but they share the runtime, so JavaScript module state (a Zustand store, a TanStack Query cache) is shared across surfaces. That is usually what you want (one cache, one auth state), and occasionally a surprise.
- Creating a surface is cheap once the host is running; creating the host (loading native libraries, mapping the Hermes bytecode, evaluating the bundle, initialising modules) is the expensive part, typically hundreds of milliseconds on mid-range Android devices.

### iOS: `RCTReactNativeFactory`

Since React Native 0.79 the recommended iOS entry point is `RCTReactNativeFactory` with a delegate, and `RCTAppDelegate` is deprecated. The pieces:

- A delegate subclassing `RCTDefaultReactNativeFactoryDelegate` that returns `bundleURL()` (Metro in debug, the embedded `main.jsbundle` in release) and has `dependencyProvider = RCTAppDependencyProvider()` (generated, lists third-party modules and components found by autolinking).
- `RCTReactNativeFactory(delegate:)`. The factory holds its delegate **weakly**, so you must keep a strong reference to the delegate yourself.
- `factory.rootViewFactory.view(withModuleName:initialProperties:)` returns a `UIView` for one surface. Put it in any view controller. The root view factory also has a helper to initialise the host without creating a view, which is how you pre-warm.
- In a full React Native app (or a host app built around one root), `startReactNative(withModuleName:in:launchOptions:)` sets up a window for you.

**Scenes (0.88).** The iOS 27 SDK requires apps to adopt the `UIScene` lifecycle, and React Native 0.88 added `SceneDelegate` support: the template's `AppDelegate` is now nearly empty, and a `SceneDelegate` (which itself subclasses the factory delegate) calls `startReactNative(withModuleName:in:connectionOptions:)` from `scene(_:willConnectTo:options:)` and forwards URLs with `RCTLinkingManager.scene(_:openURLContexts:)` and `RCTLinkingManager.scene(_:continue:)`. Multiple scenes are not supported yet (`UIApplicationSupportsMultipleScenes` must stay `false`), the factory must be stored in a property, and push notification registration and other `UIApplicationDelegate` callbacks stay in the `AppDelegate`. Most brownfield hosts already have their own `SceneDelegate`; they only need the URL forwarding if React Native should see deep links.

### Android: `ReactHost` and surfaces

- The `Application` implements `ReactApplication` and exposes a lazily created `reactHost` from `getDefaultReactHost(context, packageList)`. `onCreate` calls `loadReactNative(this)`, a generated entry point (added in 0.80) that loads the native libraries and feature flags; call it once per process.
- A screen that is entirely React Native subclasses `ReactActivity` and returns the component name; override `createReactActivityDelegate()` to pass initial props via `getLaunchOptions()`.
- To embed React Native in part of a native screen, use `ReactFragment` (built with `ReactFragment.Builder().setComponentName(...).setLaunchOptions(...)`), or create a surface yourself with `reactHost.createSurface(context, moduleName, props)`, `surface.start()` and `surface.view`.
- If the hosting activity is not a `ReactActivity`, forward lifecycle to the host: `reactHost.onHostResume(activity)`, `onHostPause(activity)`, `onHostDestroy(activity)`, plus back presses. Without this, `AppState` stays `background`, JavaScript timers never fire, the dev menu does not work and some modules never see the activity.
- `reactHost.start()` initialises the instance in the background before any surface exists: the Android pre-warm.

### Two ways to deliver React Native to a native app

| | Source integration | Artefact integration |
| --- | --- | --- |
| How | The native repo (or a monorepo) contains the JavaScript project; iOS links React Native through CocoaPods or SPM, Android through the React Native Gradle plugin | The React Native project is built into an **XCFramework** and an **AAR** (with the bundle and Hermes inside) and consumed like any binary SDK |
| Native developers need | Node, Ruby or SPM setup, Metro for development | Nothing extra; they add a dependency |
| Debugging JS in the host | Full Fast Refresh with Metro | Possible with a debug artefact, more friction |
| Versioning | React Native version is a direct dependency of the native app | The artefact pins it; the host updates a version number |
| Tooling | React Native docs "Integration with Existing Apps" | `@callstack/react-native-brownfield` and its CLI (`package:ios`, `package:android`, `publish:android`), or Expo's brownfield support |

Artefact integration is what large organisations usually end up with, because it keeps native teams' build systems unchanged and lets the React Native team release on its own cadence. Check the library's compatibility table against your React Native and Expo versions before adopting a release.

### Talking across the boundary

| Need | Mechanism | Notes |
| --- | --- | --- |
| Pass context when opening a screen | **Initial properties** (iOS `initialProperties`, Android launch options `Bundle`) | One-way, at creation, must be serialisable. Pass IDs, not objects. |
| JavaScript asks native to do something | A **Turbo Native Module** (`NativeHostBridge.dismiss()`, `openNativeScreen(...)`, `getAccessToken()`) | Typed, testable, the main channel |
| Native tells JavaScript something happened | An **event** on that module (`onSessionChanged`) | Use typed `EventEmitter` in the spec |
| Loose messaging between teams | A message bus (`postMessage` / `onMessage` in the brownfield library) | Flexible but untyped; wrap it in typed helpers |

**Ownership decisions** are more important than mechanisms:

- **Navigation:** the native shell owns the stack. Each React Native surface is one screen or one self-contained flow with its own internal navigator. Leaving the flow, or opening a native screen, goes through `NativeHostBridge`. Trying to make React Navigation and `UINavigationController` share one stack is a classic source of double headers and broken back gestures.
- **Authentication:** native owns the session and token refresh. JavaScript asks for a fresh token through the bridge and listens for session changes. Two refresh implementations racing each other log users out.
- **Analytics, feature flags, theming:** native is the source of truth; JavaScript reads through the bridge at startup and subscribes to changes.

### Dependency and version conflicts

React Native brings native dependencies (Folly, Hermes, fbjni, OkHttp and others on Android; Hermes and several pods or packages on iOS) and imposes minimums (iOS deployment target, Android `minSdk`, Kotlin and AGP versions, Xcode version). A brownfield host will have its own versions of some of these. Typical conflicts: two OkHttp majors on Android, duplicate symbols from a statically linked library on iOS, a host stuck on an older AGP or Xcode. Artefact integration helps but does not remove the problem: an XCFramework still exports symbols, and an AAR still declares transitive dependencies. Budget a spike for this before promising dates.

### The app lifecycle as JavaScript sees it

**`AppState`** reports `active`, `background`, `inactive` (iOS only: transitions, Control Centre, an incoming call, the app switcher), `extension` or `unknown`. Subscribe with `AppState.addEventListener('change', handler)`; there are also `memoryWarning`, and on Android `focus` and `blur`. React Native 0.89 adds `useAppState()`, built on `useSyncExternalStore`, which returns the current value and re-renders on change.

In a brownfield app `AppState` does not describe your surface. On iOS it is the state of the **whole app**, so a React Native screen covered by a native screen is still `active`. On Android it follows the host's resume and pause calls: a fragment or sheet over the surface changes nothing, but when another native `Activity` covers the React Native one, `AppState` turns to `background` although the app is still in the foreground. Use navigation focus events or a visibility signal from the host for "is this screen visible".

**JavaScript in the background.** When an iOS app goes to the background, it gets a few seconds and is then suspended: timers stop, network requests may fail, and JavaScript does not run until the app returns (unless a background mode such as audio, location or a background task keeps it alive). Android does not suspend the process immediately, but React Native stops JavaScript timers there as soon as the activity pauses, and with Doze, app standby buckets and the system killing the process the same rule applies: never rely on `setInterval` or a pending promise to finish work in the background.

**Background tasks.** For deferrable work (sync, refresh, uploads) use the platform schedulers through a library: `expo-background-task` wraps `BGTaskScheduler` on iOS and `WorkManager` on Android, and the system, not you, decides when it runs. Android also has Headless JS for running a JavaScript task from a native service without UI. Background uploads and downloads that must survive suspension belong in native code (`URLSession` background configuration, `WorkManager`), with JavaScript observing state. Offloading patterns are covered in the offloading work, worklets and background tasks topic.

**Push notifications.** The building blocks are native: APNs on iOS, FCM on Android. A library (`expo-notifications`, `@react-native-firebase/messaging`) handles the device token, permission, foreground presentation and taps. The cases interviewers probe:

- **Permission:** iOS asks through `UNUserNotificationCenter` (with provisional and time-sensitive options); Android 13 and later requires the runtime `POST_NOTIFICATIONS` permission.
- **Taps on a cold start:** the app was not running, the tap launches it, and the JavaScript handler registers after the event fired. Libraries expose "get the notification that launched the app" APIs; read it once at startup.
- **Data-only messages:** iOS silent pushes (`content-available`) are throttled and not guaranteed; Android high-priority data messages are more reliable but still subject to battery restrictions. Do not design features that depend on a silent push arriving.
- **Notification Service Extensions** (rich media, end-to-end decrypted previews) are separate native targets with tight memory limits; they cannot run your React Native bundle.

**Permissions.** iOS needs a usage string in `Info.plist` for each protected resource (missing it crashes when you request), and a permission can be asked for only once: after denial the user must go to Settings. Android distinguishes "denied" from "denied, don't ask again". The robust flow is check, explain in your own UI, request, handle denied and blocked, offer `Linking.openSettings()`, and **re-check when the app becomes active**, because the user may have changed it in Settings. `PermissionsAndroid` covers Android only; `react-native-permissions` or the Expo permission APIs cover both.

**Links.** `Linking.getInitialURL()` returns the URL that cold-started the app (in a brownfield app, only if the host passes it on); `Linking.addEventListener('url', ...)` reports URLs while running. `Linking.openURL` opens other apps (on iOS, checking with `canOpenURL` requires the scheme in `LSApplicationQueriesSchemes`), and `Linking.openSettings()` opens the app's settings. With `SceneDelegate` the URL arrives in scene callbacks, so they must be forwarded to `RCTLinkingManager`. Universal links, app links and routing are in the deep links, auth flows and navigation state topic.

```mermaid
stateDiagram-v2
  [*] --> active: launch
  active --> inactive: iOS interruption
  inactive --> active: interruption ends
  inactive --> background: home or switch app
  active --> background: Android leaves foreground
  background --> active: user returns
  background --> [*]: suspended then killed
```

## Code examples

### 1. iOS: a React Native runtime owned by the host app

```swift
// HostApp/ReactNative/ReactNativeRuntime.swift
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import UIKit

/// One per process. Owns the factory and, crucially, a strong reference to its delegate.
@MainActor
final class ReactNativeRuntime {
  static let shared = ReactNativeRuntime()

  private let delegate: BrownfieldReactDelegate  // the factory holds its delegate weakly
  private let factory: RCTReactNativeFactory

  private init() {
    delegate = BrownfieldReactDelegate()
    delegate.dependencyProvider = RCTAppDependencyProvider()
    factory = RCTReactNativeFactory(delegate: delegate)
  }

  /// A view controller for one React Native surface.
  func viewController(module: String, props: [String: Any] = [:]) -> UIViewController {
    let controller = UIViewController()
    controller.view = factory.rootViewFactory.view(
      withModuleName: module,          // must match AppRegistry.registerComponent
      initialProperties: props         // serialisable values only: IDs, flags, strings
    )
    return controller
  }
}

final class BrownfieldReactDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func bundleURL() -> URL? {
    #if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}
```

```swift
// HostApp/Trips/TripDetailViewController.swift
import UIKit

final class TripDetailViewController: UIViewController {
  private let tripId: String

  init(tripId: String) {
    self.tripId = tripId
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  @objc private func openHelp() {
    // Pass an ID; the React Native side fetches what it needs.
    let help = ReactNativeRuntime.shared.viewController(
      module: "HelpCentre",
      props: ["tripId": tripId, "entryPoint": "trip_detail"]
    )
    navigationController?.pushViewController(help, animated: true)
  }
}
```

### 2. iOS: hosting a surface in SwiftUI

```swift
// HostApp/ReactNative/ReactNativeScreen.swift
import SwiftUI

struct ReactNativeScreen: UIViewControllerRepresentable {
  let module: String
  var props: [String: Any] = [:]

  func makeUIViewController(context: Context) -> UIViewController {
    ReactNativeRuntime.shared.viewController(module: module, props: props)
  }

  // Later changes to props are ignored here. Send them as a native module event, or set
  // appProperties on the root view (RCTSurfaceHostingProxyRootView), which renders again.
  func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

// Usage inside a native SwiftUI flow:
// NavigationLink("Promotions") {
//   ReactNativeScreen(module: "Promotions", props: ["city": city.id])
//     .ignoresSafeArea(edges: .bottom)
// }
```

### 3. iOS: the 0.88 `SceneDelegate` shape (React Native owns the window)

```swift
// App/SceneDelegate.swift  (as in the 0.89 Community template)
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import UIKit

class SceneDelegate: RCTDefaultReactNativeFactoryDelegate, UIWindowSceneDelegate {
  var window: UIWindow?
  var reactNativeFactory: RCTReactNativeFactory?  // stored, or it is deallocated

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else { return }
    dependencyProvider = RCTAppDependencyProvider()
    reactNativeFactory = RCTReactNativeFactory(delegate: self)
    window = UIWindow(windowScene: windowScene)
    reactNativeFactory?.startReactNative(
      withModuleName: "RidesApp",
      in: window,
      connectionOptions: connectionOptions  // carries a launch URL or user activity
    )
  }

  // Deep links and universal links arrive on the scene, not the app delegate.
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    RCTLinkingManager.scene(scene, openURLContexts: URLContexts)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    RCTLinkingManager.scene(scene, continue: userActivity)
  }

  override func bundleURL() -> URL? {
    #if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}
```

### 4. Android: the application and a full-screen React Native activity

```kotlin
// app/src/main/java/com/rides/host/HostApplication.kt
package com.rides.host

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.rides.host.bridge.HostBridgePackage

class HostApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList = PackageList(this).packages.apply {
        add(HostBridgePackage())  // our Turbo Native Module for JS-to-native calls
      },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)  // once per process: native libs and feature flags
    initNativeServices()   // the host's own DI, analytics, auth...
  }

  private fun initNativeServices() { /* existing native setup */ }
}
```

```kotlin
// app/src/main/java/com/rides/host/help/HelpCentreActivity.kt
package com.rides.host.help

import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultReactActivityDelegate

class HelpCentreActivity : ReactActivity() {

  override fun getMainComponentName(): String = "HelpCentre"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : DefaultReactActivityDelegate(this, mainComponentName) {
      // Becomes the root component's props.
      override fun getLaunchOptions(): Bundle = Bundle().apply {
        putString("tripId", intent.getStringExtra(EXTRA_TRIP_ID))
        putString("entryPoint", intent.getStringExtra(EXTRA_ENTRY_POINT) ?: "unknown")
      }
    }

  companion object {
    private const val EXTRA_TRIP_ID = "tripId"
    private const val EXTRA_ENTRY_POINT = "entryPoint"

    fun intent(context: Context, tripId: String, entryPoint: String) =
      Intent(context, HelpCentreActivity::class.java)
        .putExtra(EXTRA_TRIP_ID, tripId)
        .putExtra(EXTRA_ENTRY_POINT, entryPoint)
  }
}
```

The activity must be declared in `AndroidManifest.xml` with a theme without an action bar, as for any React Native activity.

### 5. Android: embedding a surface in a Compose screen

```kotlin
// app/src/main/java/com/rides/host/reactnative/ReactNativeSurface.kt
package com.rides.host.reactnative

import android.app.Activity
import android.os.Bundle
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.facebook.react.ReactApplication

@Composable
fun ReactNativeSurface(
  moduleName: String,
  initialProps: Bundle?,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val activity = context as Activity
  val reactHost = checkNotNull((context.applicationContext as ReactApplication).reactHost)
  val lifecycleOwner = LocalLifecycleOwner.current

  // One surface per composable instance; the host (runtime) is shared.
  val surface = remember(moduleName) { reactHost.createSurface(activity, moduleName, initialProps) }

  DisposableEffect(surface, lifecycleOwner) {
    surface.start()
    // This activity is not a ReactActivity, so forward lifecycle to the host ourselves.
    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_RESUME -> reactHost.onHostResume(activity)
        Lifecycle.Event.ON_PAUSE -> reactHost.onHostPause(activity)
        Lifecycle.Event.ON_DESTROY -> reactHost.onHostDestroy(activity)
        else -> Unit
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
      surface.stop()  // unmounts the React tree; the host keeps running
    }
  }

  // key: the factory runs once, so a new surface needs a new AndroidView.
  key(surface) {
    AndroidView(factory = { checkNotNull(surface.view) }, modifier = modifier)
  }
}
```

> [!WARNING]
> If several composables forward `onHostResume`/`onHostPause` for the same activity, move the forwarding to the activity itself (one observer) and keep only surface start and stop in the composable. Pausing the host from one screen while another surface is visible breaks `AppState` and modules that pause work on host pause, and once this composable leaves the screen nobody forwards the activity's later pause or destroy.

### 6. JavaScript: registering entry points and the host bridge

```tsx
// index.js: one bundle, several surfaces
import {AppRegistry} from 'react-native';
import {HelpCentre} from './src/entries/HelpCentre';
import {Promotions} from './src/entries/Promotions';
import {TripReceipt} from './src/entries/TripReceipt';

AppRegistry.registerComponent('HelpCentre', () => HelpCentre);
AppRegistry.registerComponent('Promotions', () => Promotions);
AppRegistry.registerComponent('TripReceipt', () => TripReceipt);
```

```typescript
// specs/NativeHostBridge.ts: the contract between the React Native team and the native shell
import type {TurboModule, CodegenTypes} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

export type SessionEvent = {
  // 'signedIn' | 'signedOut' | 'refreshed'
  kind: string;
};

export interface Spec extends TurboModule {
  // Leave the React Native flow and return to the native screen underneath.
  dismiss(): void;
  // Ask the shell to open a native screen by route name; the shell validates it.
  openNativeScreen(route: string, params: CodegenTypes.UnsafeObject): void;
  // Native owns token refresh; JS always asks instead of caching long-lived tokens.
  getAccessToken(): Promise<string>;
  readonly onSessionChanged: CodegenTypes.EventEmitter<SessionEvent>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeHostBridge');
```

```tsx
// src/entries/HelpCentre.tsx
import {useEffect} from 'react';
import {QueryClientProvider} from '@tanstack/react-query';
import NativeHostBridge from '../../specs/NativeHostBridge';
import {queryClient} from '../queryClient';  // shared by every surface in this runtime
import {HelpNavigator} from '../help/HelpNavigator';

type Props = {tripId?: string; entryPoint: string};  // initial properties from native

export function HelpCentre({tripId, entryPoint}: Props) {
  useEffect(() => {
    const sub = NativeHostBridge.onSessionChanged(event => {
      if (event.kind === 'signedOut') {
        queryClient.clear();        // shared cache: clear it for every surface
        NativeHostBridge.dismiss(); // the shell decides where to go next
      }
    });
    return () => sub.remove();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <HelpNavigator initialTripId={tripId} entryPoint={entryPoint} />
    </QueryClientProvider>
  );
}
```

### 7. JavaScript: lifecycle, permissions and links

```tsx
// src/hooks/useRefreshOnForeground.ts
import {useEffect, useRef} from 'react';
import {useAppState} from 'react-native';  // React Native 0.89+

/** Calls `refresh` when the app returns from the background, not on first mount or after iOS `inactive`. */
export function useRefreshOnForeground(refresh: () => void) {
  const appState = useAppState();
  const previous = useRef(appState);

  useEffect(() => {
    if (previous.current === 'background' && appState === 'active') {
      refresh();
    }
    previous.current = appState;
  }, [appState, refresh]);
}
```

```tsx
// src/hooks/useCameraPermission.ts (react-native-permissions)
import {useCallback, useEffect, useState} from 'react';
import {Linking, Platform, useAppState} from 'react-native';
import {check, request, PERMISSIONS, RESULTS, type PermissionStatus} from 'react-native-permissions';

const CAMERA = Platform.select({
  ios: PERMISSIONS.IOS.CAMERA,
  default: PERMISSIONS.ANDROID.CAMERA,
});

export function useCameraPermission() {
  const [status, setStatus] = useState<PermissionStatus | 'loading'>('loading');
  const appState = useAppState();

  // Re-check whenever the app becomes active: the user may have changed it in Settings.
  useEffect(() => {
    if (appState === 'active') {
      check(CAMERA).then(next =>
        // On Android `check` never returns "blocked" (it says "denied"), so keep what `request` told us.
        setStatus(prev => (prev === RESULTS.BLOCKED && next === RESULTS.DENIED ? prev : next)),
      );
    }
  }, [appState]);

  const ask = useCallback(async () => {
    if (status === RESULTS.BLOCKED) {
      await Linking.openSettings();  // the system will not show the prompt again
      return;
    }
    setStatus(await request(CAMERA));
  }, [status]);

  return {status, ask};
}
```

```tsx
// src/linking/useIncomingLinks.ts
import {useEffect, useEffectEvent} from 'react';
import {Linking} from 'react-native';

export function useIncomingLinks(onLink: (url: string) => void) {
  // Always calls the latest onLink without re-running the effect, which would
  // deliver the launch URL again.
  const handleLink = useEffectEvent(onLink);

  useEffect(() => {
    // Cold start: the URL that launched the app (read once).
    Linking.getInitialURL().then(url => {
      if (url) handleLink(url);
    });
    // Warm: URLs that arrive while the app is running.
    const sub = Linking.addEventListener('url', ({url}) => handleLink(url));
    return () => sub.remove();
  }, []);
}
```

In a real app, React Navigation's `linking` configuration (or Expo Router) does this for you; the hook shows what happens underneath.

### 8. With `@callstack/react-native-brownfield`

```swift
// Host app (iOS), consuming the packaged XCFramework
import ReactBrownfield
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // preloadBundle evaluates JS in parallel with the rest of launch.
    ReactNativeBrownfield.shared.startReactNative(launchOptions: launchOptions, preloadBundle: true) { timings in
      Telemetry.record("rn_bundle_eval_ms", timings.jsBundleEvaluationTime)
    }
    return true
  }
}

// Later, anywhere in UIKit:
// present(ReactNativeViewController(moduleName: "HelpCentre", initialProperties: ["tripId": id]), animated: true)
```

```kotlin
// Host app (Android), consuming the packaged AAR
class HostApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    // Loads native libraries itself: do not also call loadReactNative in this process.
    ReactNativeBrownfield.initialize(this, PackageList(this).packages)
  }
}

// In a FragmentActivity:
// val view = ReactNativeBrownfield.shared.createView(this, "HelpCentre", launchOptions = props)
// container.addView(view)
```

## Pitfalls and interview traps

> [!TRAP]
> Creating a new React Native host for every screen. Each host is a full Hermes runtime, bundle evaluation and module set: hundreds of milliseconds and tens of megabytes. Create one per process, pre-warm it, and create surfaces from it.

> [!TRAP]
> Letting the factory's delegate deallocate on iOS. `RCTReactNativeFactory` holds its delegate weakly. A delegate created as a local variable in `viewDidLoad` disappears, and the next surface fails to load the bundle or crashes. Store both the factory and the delegate.

> [!TRAP]
> "AppState tells me my React Native screen is visible." It does not. On iOS it reports the whole app, so a React Native screen covered by a native modal is still `active`; on Android it follows the hosting activity, so another native activity on top reports `background`. Use navigation focus (`useFocusEffect`) inside the surface and a visibility event from the host for anything screen-specific.

> [!TRAP]
> Relying on JavaScript timers or pending promises in the background. iOS suspends the process a few seconds after backgrounding and Android may kill it at any time. Work that must finish belongs in a platform scheduler or a native background session, with JavaScript observing the result.

> [!WARNING]
> Missing `Info.plist` usage strings. Requesting camera, photos, location, contacts or microphone without the matching `NS...UsageDescription` key terminates the app on iOS. In Expo apps, add them through config plugins so prebuild keeps them.

> [!TRAP]
> Handling notification taps only with a listener. When a tap cold-starts the app, the event fires before JavaScript has registered listeners. Read the launch notification once at startup (each library has an API for it) and route after navigation is ready.

> [!TRAP]
> Two navigation stacks fighting. Pushing React Navigation screens inside a surface that sits in a `UINavigationController` with its own bar gives double headers and a back gesture that pops the wrong stack. Hide the native bar for React Native flows or give each surface a single screen, and route "back to native" through the bridge.

> [!WARNING]
> Calling `loadReactNative` and the brownfield library's `initialize` in the same process. Both load React Native feature flags, which can only be set once, and the second call crashes with a feature flag error. Pick one initialisation path.

> [!TRAP]
> Passing large objects as initial properties. They are serialised into the root props, change later only if native code replaces the whole set (`appProperties` on iOS, `updateInitProps` on Android's `ReactSurfaceImpl`), and duplicate data the JavaScript side should fetch or read from a shared cache. Pass IDs and context; fetch the rest.

## Interview questions

### Q1. What does "brownfield" mean, and why do companies choose it?

Brownfield means integrating React Native into an existing native app instead of building a new React Native app. Companies choose it because a rewrite is risky and expensive, and brownfield lets them adopt React Native incrementally: one feature, measured, then more. It lets the native shell keep what native does best (startup, navigation chrome, complex media, platform integrations) while React Native accelerates features that change often or must be identical on both platforms, and it supports OTA updates for those parts.

The cost is complexity: two toolchains, a boundary to design and maintain, dependency conflicts, and more ways to get startup and memory wrong. It pays off when the React Native part is substantial and owned by a team, not when it is one screen nobody maintains.

### Q2. How many React Native instances should a brownfield app run?

One host per process in almost every case. A host contains the Hermes runtime, the evaluated bundle and the module registry, so it is expensive in time and memory. Surfaces (root views) are cheap and many can be attached to one host at once, each rendering a component registered with `AppRegistry`. Sharing one runtime also gives shared caches and stores, which is usually desirable.

The exceptions are strong isolation requirements: separately versioned mini apps from different organisations with conflicting dependencies, or a security boundary. Even then I would first try one runtime with separate bundles loaded lazily, and accept multiple hosts only with measured memory budgets.

### Q3. Walk me through embedding a React Native screen in an existing iOS app in 0.89.

Add React Native to the project (CocoaPods, or Swift Package Manager, which is the default for new Community CLI apps since 0.89), set up the JavaScript project with an `index.js` that registers the component. In Swift, create a delegate that subclasses `RCTDefaultReactNativeFactoryDelegate`, override `bundleURL()` to return Metro in debug and the embedded `main.jsbundle` in release, and set `dependencyProvider = RCTAppDependencyProvider()`. Create `RCTReactNativeFactory(delegate:)` once and keep strong references to both, because the factory's delegate is weak. To show a screen, call `rootViewFactory.view(withModuleName:initialProperties:)` and use the returned view as a view controller's view.

Production details: a build phase that bundles JavaScript into `main.jsbundle` with Hermes bytecode, user script sandboxing disabled for that phase, pre-warming the host after launch, and a host bridge module for dismissing and auth.

### Q4. And on Android?

Make the `Application` implement `ReactApplication` with a lazy `reactHost` from `getDefaultReactHost(applicationContext, PackageList(this).packages)` and call `loadReactNative(this)` in `onCreate`. Apply the React Native Gradle plugin and autolinking in Gradle. For a full-screen React Native screen, subclass `ReactActivity`, return the component name, and pass initial props through `getLaunchOptions()` in a `DefaultReactActivityDelegate`. To embed in part of a screen, use `ReactFragment.Builder` or create a surface with `reactHost.createSurface`, start it and add its view; in Compose, wrap it in `AndroidView`.

If the hosting activity is not a `ReactActivity`, forward resume, pause, destroy and back presses to the host, otherwise `AppState`, JavaScript timers, the dev menu and lifecycle-aware modules misbehave.

### Q5. How do native and React Native code communicate in a brownfield app?

Through a deliberately small, typed boundary. Initial properties carry context when a surface is created: IDs, an entry point, feature flags, never large objects. A Turbo Native Module (I call it the host bridge) lets JavaScript ask the shell to do things: dismiss the flow, open a native screen by route, get a fresh access token, log analytics through the native pipeline. Events on that module carry native-to-JavaScript notifications such as session changes.

The design principle is single ownership: native owns auth, navigation between flows and global configuration; React Native owns what happens inside its flows. The bridge spec is versioned and reviewed by both teams, because it is the contract that lets them release independently.

### Q6. How do you keep a brownfield React Native screen from opening slowly?

Measure first: time to first frame of the surface, split into host creation, bundle load and evaluation, and first render. Then pre-warm the host after the app's own launch work (Android `reactHost.start()`, the iOS root view factory's host initialisation helper, or the brownfield library's `preloadBundle`), so the first React Native screen only pays for rendering. Ship Hermes bytecode (the default), keep the bundle lean with lazy requires for rarely used flows, and avoid heavy work in module initialisation.

On the screen itself, render a skeleton immediately from initial props and fetch data in parallel; if the entry point is predictable (for example the help button is visible), prefetch data before the tap. I would also watch memory: pre-warming on low-end devices competes with the native app's own startup, so I gate it on device class.

### Q7. How do you ship React Native to native teams who do not want Node in their builds?

Artefact integration: build the React Native project into an XCFramework and an AAR, with the JavaScript bundle and Hermes included, publish them to the company's binary repository, and let native teams add a dependency like any SDK. `@callstack/react-native-brownfield` and its CLI automate this (`package:ios`, `package:android`, `publish:android`), and Expo has brownfield support for Expo projects.

Trade-offs: native developers lose Fast Refresh unless they also run Metro with a debug artefact; React Native's transitive native dependencies still reach the host and can conflict; and a new React Native version is a new artefact version the host must adopt. I would publish debug and release variants, a changelog that calls out native dependency changes, and a compatibility matrix with the host's minimum OS and toolchain.

### Q8. What changed with `SceneDelegate` in React Native 0.88, and why?

Apple is requiring the `UIScene` lifecycle (the iOS 27 SDK requires it), so React Native 0.88 added scene support. The template now starts React Native from a `SceneDelegate` with `startReactNative(withModuleName:in:connectionOptions:)` in `scene(_:willConnectTo:options:)`, forwards deep links and user activities to `RCTLinkingManager` from the scene callbacks, and keeps `UIApplicationSupportsMultipleScenes` set to `false` because multiple scenes are not supported yet. The factory must be stored in a property. Push notification registration and other app-level callbacks stay in the `AppDelegate`.

For brownfield hosts, the important part is URL handling: if the host already uses scenes, React Native only sees deep links if the host forwards them to `RCTLinkingManager` (or routes them itself and passes them through the bridge). That works only while JavaScript is listening. The URL that cold-starts the app comes with the scene's connection options, so the host must pass it as `launchOptions` when it creates the first root view; otherwise `getInitialURL()` returns `null`.

### Q9. What are the AppState values and what is wrong with this code?

```tsx
useEffect(() => {
  const sub = AppState.addEventListener('change', state => {
    if (state === 'active') refetch();
  });
  return () => sub.remove();
}, []);
```

Values: `active`, `background`, `inactive` (iOS transitions such as the app switcher, Control Centre or an incoming call), `extension`, and `unknown` before the first value. The code refetches on every transition to `active`, including `inactive` to `active` after the user merely pulled down Control Centre, which on iOS can mean several refetches per minute. It also captures `refetch` once because of the empty dependency array, so it may call a stale function.

Better: track the previous state and refetch only when coming from `background`, use `useAppState()` (0.89) or `useEffectEvent` for the latest callback, and throttle. Data libraries such as TanStack Query already provide focus-based refetching through a focus manager wired to `AppState`.

### Q10. What happens to JavaScript when the app goes to the background?

On iOS the app gets a short period to finish, then the process is suspended: the JS thread stops, timers do not fire, in-flight requests may fail when the app resumes. Unless a background mode (audio, location, VoIP, a background task) keeps the app running, JavaScript does nothing until the user returns. On Android the process keeps running for a while, but React Native stops JavaScript timers as soon as the activity pauses, Doze and app standby restrict the network, and the system can kill the process at any time.

So JavaScript must treat backgrounding as "save state now". Persist anything important on the transition to `background`, hand long-running transfers to native background sessions or `WorkManager`, and use `expo-background-task` or equivalent for periodic work, accepting that the system decides when it runs.

### Q11. How do you handle a notification tap that cold-starts the app?

The tap launches the process, the native notification library receives it before JavaScript has loaded, and a JavaScript listener registered later misses it. So I read the launch notification explicitly once at startup through the library's API (for example "get last notification response" or "get initial notification"), store it, and route after navigation is ready. Taps while the app is running come through the listener.

Two more details: deduplicate, because some libraries also deliver the launch tap to a listener on some versions, and handle the case where the route needs authentication, by holding the pending route until sign-in completes. In a brownfield app with a native shell, the native side often owns notification handling and opens the right React Native surface with initial properties instead.

### Q12. Describe a robust runtime permission flow.

Check the status first without prompting. If it is undetermined, show our own explanation screen, then request, because iOS lets you ask only once. If granted, continue. If denied but askable (Android), explain again and offer to retry later. If blocked (iOS after a denial, Android "don't ask again"), explain and offer `Linking.openSettings()`. When the app becomes active again, re-check, because the user may have changed the setting. Also handle partial grants such as iOS limited photo library access and approximate location.

Platform requirements: an `NS...UsageDescription` string for each iOS permission, Android manifest declarations plus runtime requests, and Android 13's `POST_NOTIFICATIONS`. I wrap the whole flow in a hook so screens only see `granted`, `denied`, `blocked` and an `ask()` function.

### Q13. How would you design navigation ownership in a brownfield app?

The native shell owns navigation between flows; each React Native surface is one flow with its own internal navigator (or a single screen). Entering a flow is a native push or present of a view controller or activity hosting the surface; leaving is a call to the host bridge (`dismiss()`), and opening a native screen from React Native is `openNativeScreen(route, params)`, which the shell validates against an allow-list.

Consequences: hide the native navigation bar inside React Native flows (or render the header natively and keep React Native screens headerless, but not both), make the Android back button and iOS swipe-back go to the right stack, and send deep links through the shell's router, which decides whether the target is native or a React Native flow. A shared route table keeps analytics screen names consistent across both.

### Q14. A host app's React Native screens leak memory every time they are opened. Where do you look?

First, whether a new host is created per screen instead of reusing one; that alone leaks a runtime per visit if hosts are not destroyed. Then surfaces: on Android, surfaces created but never stopped, or a composable that recreates a surface on every recomposition; on iOS, view controllers retained by a closure in the bridge module, a notification observer or the `NavigationController` stack.

Then JavaScript: module-level stores, caches and subscriptions shared by every surface grow without limit if each surface adds listeners without removing them. A native module that never implements `invalidate()` or keeps strong references to activities is another candidate. Tools: Xcode memory graph and Instruments Allocations on iOS, Android Studio's memory profiler and heap dumps, and Hermes heap snapshots in React Native DevTools for the JavaScript side.

### Q15. Compare React Native brownfield with Flutter Add-to-App.

The models line up: a Flutter engine corresponds to the React Native host and a `FlutterViewController`, `FlutterActivity` or `FlutterFragment` corresponds to a surface. Both recommend pre-warming and caching the engine or host. The difference is concurrency: one React Native host renders many surfaces simultaneously from one JavaScript runtime, so several React Native screens on the stack share one runtime and one cache. Flutter needs `FlutterEngineGroup` to make multiple engines cheaper, and each view still has its own engine and isolate, so state is not shared by default.

Rendering differs too: React Native surfaces are native view hierarchies, so they mix naturally with native views, while Flutter renders into its own surface. Packaging is similar (Flutter builds frameworks and AARs for Add-to-App just as the brownfield CLI does), and both make the host inherit the framework's native dependencies and minimum versions.

### Q16. Your company wants three product teams to ship React Native features inside the native super app, each on its own release cadence. Propose an architecture.

One React Native host in the app, owned by a platform team, with a shared core bundle (React, React Native, navigation, design system, host bridge, networking) and per-team feature bundles or entry points loaded lazily. A contract layer: the host bridge spec, a design system package and shared state APIs (auth, feature flags, analytics) that teams consume but do not fork. Each team owns its surfaces' code, tests and OTA channel, within a runtime version the platform team defines, so a JavaScript-only change ships over the air without a store release, and native changes go through the app's release train.

Governance: one React Native version for the whole app, upgraded by the platform team on a schedule; a dependency allow-list so two teams do not ship two versions of a native library; performance budgets per surface (time to first frame, memory) enforced in CI; and crash and error reporting tagged by surface and team. The system design topic "Design a super app and brownfield platform" goes deeper.

### Q17. What are the risks of upgrading React Native in a brownfield app, and how do you manage them?

The React Native version is effectively a native dependency of the host: an upgrade can raise the iOS deployment target, Android `minSdk`, Kotlin, AGP or Xcode requirements, change transitive native dependencies, and remove APIs that the host's integration code uses (for example the bridge-era APIs removed in bridgeless releases, or `RCTAppDelegate` being deprecated in favour of the factory). The JavaScript side must also stay compatible with every native module in the bundle.

I manage it with a compatibility matrix maintained by the platform team, upgrading one minor at a time while it is still supported (the latest three minors are supported), integration tests that open every registered surface on both platforms, a runtime version policy so OTA updates never reach binaries with mismatched native code, and an early branch of the host app that consumes release candidates.

## Problem solving

### Problem 1: Plan an incremental adoption

A ride-hailing company has mature Swift and Kotlin apps. Leadership wants the in-app "Help and Support" section (about 25 screens, changes weekly) moved to React Native within two quarters without hurting the core ride flow. Write the plan.

#### Solution

**Scope and success criteria.** Help and Support only; the ride flow stays native. Success: feature parity, time to first frame of the help entry under 300 ms on the p75 Android device, no regression in app start time or crash-free sessions, and weekly OTA releases for help content.

**Architecture.**

- One React Native host, created lazily and pre-warmed after the native app reaches its first idle moment on mid and high tier devices (not on low tier, to protect start-up).
- One surface for the whole Help flow with an internal stack navigator; native opens it from three entry points with initial properties (`entryPoint`, optional `tripId`).
- A `NativeHostBridge` Turbo Native Module: `dismiss`, `openNativeScreen` (allow-listed routes such as trip details), `getAccessToken` (native owns refresh), `track` (native analytics pipeline), and `onSessionChanged`.
- Artefact integration: the React Native team publishes an XCFramework and AAR per release; native teams bump a version. Debug artefacts plus documented Metro setup for engineers who work across the boundary.

**Rollout.**

1. Spike (two weeks): integrate a hello-world surface, measure host start-up and memory, resolve native dependency conflicts, agree the bridge spec.
2. Build behind a remote flag; dogfood internally.
3. Staged rollout by percentage and platform, with the native help section kept as the fallback until parity and metrics hold.
4. Remove the native implementation after one stable quarter.

**Risks called out.** Native dependency conflicts (owned by a named engineer during the spike), navigation and back-gesture issues (tested on both platforms in end-to-end suites), React Native upgrade cadence (platform team owns it, quarterly), and OTA safety (runtime versions tied to native artefact versions).

### Problem 2: Fix the stale-data bug

In a brownfield app, a React Native "Wallet" surface is pushed on top of a native screen. Users top up their balance in a native payment sheet presented over the Wallet and return, but the Wallet shows the old balance. The code:

```tsx
export function Wallet() {
  const {data, refetch} = useQuery({queryKey: ['balance'], queryFn: fetchBalance});
  const appState = useAppState();

  useEffect(() => {
    if (appState === 'active') refetch();
  }, [appState, refetch]);

  return <BalanceCard balance={data?.amount} />;
}
```

#### Solution

The native payment sheet is presented inside the same app, so `AppState` never leaves `active` (on iOS always, on Android unless the sheet is a separate activity): the effect does not re-run and nothing refetches. `AppState` does not say whether the React Native surface is visible or whether something changed underneath it.

Fix the cause rather than polling: the native payment flow knows when a top-up succeeds, so the host should tell JavaScript.

```typescript
// specs/NativeHostBridge.ts (addition)
export type WalletEvent = {kind: string}; // 'topUpCompleted' | 'cardRemoved'
// inside Spec:
readonly onWalletChanged: CodegenTypes.EventEmitter<WalletEvent>;
```

```tsx
// src/wallet/useWalletSync.ts
import {useEffect} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import NativeHostBridge from '../../specs/NativeHostBridge';

export function useWalletSync() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const sub = NativeHostBridge.onWalletChanged(() => {
      // Invalidate rather than refetch directly: every mounted observer updates.
      queryClient.invalidateQueries({queryKey: ['balance']});
    });
    return () => sub.remove();
  }, [queryClient]);
}
```

Keep the foreground refetch for the separate case of returning from the background, but only on a `background` to `active` transition, and let TanStack Query's focus manager handle it rather than a hand-written effect. The general lesson: in brownfield, explicit events from the host beat inferring state from the lifecycle.

### Problem 3: Route notification taps reliably

Product reports that tapping a "Your receipt is ready" notification opens the receipt when the app is running but only opens the home screen when the app was closed. The receipt lives in a React Native surface; the notification payload has `{"type": "receipt", "tripId": "t_123"}`. Design the fix for both a React Native app and a brownfield host.

#### Solution

**Why it fails:** on a cold start the tap event is delivered while the app is launching, before JavaScript registers its listener (and before navigation is mounted), so the event is lost and the app shows its default route.

**React Native app (React Native owns the window):**

```tsx
// src/notifications/useNotificationRouting.ts
import {useEffect, useState} from 'react';
import * as Notifications from 'expo-notifications';
import {useNavigationReady, navigateToReceipt} from '../navigation';

function tripIdOf(response: Notifications.NotificationResponse | null): string | null {
  const tripId = response?.notification.request.content.data?.tripId;
  return typeof tripId === 'string' ? tripId : null;  // validate untrusted payload data
}

export function useNotificationRouting() {
  const navigationReady = useNavigationReady();
  // State, not a ref: setting it must re-render so the routing effect re-runs.
  const [pendingTripId, setPendingTripId] = useState<string | null>(null);

  useEffect(() => {
    // 1. Cold start: read the response that launched the app, once.
    const launchTripId = tripIdOf(Notifications.getLastNotificationResponse());
    if (launchTripId) setPendingTripId(launchTripId);
    // 2. Warm: taps while running.
    const sub = Notifications.addNotificationResponseReceivedListener(response => {
      const tripId = tripIdOf(response);
      if (tripId) setPendingTripId(tripId);
    });
    return () => sub.remove();
  }, []);

  // 3. Route only once navigation is mounted (and, if needed, the user is signed in).
  useEffect(() => {
    if (navigationReady && pendingTripId) {
      navigateToReceipt(pendingTripId);
      setPendingTripId(null);
    }
  }, [navigationReady, pendingTripId]);
}
```

Deduplicate by notification identifier if the library can deliver the launch response to both paths, and validate `tripId` before navigating.

**Brownfield host (native owns notifications):** handle the tap natively in `userNotificationCenter(_:didReceive:withCompletionHandler:)` on iOS and in the launch or `onNewIntent` intent on Android, which both see cold-start taps reliably. The native router opens the receipt surface with initial properties `{"tripId": "t_123", "entryPoint": "notification"}`. React Native then needs no notification code at all, which is simpler and keeps one owner for notification routing.

## Recap

- Brownfield adds React Native to an existing native app incrementally; the native shell keeps navigation between flows, auth and global configuration.
- One React Native host per process, pre-warmed; many cheap surfaces, each a component registered with `AppRegistry`, sharing one JavaScript runtime and its caches.
- iOS: `RCTReactNativeFactory` plus a `RCTDefaultReactNativeFactoryDelegate` subclass (keep the delegate strongly; the factory's reference is weak), `rootViewFactory.view(withModuleName:initialProperties:)`. 0.88 adds `SceneDelegate` support with `RCTLinkingManager.scene` forwarding; `RCTAppDelegate` is deprecated.
- Android: `ReactApplication` with `getDefaultReactHost`, `loadReactNative(this)` once, `ReactActivity` with launch options, `ReactFragment` or `reactHost.createSurface` for embedding; forward lifecycle when the host activity is not a `ReactActivity`.
- Deliver by source integration or as XCFramework and AAR artefacts (for example with `@callstack/react-native-brownfield`); budget for native dependency conflicts.
- Cross the boundary with initial properties (IDs only), a typed host bridge Turbo Native Module, and events.
- `AppState`: `active`, `inactive` (iOS), `background`; `useAppState()` in 0.89; it does not tell you whether a surface is visible (whole app on iOS, hosting activity on Android). JavaScript does not run reliably in the background; use platform schedulers and native background sessions.
- Push: native APNs and FCM underneath, Android 13 runtime permission, read the launch notification on cold start, never depend on silent pushes.
- Permissions: usage strings, check-explain-request-blocked-settings, re-check on foreground. Links: `getInitialURL` for cold start, `addEventListener('url')` while running.
- Versus Flutter Add-to-App: same engine and view model, but one React Native host serves many simultaneous surfaces from one runtime.
