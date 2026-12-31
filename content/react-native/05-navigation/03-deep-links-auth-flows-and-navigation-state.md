---
title: Deep Links, Auth Flows & Navigation State
summary: Custom schemes, universal links and app links end to end, how a URL becomes navigation state, cold and warm starts, notification taps, declarative auth flows and pending links, state persistence, navigating from outside React, Android back handling, screen tracking and deep link security.
level: senior
tags: [react-native, navigation, deep-linking, universal-links, app-links, authentication, analytics]
checked: 2026-12-23
---

## Overview

A grandmother gets a link to the family album and taps it. The app opens and asks her to sign in, which she does. Then she reads "You have no albums yet". She tells the family that the invitation is broken, taps the same link again, and this time the album opens.

Nothing was wrong with the link. On the first tap the app only had its signed-out screens, so there was no album screen for the URL to open, and the link was dropped. Signing in brought the other screens, but by then nothing remembered where she had wanted to go. Who should keep that link, for how long, and what if a different person signs in?

A deep link opens a specific screen of your app from outside it: a link in an email, a QR code, a push notification, a marketing campaign, another app, or a web page. On mobile there are three kinds, with very different trust properties:

- **Custom URL schemes** (`myapp://orders/42`): easy, but any app can register the same scheme, and nothing proves the link is yours.
- **Universal links** on iOS and **App Links** on Android (`https://app.example.com/orders/42`): ordinary HTTPS URLs that the operating system opens in your app only after verifying, through a file on your domain, that the domain and the app belong together. If the app is not installed, the same URL opens the website.
- **Deferred deep links**: the link survives an app install, so a new user lands on the right screen after installing from the store. That needs a third-party attribution service; Firebase Dynamic Links, which many apps used for this, was shut down in August 2025.

Deep linking is where navigation meets authentication, security and analytics. Interviewers also ask why universal links silently stop working, how a notification tap navigates on a cold start, why you must not navigate manually after sign-in, and how to persist navigation state safely. This topic answers them for React Navigation and Expo Router; the navigators have their own topics.

## How it works under the hood

### From a tap to a screen

```mermaid
sequenceDiagram
  participant U as User
  participant OS as Operating system
  participant App as Native app
  participant L as Linking layer
  participant Nav as Navigation
  U->>OS: taps https link
  OS->>OS: check domain association for installed apps
  OS->>App: launch or resume with the URL
  App->>L: initial URL or url event
  L->>L: filter, rewrite, match prefix
  L->>Nav: parse path into a navigation state
  Nav->>Nav: guards decide which screens exist
  Nav-->>U: render target screen with params
```

Two entry paths matter:

- **Cold start**: the app was not running. The URL is delivered with the launch, and JavaScript reads it with `Linking.getInitialURL()` once the runtime starts.
- **Warm start**: the app was in the background or foreground. The URL arrives as an event, observed with `Linking.addEventListener('url', handler)`.

On iOS, URLs arrive through the app delegate or, for apps that adopt scenes, the scene delegate (React Native 0.88 added `SceneDelegate` support, which the iOS 27 SDK requires): `openURL` for custom schemes, a `continueUserActivity` with `NSUserActivityTypeBrowsingWeb` for universal links. The templates forward both to React Native's `RCTLinkingManager`. On Android, URLs arrive as `ACTION_VIEW` intents to the activity declared with matching intent filters.

### Universal links (iOS)

Requirements:

1. The app has the **Associated Domains** entitlement with `applinks:app.example.com` (Expo: `ios.associatedDomains` in the app config).
2. The domain serves `https://app.example.com/.well-known/apple-app-site-association` (no extension), over HTTPS, with no redirects, as JSON. It lists the app's team and bundle identifiers and the paths it handles, using `components` patterns that can include or exclude paths, query items and fragments.
3. Apple's CDN fetches that file when the app is installed or updated, not on every tap. Changes to the file can take time to reach devices; for development, the entitlement's `?mode=developer` suffix makes the device fetch directly.

Behaviour to know: a universal link opens the app when the user taps it in most apps, but not when typed into Safari's address bar, and a link to the same domain from within a page in Safari usually stays in Safari. If the user chooses "Open in Safari" from the banner, iOS remembers that choice for the domain.

The same association file enables password autofill (`webcredentials:`) and passkeys for the domain.

### App Links (Android)

Requirements:

1. An intent filter on the activity with `android:autoVerify="true"`, `ACTION_VIEW`, the `BROWSABLE` and `DEFAULT` categories, `https` scheme and the host (Expo: `android.intentFilters` with `autoVerify: true`).
2. The domain serves `https://app.example.com/.well-known/assetlinks.json` with the package name and the **SHA-256 fingerprints of the signing certificates**.
3. Android verifies at install time. On Android 12 and later, links whose domain failed verification open in the browser instead of offering your app.

The classic failure: listing only the upload key's fingerprint. With Play App Signing, Google re-signs the app with the **app signing key**, so the fingerprint from the Play Console's app signing page must be in `assetlinks.json` (keep the upload and debug fingerprints too for internal builds). `adb shell pm get-app-links com.example.app` shows the verification state per domain.

### Custom schemes

Custom schemes are registered in `CFBundleURLTypes` on iOS and an intent filter with your scheme on Android (Expo: the `scheme` field). They work without a website and are fine for OAuth redirects through the system authentication session, development and app-to-app calls you control. They are not proof of origin: another app can register the same scheme, and on Android the user may get a chooser. Never accept sensitive data or perform actions based only on a custom scheme URL.

### URL to state in React Navigation

React Navigation's `linking` option maps paths to screens:

- `prefixes`: the schemes and domains to strip (`myapp://`, `https://app.example.com`). In version 8 prefixes become optional with static config.
- `config.screens`: a tree mirroring the navigator tree, with path patterns like `orders/:orderId`, `parse` and `stringify` functions for params, and `'*'` for a not-found screen. With the static API, `linking: { path: 'orders/:orderId' }` sits on each screen, and `enabled: 'auto'` generates paths for the rest.
- `getStateFromPath` and `getPathFromState`: the functions that do the conversion, which you can wrap to rewrite legacy URLs.
- `getInitialURL` and `subscribe`: override where URLs come from, which is how you add push notification taps or a third-party link SDK to the same pipeline.
- `filter`: ignore URLs that are not navigation, such as OAuth redirects handled elsewhere.

The resulting state includes parent routes. With nested navigators, a link to `orders/42` builds the root stack, the tab navigator and the order screen, and `initialRouteName` on a nested stack decides what sits underneath so that back works.

In Expo Router, the linking configuration is generated from files, and `+native-intent.tsx` with `redirectSystemPath` is the hook for rewriting incoming URLs.

### Auth flows are declarative

Both libraries model authentication as **which screens exist**, not as a navigation event:

- React Navigation dynamic API: render the signed-in screens or the signed-out screens conditionally.
- React Navigation static API: `groups` with `if: useIsSignedIn` and `if: useIsSignedOut`.
- Expo Router: `Stack.Protected guard={signedIn}` (with `redirectTo` since SDK 58).

When the auth state changes, the navigator's route names change, the screens that no longer exist are removed and the navigator shows the first available screen. You never call `navigate('Home')` after sign-in; React Navigation reports an error if you navigate to a screen that does not exist in the new state. The benefits are that the back button can never return to the sign-in screen after sign-in (or to private screens after sign-out), and the rules live in one place.

### The pending link problem

A signed-out user taps `https://app.example.com/orders/42`. The orders screen does not exist yet, so the link is dropped and the user lands on sign-in. After signing in, they are on the home screen, not their order. Solutions:

- React Navigation offers a navigator behaviour that remembers the last unhandled action and retries it when route names change (`UNSTABLE_routeNamesChangeBehavior: 'lastUnhandled'` in 7.x, stable as `routeNamesChangeBehavior` in version 8).
- A manual **pending link** store: the linking layer saves a URL it could not handle while signed out, and after sign-in the app opens it. This also works for links that need data loading first.
- In Expo Router, a guard with `redirectTo` sends the user to sign-in; the app records the original href and replays it after sign-in.

### State persistence

Because navigation state is plain data, you can save it on every change (`onStateChange`) and restore it on launch (`initialState`). It is invaluable in development (Fast Refresh and restarts keep you on the screen you are building), and sometimes in production for long flows. Risks in production: restoring a state that refers to screens or params that a new app version removed or renamed, restoring into screens whose data is gone, and restoring sensitive screens without re-authentication. Version the saved state with the app build and discard on mismatch, skip restoration when the app was opened by a deep link, and exclude sensitive screens. React Navigation 8 adds a `persistor` prop to make this a first-class option.

### Navigating from outside React

Push notification handlers, API interceptors (session expired) and store middleware need to navigate without a `navigation` prop. React Navigation provides `createNavigationContainerRef()`, passed to the container; `navigationRef.isReady()` tells you whether the navigators have mounted, and `onReady` fires when they have. Until then, queue the intent. Expo Router exposes an importable `router` object with the same caveat: the root layout must have rendered a navigator.

### Back handling on Android

The native stack and tab navigators handle the hardware back button and gesture for you. For custom behaviour, prefer declarative APIs (`usePreventRemove` to confirm leaving a screen). For non-navigation back behaviour (closing a custom bottom sheet, clearing a search field), use `BackHandler.addEventListener('hardwareBackPress', handler)`, return `true` to consume the event, and remove the subscription on blur. Android's predictive back gesture shows the user where back will go before they release it, so code that decides at the last moment, or that consumes back silently, makes the system animation lie. Keep back handling predictable and registered only while it applies.

### Screen tracking

Analytics needs a screen view each time the focused route changes. With React Navigation, read the current route on `onReady` (the first screen) and in `onStateChange` (every change), compare with the previous route name and log when it changed. With Expo Router, observe `usePathname()` and the global params in the root layout, which is the legitimate use of `useGlobalSearchParams`. Log route names or normalised path patterns, not raw paths with ids, to keep analytics cardinality sane and avoid sending personal data.

> [!NOTE]
> **Coming from Flutter or iOS:** universal links arrive in UIKit as an `NSUserActivity` and in SwiftUI through `onOpenURL` or `onContinueUserActivity`; React Native's `Linking` is a thin bridge over the same callbacks. go_router's deep linking (a URL parsed into a route match list) and its top-level `redirect` for auth are the closest analogues of React Navigation's `linking` config and declarative auth groups; `refreshListenable` on go_router plays the role of re-rendering the navigator when auth state changes.

## Code examples

### Expo app config for schemes, universal links and app links

```json
{
  "expo": {
    "scheme": "marketapp",
    "ios": {
      "bundleIdentifier": "com.example.market",
      "associatedDomains": ["applinks:app.example.com", "webcredentials:app.example.com"]
    },
    "android": {
      "package": "com.example.market",
      "intentFilters": [
        {
          "action": "VIEW",
          "autoVerify": true,
          "data": [{ "scheme": "https", "host": "app.example.com", "pathPrefix": "/orders" }],
          "category": ["BROWSABLE", "DEFAULT"]
        }
      ]
    }
  }
}
```

### The association files on the domain

```json
{
  "applinks": {
    "details": [
      {
        "appIDs": ["ABCDE12345.com.example.market"],
        "components": [
          { "/": "/orders/*", "comment": "order details" },
          { "/": "/listings/*" },
          { "/": "/account/delete", "exclude": true, "comment": "keep destructive pages on the web" }
        ]
      }
    ]
  },
  "webcredentials": {
    "apps": ["ABCDE12345.com.example.market"]
  }
}
```

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.example.market",
      "sha256_cert_fingerprints": [
        "AA:BB:...:FF",
        "11:22:...:99"
      ]
    }
  }
]
```

The first file is served at `/.well-known/apple-app-site-association`, the second at `/.well-known/assetlinks.json`. The Android fingerprints must include the Play App Signing key from the Play Console, not only your upload key.

### React Navigation linking with notifications in the same pipeline

```tsx
import { NavigationContainer, createNavigationContainerRef, type LinkingOptions } from '@react-navigation/native';
import { Linking } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { RootStackParamList } from './types';
import { RootNavigator } from './RootNavigator';
import { analytics } from './analytics';

export const navigationRef = createNavigationContainerRef<RootStackParamList>();

const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['marketapp://', 'https://app.example.com'],
  // Ignore OAuth redirects; the auth session handles those.
  filter: (url) => !url.includes('/oauth/callback'),
  config: {
    screens: {
      Tabs: {
        screens: {
          Home: '',
          Orders: {
            initialRouteName: 'OrderList',      // so back works after a deep link
            screens: {
              OrderList: 'orders',
              // Params arrive already URL-decoded. Use `parse` to convert, never to decode again.
              OrderDetails: { path: 'orders/:orderId', parse: { orderId: (value: string) => value.trim() } },
            },
          },
        },
      },
      NotFound: '*',
    },
  },

  // Cold start: a link URL, or the notification the user tapped to launch the app.
  async getInitialURL() {
    const url = await Linking.getInitialURL();
    if (url) return url;
    const response = Notifications.getLastNotificationResponse();
    Notifications.clearLastNotificationResponse();   // a JS reload must not replay the tap
    return urlFromResponse(response);
  },

  // Warm start: link events and notification taps while running.
  subscribe(listener) {
    const linkSubscription = Linking.addEventListener('url', ({ url }) => listener(url));
    const notificationSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const url = urlFromResponse(response);
      if (url) listener(url);
    });
    return () => {
      linkSubscription.remove();
      notificationSubscription.remove();
    };
  },
};

// The tap that launched the app can reach both paths above: handle each notification once.
let handledId: string | null = null;

function urlFromResponse(response: Notifications.NotificationResponse | null): string | null {
  if (!response || response.notification.request.identifier === handledId) return null;
  handledId = response.notification.request.identifier;
  const url = response.notification.request.content.data?.url;
  // Only accept our own URLs from push payloads.
  return typeof url === 'string' && url.startsWith('https://app.example.com/') ? url : null;
}

export function AppNavigation() {
  return (
    <NavigationContainer
      ref={navigationRef}
      linking={linking}
      onReady={() => analytics.trackScreen(navigationRef.getCurrentRoute()?.name)}
    >
      <RootNavigator />
    </NavigationContainer>
  );
}
```

### A declarative auth flow with session restoration

```tsx
import { useEffect, useState } from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import * as SecureStore from 'expo-secure-store';
import * as SplashScreen from 'expo-splash-screen';
import { AuthContext, type Session } from './auth';

SplashScreen.preventAutoHideAsync();

const Stack = createNativeStackNavigator();

export function RootNavigator() {
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let restored: Session | null = null;
      try {
        const token = await SecureStore.getItemAsync('refreshToken');
        if (token && !cancelled) restored = await refreshSession(token);   // has its own timeout
      } catch (error) {
        // Only a refresh token the server rejects (400/401) means signed out. Offline, a timeout
        // or a 5xx keeps the cached session, and the API layer refreshes later.
        if (!isTokenRejected(error)) restored = await loadCachedSession().catch(() => null);
      }
      if (cancelled) return;
      setSession(restored);
      setRestoring(false);
      void SplashScreen.hideAsync();    // hide the native splash only when we know
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (restoring) return null;           // native splash is still visible

  return (
    <AuthContext value={{ session, setSession }}>
      <Stack.Navigator>
        {session ? (
          // Signed in: these screens exist. Back can never reach SignIn.
          <Stack.Group>
            <Stack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false }} />
            <Stack.Screen name="Checkout" component={CheckoutScreen} />
          </Stack.Group>
        ) : (
          <Stack.Group screenOptions={{ headerShown: false }}>
            <Stack.Screen
              name="SignIn"
              component={SignInScreen}
              // Animate sign-out as a pop so it feels like leaving, not arriving.
              options={{ animationTypeForReplace: 'pop' }}
            />
            <Stack.Screen name="VerifyCode" component={VerifyCodeScreen} />
          </Stack.Group>
        )}
      </Stack.Navigator>
    </AuthContext>
  );
}
```

`<AuthContext value>` uses React 19's context-as-provider syntax. Sign-in calls `setSession`, and the navigator swaps groups on its own. The screens, `refreshSession`, `isTokenRejected` and `loadCachedSession` are app code defined elsewhere.

### A pending-link store that survives sign-in

```typescript
// pendingLink.ts: a tiny module-level store, independent of React.
let pending: string | null = null;

export const pendingLink = {
  save(url: string) {
    pending = url;
  },
  take(): string | null {
    const url = pending;
    pending = null;           // replay at most once
    return url;
  },
};
```

```tsx
import { Linking } from 'react-native';
import { getStateFromPath, type LinkingOptions } from '@react-navigation/native';
import { pendingLink } from './pendingLink';
import { authStore } from './authStore';
import { navigationRef } from './navigationRef';

const PROTECTED_PREFIXES = ['orders', 'account', 'checkout'];

export const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['marketapp://', 'https://app.example.com'],
  config: { screens: { /* as above, plus SignIn: 'sign-in' */ } },
  // Mount the container only after the session is restored. On a cold start this runs with the
  // initial URL, and "still restoring" would look like "signed out".
  getStateFromPath(path, options) {
    const firstSegment = path.replace(/^\//, '').split(/[/?#]/)[0];
    if (!authStore.isSignedIn() && PROTECTED_PREFIXES.includes(firstSegment)) {
      pendingLink.save(path);                    // remember the intent
      return getStateFromPath('sign-in', options);
    }
    return getStateFromPath(path, options);
  },
};

// Call it from an effect of the first signed-in screen (TabsScreen here), not right after
// setSession: by then the signed-in screens exist.
export function replayPendingLink() {
  if (!navigationRef.isReady()) return;
  const path = pendingLink.take();
  if (path) void Linking.openURL(`marketapp://${path.replace(/^\//, '')}`);
}
```

Replaying through `Linking.openURL` with your own scheme sends the URL back through the same linking pipeline, so parsing, validation and analytics stay in one place. It does go out through the operating system, and another app could claim the scheme, so for sensitive paths hand the URL to the `listener` you received in `subscribe` instead.

### Expo Router: rewriting and validating incoming links

```tsx
// src/app/+native-intent.tsx
import { z } from 'zod';

const legacyListing = z.object({ id: z.string().regex(/^\d+$/) });

// `path` is the whole incoming URL (scheme included), or a bare path.
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    // In marketapp://listings/1 a URL parser reads "listings" as the host, so swap the prefix first.
    const url = new URL(path.replace(/^marketapp:\/\/\/?/, 'https://app.example.com/'), 'https://app.example.com');

    // Legacy format from old emails: /p?id=123 -> /listings/123
    if (url.pathname === '/p') {
      const parsed = legacyListing.safeParse({ id: url.searchParams.get('id') });
      return parsed.success ? `/listings/${parsed.data.id}` : '/';
    }

    // Strip tracking parameters before they reach screens and analytics.
    url.searchParams.delete('utm_source');
    url.searchParams.delete('utm_campaign');
    return url.pathname + (url.search || '');
  } catch {
    // Never crash on a malformed link: fall back to home.
    return '/';
  }
}
```

### Screen tracking with deduplication

```tsx
import { useRef, type ReactNode } from 'react';
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native';
import { analytics } from './analytics';

export function TrackedNavigation({ children }: { children: ReactNode }) {
  const navigationRef = useNavigationContainerRef();
  const currentRouteName = useRef<string | undefined>(undefined);

  return (
    <NavigationContainer
      ref={navigationRef}
      onReady={() => {
        currentRouteName.current = navigationRef.getCurrentRoute()?.name;
        analytics.screen(currentRouteName.current);          // the first screen
      }}
      onStateChange={() => {
        const previous = currentRouteName.current;
        const current = navigationRef.getCurrentRoute()?.name;
        if (current && current !== previous) {
          analytics.screen(current);                          // route name, not raw path
        }
        currentRouteName.current = current;
      }}
    >
      {children}
    </NavigationContainer>
  );
}
```

### Android back for non-navigation UI

```tsx
import { useCallback } from 'react';
import { BackHandler } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';

export function useCloseOnBack(isOpen: boolean, close: () => void) {
  useFocusEffect(
    useCallback(() => {
      if (!isOpen) return;                         // register only while it applies
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        close();
        return true;                               // consumed: do not pop the screen
      });
      return () => subscription.remove();          // removeEventListener no longer exists
    }, [isOpen, close]),
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Universal links work in the simulator, so they work." Association files are fetched by Apple's CDN at install time, must be served over HTTPS without redirects, and are cached. A redirect from `example.com` to `www.example.com`, a wrong team id, or a file served with an HTML error page silently breaks every link. Verify the file's URL directly and test on a fresh install.

> [!TRAP]
> Android App Links fail only in production builds. The `assetlinks.json` lists the upload key fingerprint, but Play App Signing re-signs with the app signing key. Add the fingerprint from the Play Console's app signing page.

> [!TRAP]
> Navigating manually after sign-in or sign-out (`navigation.navigate('Home')`). With conditional screens or guards, the navigator changes on its own; manual navigation fights it, errors when the target screen does not exist yet, and can leave the sign-in screen in the back stack.

> [!WARNING]
> Performing actions directly from a deep link: `marketapp://transfer?to=123&amount=500` that sends money, or a link that deletes an account. Links can be crafted by anyone. A deep link should only navigate to a screen; any state-changing action requires the user to confirm in the app, with authentication.

> [!TRAP]
> Trusting deep link params as typed data. `orderId` can be `../../admin`, a 10 MB string or missing. Parse and validate every param (`parse` functions in the linking config, zod in `+native-intent.tsx` or in the screen), and treat unknown links as not found rather than crashing.

> [!WARNING]
> Putting tokens in URLs (magic links with long-lived tokens, OAuth tokens in redirect fragments that are logged). URLs end up in logs, analytics, referrers and screenshots. Use short-lived, single-use codes exchanged over HTTPS, and PKCE for OAuth.

> [!TRAP]
> Restoring persisted navigation state after an app update and crashing because a screen was renamed or a param changed shape. Version the saved state, validate it, and fall back to the default state on any mismatch.

> [!TRAP]
> Calling `navigationRef.navigate()` from a push handler before the container is ready, on a cold start. The call is ignored or warns. Check `isReady()`, queue the intent and flush it in `onReady`, or route notification taps through `getInitialURL` and `subscribe` so the linking layer handles timing.

## Interview questions

### Q1. What is the difference between a custom URL scheme and a universal link or App Link?

A custom scheme (`myapp://orders/42`) is registered by the app alone. It is simple and needs no website, but nothing proves ownership: another app can register the same scheme, Android may show a chooser, and if the app is not installed the link does nothing. A universal link (iOS) or App Link (Android) is an ordinary HTTPS URL on a domain you control. The operating system verifies a two-way association: the app declares the domain (Associated Domains entitlement or an `autoVerify` intent filter) and the domain publishes a file naming the app (`apple-app-site-association`, `assetlinks.json`). Only then does the OS open those URLs in the app; otherwise they open the website.

So for anything shared publicly (emails, marketing, social), I use verified HTTPS links: they cannot be hijacked by another app and they degrade gracefully to the web. Custom schemes remain useful for OAuth redirects through the system authentication session, development tools and app-to-app integrations you control.

### Q2. Universal links stopped working after a release. How do you investigate?

Start at the domain: fetch `https://domain/.well-known/apple-app-site-association` directly and check it returns 200 with JSON, over HTTPS, with **no redirects**, the correct team id and bundle id, and path patterns that include the failing path. Infrastructure changes (a CDN, a redirect to `www`, a web deploy that dropped the file, an authentication wall in front of `.well-known`) are the most common cause.

Then the app: confirm the release build still has the Associated Domains entitlement with the right domain, and that the provisioning profile includes the capability. Remember the association is fetched through Apple's CDN when the app is installed or updated, so test with a fresh install and give caches time. Then the device behaviour: a user who previously tapped "Open in Safari" in the banner has disabled the association for that domain until they choose to open in the app again; typing the URL in Safari never opens the app. Finally the JS side: is the URL arriving (log `Linking.getInitialURL()` and `url` events) but failing to match the linking config?

### Q3. How do Android App Links get verified, and what usually breaks them?

The app declares an intent filter with `android:autoVerify="true"`, the `VIEW` action, the `BROWSABLE` and `DEFAULT` categories, the `https` scheme and the host. At install time Android fetches `https://host/.well-known/assetlinks.json` for every host in those filters and checks that it names the package and one of the app's signing certificate SHA-256 fingerprints. On Android 12 and later, if verification fails the link opens in the browser.

The usual breakages: the fingerprint is the upload key's rather than the Play App Signing key's; one host in the filter (for example `www`) has no file, which on older versions failed the whole verification; the file is behind a redirect or returns HTML; or the intent filter is on the wrong activity. `adb shell pm get-app-links <package>` shows the per-domain status, and `adb shell pm verify-app-links --re-verify <package>` re-runs verification during debugging.

### Q4. How does React Navigation turn a URL into a screen?

The container's `linking` option strips a matching prefix, then `getStateFromPath` matches the remaining path against the `config.screens` tree (or the per-screen `linking` paths in the static API) and produces a navigation state: every parent navigator's route plus the target route with params parsed by your `parse` functions. Nested stacks can declare `initialRouteName` so the deep-linked screen has something underneath for back. Unmatched paths go to the `'*'` route if you defined one.

The container then resets to that state on a cold start, or dispatches it as a navigation on a warm start. The reverse, `getPathFromState`, gives each state a URL, which powers web URLs and `Link`. You can wrap both functions to support legacy formats, and override `getInitialURL` and `subscribe` to feed URLs from other sources such as notification taps or an attribution SDK. In Expo Router, the same configuration is generated from the file tree, and `+native-intent.tsx` is the rewrite hook.

### Q5. How do cold-start and warm-start links differ, and how do you handle both?

On a cold start the app launches because of the link; JavaScript is not running yet, so the URL is stored natively and read with `Linking.getInitialURL()` after the runtime starts. On a warm start the app is already running and receives a `url` event. Both must lead to the same parsing and navigation code.

React Navigation and Expo Router handle both for you when the linking configuration is set. The traps are in custom sources: a notification tap that launched the app is not a `Linking` URL, so you read it with the notification library's "last response" API in `getInitialURL` and its response listener in `subscribe`. Also, on a cold start the initial URL competes with session restoration and persisted state: restore the session first (behind the native splash), skip restoring persisted navigation state when the app was opened by a link, then apply the link.

### Q6. A signed-out user opens a link to their order. What should happen, and how do you implement it?

They should sign in and then land on the order, not on the home screen. The naive implementation drops the link, because the order screen does not exist in the signed-out navigator.

Implementations: capture the unhandled link as a pending intent when the user is signed out (in a wrapped `getStateFromPath`, or a guard's redirect), send them to sign-in, and replay it once after sign-in through the same linking pipeline. React Navigation can do this at the navigator level by remembering the last unhandled action and retrying it when route names change (`UNSTABLE_routeNamesChangeBehavior: 'lastUnhandled'` in 7.x, stable in version 8). In Expo Router, record the requested href when the guard redirects and replay it after sign-in.

Details that make it senior: replay at most once, expire the pending link after a few minutes, drop it if a different user signs in, validate it again after sign-in (the user may not own that order), and log the funnel so product can see how many deep-linked users sign in successfully.

### Q7. Why should auth flows be declarative rather than navigating on sign-in?

Because "signed in" is state, and the set of reachable screens is a function of that state. With conditional screens (dynamic API), `groups` with `if` (static API) or `Stack.Protected` (Expo Router), changing the session swaps the available screens: the sign-in screens are removed from history, the navigator shows the first signed-in screen, and back can never return to sign-in. Sign-out removes every private screen, including ones deep in tab stacks, in one step.

Imperative navigation (`navigate('Home')` after sign-in, `reset` on sign-out) has to know the whole tree, races with state updates, can leave private screens in history after sign-out, and errors when the target does not exist yet. A senior answer adds the surrounding work: on sign-out, clear the query cache and stores holding user data, cancel in-flight requests, and remove tokens from secure storage, so the next user on the device sees nothing of the previous one.

### Q8. How do you restore a session at startup without flashing the sign-in screen?

Keep the native splash screen up (`expo-splash-screen`'s `preventAutoHideAsync`, or the equivalent in a bare app) while you read the refresh token from secure storage and, if needed, refresh it. Render nothing, or the same visual as the splash, until you know the state, then render the navigator with the right screens and hide the splash.

If the refresh needs the network and the device is offline, decide deliberately: optimistically treat the user as signed in with cached data and refresh later (good for content apps), or require connectivity (good for banking). Put a timeout on restoration so a slow network cannot hold the splash forever, and never block the splash on non-essential work such as analytics or remote config.

### Q9. What security rules apply to deep links?

Treat every link as untrusted input from the internet. Validate every param (type, format, length) and handle unknown routes as not found. A link only navigates; any action with consequences (payment, deletion, accepting an invite, changing settings) needs an in-app confirmation by an authenticated user, and the server must authorise it. Prefer verified HTTPS links to custom schemes for anything public, because a scheme can be claimed by another app.

Never put long-lived secrets in URLs, because URLs are logged and shared. Magic sign-in links should carry short-lived, single-use codes. Avoid open redirects: a param like `?next=` must be restricted to your own in-app routes. Do not render link content into web views without sanitisation. Exclude sensitive web paths (account deletion pages) from the association files if they must not open in the app. Deep link validation is also covered in the security topic.

### Q10. How do you implement OAuth or social sign-in redirects?

Use the system authentication session: `ASWebAuthenticationSession` on iOS and Custom Tabs on Android, which Expo wraps as `WebBrowser.openAuthSessionAsync` and `expo-auth-session`. Use the authorisation code flow with PKCE: the app generates a code verifier, opens the provider's authorisation URL, the provider redirects to your redirect URI with a short-lived code, and the app exchanges the code (with the verifier) for tokens over HTTPS.

The redirect URI can be a custom scheme or, better, a verified HTTPS link. The authentication session captures the redirect itself, so filter that URL out of the navigation linking pipeline (`filter` in React Navigation) to avoid navigating to it. Never embed client secrets in the app; if the provider requires one, exchange the code on your backend. For native Apple and Google sign-in, the platform SDKs give an identity token that your backend verifies, which is a better experience than a browser round trip.

### Q11. How do you navigate when the user taps a push notification?

Treat a notification tap as a link: put a URL (or a route and params) in the notification's data, and route it through the same linking pipeline as other deep links. With React Navigation, extend `getInitialURL` to also check the notification that launched the app and `subscribe` to listen for notification responses while running. With Expo Router, a small hook in the root layout listens for notification responses and calls `router.push`, and on cold start reads the last response once.

Validate the URL from the payload (it should be one of your own routes), handle the signed-out case like any other deep link, and deduplicate: the same response can be observed by both the cold-start read and the listener. For analytics, tag navigations that came from notifications so you can measure open rates end to end. Push notification setup itself is covered in the brownfield and app lifecycle topic.

### Q12. How do you navigate from outside a React component?

Create a ref with `createNavigationContainerRef()`, pass it to the container, and export it. Code outside React (a session-expired interceptor, a notification handler, a store middleware) calls `navigationRef.navigate(...)` or `dispatch(...)`. Always check `navigationRef.isReady()`: before the navigators mount, calls are dropped. If not ready, queue the intent and flush it in the container's `onReady`.

Use it sparingly. Most "navigate from outside" needs are better expressed as state: a session-expired interceptor should clear the session, and the declarative auth flow moves the user to sign-in. A typed helper module (`routes.openOrder(id)`) on top of the ref keeps callers decoupled from the navigator tree. In Expo Router, the importable `router` object serves the same purpose with the same readiness caveat.

### Q13. Should you persist navigation state in production?

In development, yes: it makes Fast Refresh and restarts keep you on the screen you are building. In production, only for specific long flows where it clearly helps, because the risks are real: a new app version may have removed or renamed screens or changed param shapes, restored screens may reference data that no longer exists, restoring into sensitive screens may skip re-authentication, and users often expect a fresh start after the OS killed the app.

If I do it: save with `onStateChange` (debounced) to fast storage such as MMKV, stamp it with the app build and a schema version, validate on load and fall back on any mismatch, skip restoration when launched by a deep link or notification, exclude sensitive and transient screens (payment, modals), and set an expiry. Often the better product answer is to persist the domain state (the draft, the cart) and let navigation start fresh. React Navigation 8 adds a `persistor` prop that formalises the save and restore hooks.

> [!SENIOR]
> I frame persistence as a product decision with a test plan: which flows benefit, what happens across versions, and how we test restore after an upgrade. A navigation state saved by version N and restored by version N+1 is effectively an API between releases, and it needs the same compatibility thinking.

### Q14. How do you customise the Android back button?

First, let the navigators do their job: the native stack pops screens and tabs follow `backBehavior`. To confirm leaving a screen with unsaved changes, use `usePreventRemove`, which covers the back button, the back gesture and header back together. For UI that is not navigation (closing a custom sheet, collapsing a search bar), register `BackHandler.addEventListener('hardwareBackPress', handler)` only while that UI is open and only while the screen is focused (inside `useFocusEffect`), return `true` to consume it, and call `subscription.remove()` in cleanup; `removeEventListener` no longer exists.

Avoid swallowing back globally or deciding at the last moment: Android's predictive back gesture previews where back will go, so unpredictable handlers make the preview wrong. Also avoid exiting the app with `BackHandler.exitApp()` on the root screen unless the product requires a "press back again to exit" pattern; the system default of moving the task to the background is usually better.

### Q15. How do you implement screen view tracking correctly?

Hook into navigation state changes once, at the container: on `onReady`, record and log the initial route; on `onStateChange`, get the current route with `navigationRef.getCurrentRoute()`, compare with the previous one, and log only when it changed. That catches every navigation, including nested navigators, deep links and back, without adding code to each screen.

Log the route name (or a normalised pattern like `/orders/[orderId]`), not the raw path, so analytics does not explode in cardinality or collect personal data. Attach params that are safe and useful (a product category, not an email). Distinguish navigation sources (deep link, notification, in-app) by tagging them when you dispatch. In Expo Router, observe `usePathname()` and `useSegments()` in the root layout, which re-renders on each navigation; that is a place where global params are appropriate. Validate with a debug view of events during QA, because double counting on tab switches is common.

### Q16. How do you support deferred deep links now that Firebase Dynamic Links is gone?

A deferred deep link remembers the target across an install: a new user taps a link, installs from the store, opens the app and lands on the promoted screen. The OS cannot do that by itself because the store install breaks the link. Firebase Dynamic Links was the free option for years and was shut down in August 2025, so teams moved to attribution and linking providers (Branch, AppsFlyer, Adjust and similar), or built a simpler first-party version.

A first-party approach: the link goes to your own domain (a verified universal link or App Link, so installed users open directly); for others, the web page records a short-lived token server-side and sends the user to the store; on first launch the app asks the server for a pending link using signals the user consents to, or the Play Install Referrer on Android, which passes a referrer string through the install. It is less precise than commercial fingerprinting, but often good enough and simpler for privacy. Either way, the URL that comes out goes through the same validated linking pipeline.

### Q17. What is wrong with this code?

```tsx
function useDeepLinks(onUrl: (url: string) => void) {
  useEffect(() => {
    Linking.getInitialURL().then((url) => url && onUrl(url));
    Linking.addEventListener('url', (event) => onUrl(event.url));
  }, []);
}
```

The listener is never removed: each mount (Strict Mode mounts twice in development, and the hook may mount in several screens) adds another listener, so a link is handled two or more times, and unmounted components keep being called. `addEventListener` returns a subscription; call `subscription.remove()` in the effect's cleanup. The effect also captures the first `onUrl` forever because of the empty dependency array; store the latest callback in a ref or use `useEffectEvent` (React 19.2).

The bigger problem is that this duplicates what the navigation library's linking already does. Two independent handlers for the same URL race each other, and the initial URL can be processed by both. Put custom sources into the linking configuration's `getInitialURL` and `subscribe`, so there is exactly one pipeline.

### Q18. You own deep linking for an app with iOS, Android, web, email and marketing campaigns. How do you design it?

Start with a **URL contract**: one canonical HTTPS URL per piece of content (`https://app.example.com/listings/123`), documented and owned like an API, with path patterns that are stable across releases. The web serves the same paths, so a link works everywhere: app installed opens the app, otherwise the website, and the website can offer install with deferred linking.

Then the plumbing: association files deployed with the web stack and monitored (a synthetic check that fetches both files and alerts on change), the Play App Signing fingerprint in `assetlinks.json`, Associated Domains in the build configuration, a single linking pipeline in the app with validation per route, a pending-link mechanism for auth, and normalisation of legacy formats in one place (`getStateFromPath` wrapper or `+native-intent.tsx`).

Then quality: an end-to-end suite that opens every route pattern on both platforms in cold and warm states (`xcrun simctl openurl`, `adb shell am start -a android.intent.action.VIEW -d`, or Maestro and Detox link commands), signed in and signed out; analytics on link opens and their funnels; and a policy that removing a route requires a redirect, because old links live in emails and screenshots for years.

> [!SENIOR]
> The team impact matters as much as the code: marketing and lifecycle teams create links without asking engineers, so the contract, a link builder tool or documented patterns, and a staging domain for testing campaigns prevent "the campaign link opens the home screen" incidents.

## Problem solving

### Problem 1: Queue navigation until the container is ready

Write a helper that features and native callbacks can call at any time (even during a cold start) to navigate, which executes immediately when navigation is ready and otherwise queues the latest request.

#### Solution

```tsx
import { CommonActions, createNavigationContainerRef, type NavigationContainerRefWithCurrent } from '@react-navigation/native';
import type { RootStackParamList } from './types';

export const navigationRef: NavigationContainerRefWithCurrent<RootStackParamList> =
  createNavigationContainerRef<RootStackParamList>();

type PendingNavigation = () => void;
let pending: PendingNavigation | null = null;

// Keep only the latest intent: two quick notification taps should open the last one.
export function navigateWhenReady<Name extends keyof RootStackParamList>(
  ...args: undefined extends RootStackParamList[Name]
    ? [screen: Name, params?: RootStackParamList[Name]]
    : [screen: Name, params: RootStackParamList[Name]]
) {
  // The signature above checks callers; inside a generic function TypeScript cannot, hence the cast.
  const [screen, params] = args as [screen: string, params?: object];
  const run = () => navigationRef.dispatch(CommonActions.navigate(screen, params));
  if (navigationRef.isReady()) {
    run();
  } else {
    pending = run;
  }
}

// Pass to <NavigationContainer onReady={flushPendingNavigation}>.
export function flushPendingNavigation() {
  const run = pending;
  pending = null;
  run?.();
}
```

The conditional rest parameter makes params optional only for screens whose params type allows `undefined`, mirroring React Navigation's own `navigate` typing. Keeping only the latest intent is a deliberate choice; for flows where every intent matters (rare), use an array.

### Problem 2: Validate deep link params in the linking config

`/orders/:orderId` must accept only order ids of the form `ord_` followed by 12 to 24 letters and digits. Invalid ids must show the not-found screen, not crash the order screen.

#### Solution

```tsx
import { getStateFromPath, type LinkingOptions } from '@react-navigation/native';
import { z } from 'zod';

const orderId = z.string().regex(/^ord_[A-Za-z0-9]{12,24}$/);

const config: LinkingOptions<RootStackParamList>['config'] = {
  screens: {
    OrderDetails: 'orders/:orderId',
    NotFound: '*',
  },
};

export const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['marketapp://', 'https://app.example.com'],
  config,
  getStateFromPath(path, options) {
    const state = getStateFromPath(path, options);
    const route = state?.routes[state.routes.length - 1];

    if (route?.name === 'OrderDetails') {
      const parsed = orderId.safeParse((route.params as { orderId?: unknown } | undefined)?.orderId);
      if (!parsed.success) {
        // Same pipeline, different result: an unknown link is "not found".
        return getStateFromPath('not-found', options);
      }
    }
    return state;
  },
};
```

Validation lives in one place for every entry point (links, notifications, replayed pending links). The screen still handles "order not found or not yours" from the server, because a well-formed id is not an authorised one. With nested navigators, walk down `route.state` to the focused leaf instead of reading only the top level.

### Problem 3: Diagnose a double screen view and a lost link

After a release, analytics shows every screen view counted twice, and links opened from a cold start sometimes land on the home screen. The root component looks like this:

```tsx
export default function App() {
  const ref = useNavigationContainerRef();
  const [initialState, setInitialState] = useState<InitialState>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    storage.getString('NAV_STATE').then((saved) => {
      if (saved) setInitialState(JSON.parse(saved));
      setReady(true);
    });
  }, []);

  if (!ready) return null;
  return (
    <NavigationContainer
      ref={ref}
      initialState={initialState}
      linking={linking}
      onStateChange={(state) => {
        storage.set('NAV_STATE', JSON.stringify(state));
        analytics.screen(ref.getCurrentRoute()?.name);
      }}
      onReady={() => analytics.screen(ref.getCurrentRoute()?.name)}
    >
      <RootNavigator />
    </NavigationContainer>
  );
}
```

#### Solution

**Double counting**: `onStateChange` fires for every state change, not only focus changes: param updates (`setParams`), a nested navigator changing its own state and a preloaded screen all trigger it. (Option changes do not: options are not part of the state.) Logging unconditionally counts the same screen several times. Track the previous route name in a ref and log only when it changes, as in the screen tracking example.

**Lost links**: state persistence and linking compete on cold start. When a saved state exists, `initialState` wins and the initial URL is ignored, so a link opened from an email lands on whatever screen was saved, often home. Fix: read the initial URL first; if the app was opened by a link (or a notification), skip restoring persisted state.

```tsx
useEffect(() => {
  (async () => {
    try {
      // With a custom linking.getInitialURL that also reads notifications, apply the same check to those.
      const initialUrl = await Linking.getInitialURL();
      if (initialUrl == null) {
        // Only restore when not opened by a link, and only a compatible version.
        const saved = storage.getString('NAV_STATE');
        const parsed = saved ? (JSON.parse(saved) as { build: string; state: InitialState }) : null;
        if (parsed && parsed.build === APP_BUILD) setInitialState(parsed.state);
      }
    } catch {
      storage.remove('NAV_STATE');           // corrupted entry: start fresh
    } finally {
      setReady(true);
    }
  })();
}, []);
```

Also: in the original, `JSON.parse` of a corrupted entry rejects the promise, `setReady(true)` never runs and the app stays blank, hence the `catch` and `finally`; saving on every state change should be debounced; `onStateChange` must save `{ build, state }`, so a renamed screen in a new version does not break restoration; and if `storage` is MMKV, `getString` is synchronous and returns a string, not a promise, so the original `.then` would throw.

## Recap

- Custom schemes are unverified; universal links and App Links are HTTPS URLs verified through `apple-app-site-association` and `assetlinks.json`, opening the website when the app is absent.
- Association files: HTTPS, no redirects, correct ids; Android needs the Play App Signing fingerprint; iOS fetches through Apple's CDN at install.
- Cold starts read `Linking.getInitialURL()`, warm starts listen for `url` events; feed notifications and other sources through `getInitialURL` and `subscribe` so there is one pipeline.
- React Navigation's `linking` maps paths to a state tree (`getStateFromPath`), with `initialRouteName` for sensible back stacks; Expo Router generates it from files and rewrites with `+native-intent.tsx`.
- Auth is declarative: conditional screens, `groups` with `if`, or `Stack.Protected`. Never navigate manually on sign-in; restore the session behind the native splash.
- Preserve links opened while signed out with a pending-link store or the last-unhandled behaviour, replay once, revalidate.
- Links only navigate: validate every param, confirm actions in-app, no secrets in URLs, PKCE for OAuth.
- Persist navigation state carefully (versioned, skipped for deep links); navigate from outside React with a ready-checked container ref; track screens by comparing route names on state change.
