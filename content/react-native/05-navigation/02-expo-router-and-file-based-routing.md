---
title: Expo Router & File-Based Routing
summary: How Expo Router turns files into a route tree and navigators, layouts, groups, dynamic segments, typed routes, modals, native tabs and toolbars stable in SDK 58, protected routes, data loaders, and how it relates to and has forked from React Navigation.
level: advanced
tags: [react-native, expo, expo-router, navigation, file-based-routing, typescript]
checked: 2026-12-23
---

## Overview

**Expo Router** derives navigation from the file system. Every file in the `app` directory (in new projects, `src/app`) is a route; every `_layout.tsx` defines the navigator that wraps the routes beside it. URLs are first-class: every screen has a path, so deep links, web URLs and typed links come from the same source of truth.

The state of play in December 2026:

- Expo Router versions now track the Expo SDK number (Expo Router for SDK 58, and so on). **SDK 58** (October 2026, React Native 0.88) made data loaders, server rendering and middleware stable, and made **native tabs** (`expo-router/native-tabs`) and **toolbars** (`Stack.Toolbar`) stable. **SDK 59** is in beta on React Native 0.89.
- Expo Router was built on React Navigation. **Since SDK 56 it ships its own fork** of the React Navigation internals it depends on, so code imports navigation primitives from `expo-router/react-navigation` instead of `@react-navigation/*` (a codemod performs the rewrite). In SDK 58 the navigation core moved to a single global state and reducer, which enables React transitions, `Activity`-based screen freezing and screen error boundaries.
- Protected routes (`Stack.Protected`, introduced in Expo Router v5 with SDK 53) are the declarative way to gate screens; `redirectTo` on them arrived in SDK 58.

Interviewers ask about Expo Router to check that you understand what the files compile into (navigators and a URL map), how layouts, groups and anchors shape the back stack, why a redirect in the root layout crashes, how typed routes work, and when you would choose it over React Navigation. The navigation concepts underneath (stacks, focus, params, nesting) are covered in the React Navigation fundamentals topic; deep links and auth in the deep links topic.

## How it works under the hood

### From files to a route tree

At build time Metro collects the route files with `require.context` over the app directory. Expo Router turns that file list into a **route tree**: each directory is a level, `_layout.tsx` files are the navigators at each level, and the remaining files are screens. Each node gets a URL pattern derived from its path. At runtime the router turns the tree into navigators and a linking configuration automatically, so you never write a `linking` config by hand.

```mermaid
flowchart LR
  A["Files in src/app"] --> B["Metro require.context"]
  B --> C["Route tree with URL patterns"]
  C --> D["Layouts become navigators"]
  C --> E["Files become screens"]
  C --> F["Automatic linking config"]
  C --> G["Generated route types"]
```

Because routes are discovered from files, adding a screen is adding a file; removing one is deleting it. On the web, each route can load as a separate bundle (async routes, enabled by default on web since SDK 58), and the router can render routes on the server.

### File conventions

| File | Meaning | URL |
| --- | --- | --- |
| `index.tsx` | The default route of its directory | `/` or `/settings` |
| `about.tsx` | A static route | `/about` |
| `[id].tsx` | A dynamic segment; `id` becomes a param | `/user/42` |
| `[...rest].tsx` | A catch-all; `rest` is an array of segments | `/docs/a/b/c` |
| `(tabs)/` | A **group**: organises files and shares a layout without adding a URL segment | not in the URL |
| `(feed,search)/` | Array syntax: the same routes exist in several groups (shared routes across tabs) | not in the URL |
| `_layout.tsx` | The navigator for its directory: `Stack`, `NativeTabs`, `Drawer`, a JS tab layout, or `Slot` | not a route |
| `+not-found.tsx` | Rendered for unmatched URLs | any unmatched |
| `+html.tsx` | Web only: the root HTML document for static rendering | not a route |
| `+native-intent.tsx` | Rewrites incoming native deep links before routing (`redirectSystemPath`) | not a route |
| `name+api.ts` | API routes, run on the server | `/name` |

### Layouts are navigators

A `_layout.tsx` exports a component that renders a navigator. Its children are the routes in the same directory, discovered automatically; you only list them in JSX to give them options or an order:

- `<Stack />`: a native stack (the same `react-native-screens` stack as React Navigation's native stack).
- `<NativeTabs />` from `expo-router/native-tabs`: system tab bars (`UITabBarController`, Material bottom navigation).
- A JavaScript tab layout for fully custom tab bars, and `Drawer`.
- `<Slot />`: no navigator; just renders the matched child, useful for a root layout that only adds providers, or a custom layout.

Nesting directories nests navigators, so `app/(tabs)/feed/_layout.tsx` is a stack inside a tab inside the root stack. The navigation tree is visible in the folder tree, which is the main readability win of file-based routing.

### Groups, anchors and the back stack

A **group** (a folder named in parentheses) does not add a URL segment. Groups let you:

- Share a layout without affecting URLs: `(auth)/sign-in.tsx` is `/sign-in`.
- Organise routes by feature.
- Put the **same route under several tabs**: `(feed,search)/users/[username].tsx` defines `/users/[username]` in both the Feed and Search stacks. When a deep link matches more than one, Expo Router picks the first group alphabetically.

A deep link straight into `/feed/123` would open the detail screen with nothing under it, so back would leave the app. The **anchor** fixes that: `export const unstable_settings = { anchor: 'index' }` in a stack layout says which route always sits at the bottom of that stack. On a `Link`, `withAnchor` makes a navigation honour it. The anchor is also where protected routes fall back to.

### Navigation APIs

| API | Use |
| --- | --- |
| `<Link href="/user/42">` | Declarative navigation; `asChild` to wrap a custom pressable; `prefetch` to load the route early |
| `router.push(href)` | Add a route on top of the stack |
| `router.navigate(href)` | Go to a route; like React Navigation 7, it does not unwind to an earlier matching route. A different dynamic segment (`/trips/1` to `/trips/2`) adds a new entry; only a search param change updates the current one |
| `router.replace(href)` | Swap the current route |
| `router.back()`, `router.dismiss()`, `router.dismissTo(href)`, `router.dismissAll()` | Go back, close the top screen of the nearest stack, unwind to a route, unwind to the first screen of the nearest stack |
| `router.setParams(params)` | Update the current route's params |
| `<Redirect href="/sign-in" />` | Redirect while rendering |
| `useLocalSearchParams()` | Params of **this** screen; does not change when another screen is focused |
| `useGlobalSearchParams()` | Params of the **focused** URL; re-renders every mounted screen that uses it on every navigation |
| `usePathname()`, `useSegments()` | The current path and its segments |
| `useFocusEffect`, `useNavigation` | Re-exported focus and navigation helpers |

Hrefs can be strings or objects: `{ pathname: '/user/[id]', params: { id: '42' } }`. Search params (`?tab=reviews`) appear in the same params object.

### Typed routes

With `experiments.typedRoutes` enabled in the app config (the quick-start template enables it; the docs still describe the feature as beta), Expo CLI generates types for every route in `.expo/types`, plus an `expo-env.d.ts` file that loads Expo's types; both are git-ignored. `Href` then rejects unknown paths and wrong params at compile time: `<Link href="/user/[id]" />` without params fails, `{ pathname: '/user/[id]', params: { _id: 1 } }` fails, and a deleted route breaks every link to it. This is the file-based equivalent of React Navigation's static API type inference.

### Native tabs and toolbars (stable in SDK 58)

`NativeTabs` renders platform tab bars: on iOS the current system tab bar look (including the search tab role), on Android Material bottom navigation. Each tab is a `NativeTabs.Trigger` with `Label`, `Icon` (`sf` for SF Symbols, `md` for Material symbols, `src` for an image or a `VectorIcon`) and `Badge` children, and `NativeTabs.BottomAccessory` renders content above the bar. Limitations to know: hiding a trigger makes the tab unreachable; hiding tabs dynamically remounts the navigator and resets its state, and changing a trigger's `role` to or from `search` remounts that tab; Android allows at most five tabs; and on Android only the bottom safe-area inset is applied for you. Native tabs load every tab on mount, so a stack inside a tab shows its first screen immediately.

`Stack.Toolbar` (with `Stack.Toolbar.Button`) adds native header buttons and bottom toolbars on iOS and Android, and on iOS 26 and later the stack header uses the new native appearance by default.

### Protected routes

`Stack.Protected` (also on tabs and drawers) wraps screens with a `guard` boolean. When the guard is false, the screens are removed from the navigator: navigating to them does nothing (or goes to `redirectTo`, a route name in the same navigator, since SDK 58), history entries for them are removed when the guard flips to false, and a deep link into them lands on the anchor or first available screen. Guards are client-side only: on web static exports, protected content can still be in the generated files, so real access control belongs on the server. Auth flows are covered in the deep links topic.

### Data loaders (stable in SDK 58)

A route file can export a `loader` function. It **always runs on the server**: at build time for `web.output: 'static'`, on each request for `'server'`. The component reads its result with `useLoaderData<typeof loader>()`, which suspends until the data is available. On native, the app fetches loader data from the deployed server the way it calls an API route; native apps do not server-render, so the first `useLoaderData` call suspends and needs a `Suspense` boundary or a layout-level `SuspenseFallback`. Loader responses use the HTTP cache, so you control caching with `Cache-Control` headers, and pending loader requests are cancelled when you leave a route.

Loaders are most valuable for universal apps that also ship a website (SEO, fast first paint) and for keeping secrets server-side. For a native-only app, a client data layer such as TanStack Query usually remains the main tool.

> [!NOTE]
> **Coming from Flutter or iOS:** Expo Router is closest to go_router: URL patterns, `ShellRoute` and `StatefulShellRoute` (layouts and tabs with a stack per branch), `redirect` (protected routes and `Redirect`), and typed routes (go_router_builder). The difference is that the route table is inferred from folders instead of written as a list. SwiftUI has no file-based routing; the closest mental model is a `NavigationStack` per tab with `navigationDestination(for:)` registered by URL path.

## Code examples

### A project layout

```text
src/app/
  _layout.tsx                 root Stack: providers, auth guard, modals
  +not-found.tsx
  +native-intent.tsx          rewrite legacy deep links
  (auth)/
    _layout.tsx               Stack with anchor: 'sign-in'
    sign-in.tsx               /sign-in
    verify.tsx                /verify
  (tabs)/
    _layout.tsx               NativeTabs with triggers (feed) and (search)
    (feed,search)/            shared routes, expanded into both groups
      _layout.tsx             Stack; the segment prop says which copy it is
      users/[username].tsx    /users/[username] in both stacks
    (feed)/index.tsx          /        Feed tab root
    (search)/search.tsx       /search  Search tab root
    account.tsx               /account
  trips/[tripId].tsx          /trips/[tripId], pushed over the tabs
  payment-methods.tsx         modal
```

Route files stay thin: they import screens from feature packages (`features/trips/TripDetailsScreen`), so the app directory is a routing table, not where business logic lives.

### The root layout with a guard, tabs and a modal

```tsx
// src/app/_layout.tsx
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { AuthProvider, useAuth } from '@/features/auth';

SplashScreen.preventAutoHideAsync();          // keep the splash until auth is restored

function RootStack() {
  const { status } = useAuth();               // 'restoring' | 'signedIn' | 'signedOut'

  useEffect(() => {
    if (status !== 'restoring') SplashScreen.hideAsync();
  }, [status]);

  if (status === 'restoring') return null;    // splash is still visible

  const signedIn = status === 'signedIn';
  return (
    <Stack screenOptions={{ headerBackButtonDisplayMode: 'minimal' }}>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      </Stack.Protected>

      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="trips/[tripId]" options={{ title: 'Trip' }} />
        <Stack.Screen name="payment-methods" options={{ presentation: 'modal', title: 'Payment methods' }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <KeyboardProvider>
        <RootStack />
      </KeyboardProvider>
    </AuthProvider>
  );
}
```

When sign-in flips `status`, the guards swap which screens exist and the router moves to the first available one. No `router.replace('/')` after sign-in.

### Native tabs

```tsx
// src/app/(tabs)/_layout.tsx
import { NativeTabs } from 'expo-router/native-tabs';
import { useUnreadCount } from '@/features/inbox';

export default function TabsLayout() {
  const unread = useUnreadCount();

  return (
    <NativeTabs>
      <NativeTabs.Trigger name="(feed)">
        <NativeTabs.Trigger.Label>Feed</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="house.fill" md="home" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="(search)" role="search">
        <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="account">
        <NativeTabs.Trigger.Label>Account</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="person.crop.circle" md="person" />
        {/* No children means no badge. */}
        <NativeTabs.Trigger.Badge hidden={unread === 0}>{String(unread)}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
```

### A dynamic route with typed params and screen options

```tsx
// src/app/trips/[tripId].tsx
import { Stack, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { useTrip } from '@/features/trips';

export default function TripDetails() {
  // Local params: this screen's own segment, stable while other screens are focused.
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const { data: trip, isPending } = useTrip(tripId);

  return (
    <View style={{ flex: 1, padding: 16 }}>
      {/* Options can be set from inside the screen by rendering Stack.Screen. */}
      <Stack.Screen options={{ title: trip ? trip.destination : 'Trip' }} />
      {isPending ? <Text>Loading</Text> : <Text>{trip?.summary}</Text>}
    </View>
  );
}
```

### Typed links and imperative navigation

```tsx
import { Link, router } from 'expo-router';
import { Pressable, Text } from 'react-native';

export function TripRow({ tripId, destination }: { tripId: string; destination: string }) {
  return (
    // With typed routes, a wrong pathname or a missing tripId fails to compile.
    <Link href={{ pathname: '/trips/[tripId]', params: { tripId } }} asChild>
      <Pressable accessibilityRole="link">
        <Text>{destination}</Text>
      </Pressable>
    </Link>
  );
}

export async function finishCheckout(orderId: string) {
  // Replace so back does not return to the payment form.
  router.replace({ pathname: '/orders/[orderId]', params: { orderId } });
}

export function closeFlow() {
  // Unwind a modal flow back to a specific route instead of popping one by one.
  router.dismissTo('/account');
}
```

### Shared routes across tabs with an anchor

```tsx
// src/app/(tabs)/(feed,search)/_layout.tsx
import { Stack } from 'expo-router';

// One anchor per expanded group: Feed's stack always starts at index,
// Search's at search, even when a deep link opens /users/someone directly.
export const unstable_settings = {
  anchor: 'index',
  search: {
    anchor: 'search',
  },
};

// The array group renders this layout once per group; segment says which.
export default function SharedStackLayout({ segment }: { segment: string }) {
  const title = segment === '(search)' ? 'Search' : 'Feed';
  return <Stack screenOptions={{ headerTitle: title }} />;
}
```

```tsx
// In a feed row: honour the anchor so back goes to the feed, not out of the tab.
import { Link } from 'expo-router';

export function AuthorLink({ username }: { username: string }) {
  return <Link href={`/users/${username}`} withAnchor>@{username}</Link>;
}
```

### A data loader for a universal route

```tsx
// src/app/articles/[slug].tsx
import { Suspense } from 'react';
import { Text, View } from 'react-native';
import { useLoaderData } from 'expo-router';
import { createStaticLoader } from 'expo-router/server';

type Article = { title: string; body: string };

// Runs on the server only: at export time for static output, per request for
// server output. Native apps fetch the result from the deployed server.
export const loader = createStaticLoader(async (params): Promise<Article> => {
  const response = await fetch(`https://cms.example.com/articles/${params.slug}`);
  if (!response.ok) throw new Error(`CMS responded ${response.status}`);
  return response.json();
});

function ArticleBody() {
  const article = useLoaderData<typeof loader>();   // suspends until data arrives
  return (
    <View>
      <Text style={{ fontSize: 24, fontWeight: '700' }}>{article.title}</Text>
      <Text>{article.body}</Text>
    </View>
  );
}

export default function ArticleRoute() {
  return (
    // Native does not server-render, so the first read suspends: give it a fallback.
    <Suspense fallback={<Text>Loading article</Text>}>
      <ArticleBody />
    </Suspense>
  );
}
```

Data loaders require `web.output` to be `'static'` or `'server'` in the app config.

## Pitfalls and interview traps

> [!TRAP]
> Redirecting from an effect of the root layout on its first render: `useEffect(() => { if (!user) router.replace('/sign-in'); }, [])`. The router is not ready yet, so Expo Router throws ("Attempted to navigate before mounting the Root Layout component"; since SDK 58 also "The imperative router is unavailable before the first render has finished"). Use `Stack.Protected`, or a `<Redirect />` inside a mounted layout, instead.

> [!TRAP]
> Using `useGlobalSearchParams` in every screen "to be safe". It re-renders every mounted screen that calls it on every navigation, including screens deep in the stack, and returns the focused route's params, which may not be this screen's. Use `useLocalSearchParams` by default.

> [!TRAP]
> "Expo Router is just a wrapper around React Navigation, so `@react-navigation/native` imports work." Since SDK 56 Expo Router uses its own fork; importing from `@react-navigation/*` directly no longer works with it. Import from `expo-router` or `expo-router/react-navigation`.

> [!WARNING]
> Putting business logic, data fetching and large components directly in route files. The app directory becomes a tangle that is hard to test and refactor. Keep route files as thin adapters: read params, call a feature screen component.

> [!TRAP]
> Deep links into a nested stack with no anchor: the user opens `/users/sam` from a notification, presses back, and leaves the app. Set `unstable_settings.anchor` on the stack layout so the index route sits underneath.

> [!WARNING]
> Treating protected routes as security. Guards only change what the client navigator shows. On web static exports, protected content can be in the generated HTML, and an API is reachable whatever the UI shows. Enforce authorisation on the server.

> [!TRAP]
> Changing `NativeTabs.Trigger` visibility or `role` at runtime and wondering why tab history resets. Hiding a tab remounts the whole navigator, a `role` change to or from `search` remounts that tab. Decide the tab set before rendering, or use the `disabled` property to show a tab that cannot be selected.

## Interview questions

### Q1. What is Expo Router, and how does it relate to React Navigation?

Expo Router is a file-based router for Expo apps: files in the app directory become routes, `_layout.tsx` files define navigators, and every screen gets a URL. It provides deep linking, typed routes, web support with static and server rendering, data loaders and API routes from the same route tree.

It was built on React Navigation's core: the same state model, the same native stack from `react-native-screens`, the same option names. Since SDK 56 it ships its own fork of the parts it depends on, imported through `expo-router/react-navigation`, because file-based routing, web and server rendering needed changes that did not suit React Navigation users, and because mismatched React Navigation versions in one project caused upgrade pain. In SDK 58 its navigation core moved to one global state and reducer. So the concepts transfer one-to-one, but the packages are no longer the same.

### Q2. How does Expo Router discover routes?

At build time, Metro's `require.context` collects every file under the app directory into a module map. Expo Router turns the file paths into a route tree: directories are levels, `_layout` files are the navigators at each level, bracketed names are dynamic segments, parenthesised folders are groups, and special `+` files have reserved meanings. Each node gets a URL pattern, and the router generates the linking configuration and, with typed routes, a TypeScript declaration of every valid href.

Because discovery is static, routes must be real files with predictable names; you cannot generate routes at runtime. Runtime-variable navigation (server-driven tabs, for example) is done by rendering conditionally inside a layout or with dynamic segments, not by adding routes.

### Q3. What is a `_layout` file and how do nested layouts behave?

A `_layout.tsx` is the component that wraps every route in its directory. It usually renders a navigator (`Stack`, `NativeTabs`, a drawer, a JS tab layout) whose children are the sibling routes, discovered automatically; listing `Stack.Screen` children is only needed to set options or order. A layout can also render `Slot` to show the matched child with no navigator, which is common for a root layout that only adds providers.

Nesting directories nests navigators: `(tabs)/feed/_layout.tsx` is a stack inside a tab inside the root stack. Layouts are also where cross-cutting concerns live: providers at the root, guards (`Stack.Protected`), shared headers and `unstable_settings` for anchors. They stay mounted while any of their child routes are active, which makes them a good place for state that a group of screens shares, and a bad place for heavy work that re-renders on every navigation.

### Q4. What are groups for?

A group is a directory named in parentheses, such as `(tabs)` or `(auth)`. It adds a level to the route tree, and therefore can have its own layout, without adding a segment to the URL: `(auth)/sign-in.tsx` is `/sign-in`.

Uses: wrapping a set of screens in a navigator (the tab group), sharing a layout or a guard (the auth group), organising routes by feature without changing URLs, and sharing routes across tabs with the array syntax `(feed,search)`, which defines the same screens inside two tab stacks. With shared routes, a deep link that matches both picks the first group alphabetically, which you should know when deciding which tab a notification opens.

### Q5. What is the difference between `useLocalSearchParams` and `useGlobalSearchParams`?

`useLocalSearchParams` returns the params of the route the component belongs to. If you push another `/user/[id]` on top, the screen underneath still sees its own id and does not re-render. `useGlobalSearchParams` returns the params of the currently focused URL and updates on every navigation, so every mounted screen that uses it re-renders whenever the user navigates anywhere.

Use local params by default. Global params are for components that genuinely track the focused URL, such as analytics that log every navigation or a persistent header outside the stack. Using global params in stacked screens causes both wasted renders and bugs where a background screen briefly shows the foreground screen's id. Values are strings (or string arrays for catch-alls), so parse and validate numbers and enums.

### Q6. What is wrong with this root layout?

```tsx
export default function RootLayout() {
  const { user, loading } = useAuth();
  useEffect(() => {
    if (!loading && !user) router.replace('/sign-in');
  }, [loading, user]);
  if (loading) return <SplashView />;
  return <Stack />;
}
```

It navigates from an effect in the root layout. If `loading` is already false on the first render (the session was cached), the effect runs before Expo Router has finished mounting, and `router.replace` throws: "Attempted to navigate before mounting the Root Layout component", or since SDK 58 "The imperative router is unavailable before the first render has finished". If `loading` starts true, the call works, but only after `<Stack />` has mounted the home screen: a signed-out user sees it for a moment, and its effects and requests run.

Fixes: keep the native splash screen up with `expo-splash-screen` while restoring auth instead of rendering a JS splash, and let `Stack.Protected` guards decide which screens exist. If you need an imperative redirect, render `<Redirect href="/sign-in" />` from a layout that is already mounted. The principle is declarative routing by state, not imperative navigation in effects.

### Q7. How do typed routes work and what do they catch?

With `experiments.typedRoutes` enabled, Expo CLI generates git-ignored types (in `.expo/types`) that declare every route in the project. The `Href` type accepted by `Link`, `router.push` and `Redirect` is then a union of valid paths, and dynamic routes require their params: `{ pathname: '/trips/[tripId]', params: { tripId } }` or a template string `/trips/${tripId}`.

It catches links to deleted or renamed routes and missing or misspelled segment params, at compile time across the whole app. Extra keys are allowed, because they become search params. It does not validate param values (an id is still just a string) or what search params mean, so screens should still parse and validate input, especially for deep links, which come from outside the type system. Typed routes are described as beta in the docs and are enabled by the quick-start template; for a large team I treat them as mandatory and run type checks in CI.

### Q8. Explain the anchor and why deep links need it.

Without an anchor, a deep link to a nested screen such as `/feed/123` builds a stack containing only that screen. Back has nothing to pop, so it leaves the app or the tab, which feels broken. `export const unstable_settings = { anchor: 'index' }` in a stack layout tells the router that the `index` route must always be at the bottom of that stack, so the deep link produces `[index, 123]` and back returns to the feed.

The anchor is also the fallback for protected routes: when a guard blocks a screen, the router goes to the anchor or the first available screen. For `Link`, `withAnchor` makes a navigation from elsewhere honour the target stack's anchor. In React Navigation the same idea is `initialRouteName` combined with the linking config.

### Q9. How do modals work in Expo Router?

A modal is a route in a stack whose screen has a modal presentation: in the root layout, `<Stack.Screen name="payment-methods" options={{ presentation: 'modal' }} />`. It uses the native stack's presentations, so `modal`, `formSheet` (with detents), `fullScreenModal` and `transparentModal` are available, and the modal has a URL like any route. Navigate to it with `router.push('/payment-methods')`, close it with `router.back()` or `router.dismiss()`, or close a multi-step modal flow with `router.dismissTo(href)`, naming the screen underneath. `dismissAll()` only returns to the first screen of the nearest stack, so inside a nested modal stack it goes back to step one and leaves the modal open.

Placing modals in the root stack means they cover tabs and can be opened from anywhere, including deep links. A modal flow with several steps is a nested stack: a `(checkout)` group with its own `_layout.tsx` stack, presented modally from the root. SDK 58 removed the experimental web modal API, so on web you build custom modals with `transparentModal`.

### Q10. NativeTabs or a JavaScript tab layout?

`NativeTabs` (stable since SDK 58, imported from `expo-router/native-tabs`) renders the platform's tab bar: the system look on new iOS versions including the search tab role, Material bottom navigation on Android, native accessibility and behaviour, minimal JS work. It is customisable only within what the platform allows: icons, labels, badges, colours, a bottom accessory. Changing the tab set at runtime remounts the navigator.

A JS tab layout draws the bar in React, so any design is possible: animated indicators, a floating action button in the middle, custom shapes. It costs native feel and takes more effort to keep accessible. My default for consumer apps is native tabs, because users notice when tabs do not behave like the system, and design teams can usually work within the system bar. I would choose JS tabs for a strong brand requirement that the system bar cannot express.

### Q11. How do you protect routes, and how does that compare with `Redirect`?

`Stack.Protected guard={signedIn}` (also on tabs and drawers) declares which screens exist for the current state. When the guard is false, navigation to those screens does nothing or goes to `redirectTo` (SDK 58), their history entries are removed when the guard flips, and deep links into them fall back to the anchor or the first available screen. Nested guards compose: the outermost failing guard decides.

`<Redirect href>` is imperative-in-render: a screen or layout that renders it navigates away. It is fine for a single gated screen, but it lets the protected screen mount first, and spreading redirects across screens makes the auth rules hard to see. Protected routes keep the rules in one layout and make the navigator's shape follow state, the same model as React Navigation's conditional screens. Neither is security: the server must authorise every request.

### Q12. What are data loaders, and would you use them in a native-only app?

A data loader is a `loader` function exported from a route file that runs on the server: at export time for static output, per request for server output. The route reads it with `useLoaderData<typeof loader>()`, which suspends while loading. Typed helpers `createStaticLoader` and `createServerLoader` (from `expo-router/server`) separate params-only loaders from ones that need the request. On native, the app fetches loader results from the deployed server, and because native apps do not server-render, the first read always suspends. Loader responses use HTTP caching, and pending requests are cancelled on navigation.

For a universal app with a website, loaders are excellent: SEO, a fast first paint and secrets kept server-side. For a native-only app, they add a server you must deploy and version with the app, and they do not replace a client cache with offline support, background refetch and mutations. I would keep TanStack Query as the data layer there and use loaders only for routes that are genuinely shared with the web.

> [!SENIOR]
> Loaders couple app releases to server deployments: an over-the-air update that changes a loader's return shape must be compatible with the server version that serves it, and old app binaries in the wild keep calling it. Treat loader outputs as a versioned API, not as private implementation detail.

### Q13. How would you migrate an existing React Navigation app to Expo Router?

First, check the prerequisites: the app must use Expo modules and Metro with Expo's configuration (an Expo app with development builds or Continuous Native Generation). Then map the existing navigator tree to folders: each navigator becomes a directory with a `_layout.tsx`, each screen a file, each linking path a filename. Screen components can stay as they are; route files become thin wrappers that read params and render them.

Then migrate the calls: replace `navigation.navigate('Profile', { userId })` with typed hrefs, replace React Navigation imports with `expo-router` or `expo-router/react-navigation`, move auth logic to `Stack.Protected`, and replace the hand-written linking config with filenames plus `+native-intent.tsx` for legacy URL formats. Keep the old URL scheme working: existing users have links in emails and notifications.

I would do it in one release for navigation code but with weeks of preparation: an inventory of routes and deep links, an end-to-end suite that opens every deep link and walks every flow, and a typed navigation helper layer introduced first so most feature code does not change during the switch.

### Q14. What did the SDK 56 fork change for teams and libraries?

Expo Router stopped depending on `@react-navigation/*` at runtime and forked the internals it relies on. For app code, imports from `@react-navigation/*` must change to `expo-router/react-navigation`; Expo provides a codemod (`npx expo-codemod sdk-56-expo-router-react-navigation-replace src`) and, for at least one release cycle, automatically redirects third-party imports of `@react-navigation/core`. Behaviour and option names stayed largely the same.

For library authors, a library that imports React Navigation hooks now has to work with both packages; the projects are working on a shared API. For teams, the practical lessons are to audit third-party navigation-related libraries during the upgrade, avoid deep imports from navigation internals, and wrap navigation primitives in your own helpers so a change like this touches one module. The fork was explicitly not a move away from React Navigation as a project, and the concepts and community knowledge transfer.

### Q15. How do you structure a large app when routes must live in the app directory?

Treat the app directory as the routing table and nothing more. Each route file imports a screen from a feature module (`features/trips`, `features/payments`), passes it validated params and sets route-level options. Features own their screens, components, hooks, data access and tests, and do not import from the app directory. That keeps routing changes (moving a screen into a tab) separate from feature changes and lets feature teams work without merge conflicts in a shared navigator file, which is a real advantage over a single large React Navigation config.

In a monorepo, features can be packages, and lint rules enforce that features depend only on shared packages, not on each other. Cross-feature navigation goes through typed hrefs or small helpers (`tripHref(id)`), which typed routes keep honest. Modularisation is covered in the dependency injection and modularisation topic.

### Q16. What are the performance considerations with Expo Router?

On native: native tabs mount all tabs at startup, so keep tab roots light and defer heavy work until focus; stacks keep screens mounted, so pause work on blur and consider the experimental `activityEnabled` on `Stack` and `NativeTabs` (SDK 58), which uses React's `Activity` to freeze hidden screens, preserving their state while suspending effects. Avoid `useGlobalSearchParams` in screens, and keep layouts cheap because they re-render on navigation.

On web: async routes (one bundle per route) are enabled by default since SDK 58, and the experimental granular chunking mode reduces shared chunk size further; `Link` `prefetch` loads a route before the user taps. Expo reported SDK 58's navigation core rewrite also reduced Expo Router's own bundle size noticeably. As always, measure startup and navigation latency on low-end Android devices in release builds.

### Q17. How do you handle a deep link format that does not match your file structure?

Add `+native-intent.tsx` in the app directory and export `redirectSystemPath({ path, initial })`. It receives the incoming system URL before routing (both on cold start, when `initial` is true, and while running) and returns the path the router should open. You can map legacy formats (`/p?id=42` to `/products/42`), strip tracking parameters, or resolve a short link by calling your server. Errors should fall back to a safe route rather than throw.

This keeps the file structure clean while honouring URLs that are already in emails, QR codes and push notifications. Deep link handling in general, including universal links, app links and validation, is covered in the deep links topic.

### Q18. What does this navigation do?

```tsx
// Stack history: /  ->  /trips/1  ->  /trips/2
router.navigate('/trips/1');
```

In current Expo Router, `navigate` does **not** unwind the stack to the existing `/trips/1` entry. The focused route is the same dynamic screen (`trips/[tripId]`) but with a different segment value, so the router adds a new entry: the history becomes `/`, `/trips/1`, `/trips/2`, `/trips/1`, and back shows trip 2. (This differs from React Navigation 7, where `navigate` to the focused screen's own name replaces its params. In Expo Router only a search param change does that.)

If the intent is "go back to trip 1", use `router.back()` here, since it is the entry below. `router.dismissTo('/trips/1')` is the usual way to unwind, but it matches the route file, not the segment value: from `/trips/2` it finds the focused `trips/[tripId]` screen and only changes its param, unless the screen is declared `dangerouslySingular`. If the intent is a new page, `router.push` makes it explicit.

The senior point is to choose the verb by intent (push to go forward, dismissTo or back to return, replace to swap) and to encode that in helpers, because "navigate" has changed meaning across major versions of both React Navigation and Expo Router.

## Problem solving

### Problem 1: Design the route tree for a marketplace app

Requirements: guest browsing of listings; sign-in required for Inbox, Sell and Account; tabs Home, Search, Inbox, Sell, Account; listing details and seller profiles reachable from Home and Search with back returning to the tab; a multi-step "create listing" flow presented modally; links of the form `https://market.example.com/l/123` from older apps must keep working.

#### Solution

```text
src/app/
  _layout.tsx                    root Stack, providers
  +native-intent.tsx             /l/123 -> /listings/123
  +not-found.tsx
  sign-in.tsx                    modal sign-in
  (tabs)/
    _layout.tsx                  NativeTabs: (home), (search), inbox, sell, account
    (home,search)/
      _layout.tsx                Stack; per-group anchors in unstable_settings
      listings/[listingId].tsx   shared detail
      sellers/[sellerId].tsx     shared profile
    (home)/index.tsx             Home tab root, /
    (search)/search.tsx          Search tab root, /search
    inbox.tsx
    sell.tsx                     entry point that opens the create flow
    account.tsx
  (create-listing)/
    _layout.tsx                  Stack presented as a modal from the root
    photos.tsx
    details.tsx
    price.tsx
```

Decisions:

- Guests can browse, so the tabs are not guarded as a whole. Inbox, Sell and Account are wrapped in `NativeTabs`-level protection or, more simply, render a sign-in prompt that pushes the `sign-in` modal; the `(create-listing)` group is in a `Stack.Protected guard={signedIn}` with `redirectTo="sign-in"` in the root layout.
- Shared detail routes live in the `(home,search)` array group, so details push inside whichever tab the user is in; deep links pick the alphabetically first group (home), which is the right default.
- Per-group anchors (`anchor: 'index'` for home, `search: { anchor: 'search' }`) guarantee back returns to the right tab root after a deep link; the shared layout's `segment` prop tells it which copy it is rendering.
- The create flow is a modal stack, closed on success with `router.dismissTo('/sell')` (`dismissAll()` would only return to its first step), followed by `router.push` to the new listing.
- `+native-intent.tsx` keeps old `/l/123` links working; universal link association files cover the domain.
- Route files are thin wrappers around `features/listings`, `features/sell` and so on.

### Problem 2: Make this screen correct and cheap

```tsx
// src/app/users/[id].tsx
export default function UserScreen() {
  const { id } = useGlobalSearchParams();
  const [user, setUser] = useState<User>();
  useEffect(() => {
    fetch(`/api/users/${id}`).then((response) => response.json()).then(setUser);
  }, []);
  return <ProfileView user={user} onOpenFriend={(friendId) => router.navigate(`/users/${friendId}`)} />;
}
```

#### Solution

Problems: `useGlobalSearchParams` returns the focused URL's params, so when a friend's profile is pushed on top, this screen re-renders and its `id` changes to the friend's; the effect has an empty dependency array, so it never refetches for a new id anyway, and it has no cancellation; `id` can be a string array; failed responses are parsed as if they were users; and `navigate` hides the intent, which is a new page (it does push for a different id, but tapping the profile you are already on does nothing).

```tsx
import { router, useLocalSearchParams } from 'expo-router';
import { ProfileView, useUser } from '@/features/users';

export default function UserScreen() {
  // This screen's own param, unaffected by screens pushed on top.
  const { id } = useLocalSearchParams<{ id: string }>();
  // A cached query keyed by id: deduplicated, cancellable, refetched when id changes.
  const { data: user } = useUser(id);

  return (
    <ProfileView
      user={user}
      // Each friend is a new page with its own back step.
      onOpenFriend={(friendId) => router.push({ pathname: '/users/[id]', params: { id: friendId } })}
    />
  );
}
```

`useUser` is a TanStack Query hook (`useQuery({ queryKey: ['user', id], queryFn: ... })`); the query cache also makes going back instant because the first profile's data is still cached.

### Problem 3: Convert a React Navigation config

```tsx
const Root = createNativeStackNavigator({
  screens: {
    Tabs: { screen: createBottomTabNavigator({ screens: { Home, Orders } }), options: { headerShown: false } },
    OrderDetails: { screen: OrderDetails, linking: 'orders/:orderId' },
    Support: { screen: Support, options: { presentation: 'modal' } },
  },
  groups: {
    Guest: { if: useIsSignedOut, screens: { SignIn } },
  },
});
```

Write the equivalent Expo Router files.

#### Solution

```text
src/app/
  _layout.tsx
  sign-in.tsx
  support.tsx
  orders/[orderId].tsx
  (tabs)/
    _layout.tsx
    index.tsx        Home
    orders.tsx       Orders list
```

```tsx
// src/app/_layout.tsx
import { Stack } from 'expo-router';
import { useAuth } from '@/features/auth';

export default function RootLayout() {
  const { signedIn } = useAuth();
  return (
    <Stack>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="orders/[orderId]" options={{ title: 'Order' }} />
        <Stack.Screen name="support" options={{ presentation: 'modal' }} />
      </Stack.Protected>
    </Stack>
  );
}
```

The `linking: 'orders/:orderId'` becomes the file `orders/[orderId].tsx`; the `if: useIsSignedOut` group becomes a `Stack.Protected` guard. Note a subtle difference: the original config left Tabs, OrderDetails and Support available to everyone and only gated SignIn; the conversion above also protects the signed-in screens, which is usually what the product wanted. Confirm intent before changing access rules during a migration.

## Recap

- Expo Router turns files into a route tree at build time (`require.context`): directories are levels, `_layout.tsx` files are navigators, `[param]` and `[...rest]` are dynamic, `(group)` adds structure without URL segments.
- Versions track the SDK; SDK 58 made native tabs, toolbars, data loaders, server rendering and middleware stable; SDK 59 is in beta.
- Since SDK 56 Expo Router uses its own fork of React Navigation's core: import from `expo-router/react-navigation`, not `@react-navigation/*`.
- `useLocalSearchParams` by default; `useGlobalSearchParams` re-renders every mounted user on each navigation.
- Anchors (`unstable_settings.anchor`, `withAnchor`) keep deep-linked stacks sensible; shared routes use array groups.
- Typed routes generate types from the files and make `Href` reject invalid paths and params.
- `Stack.Protected` with `guard` (and `redirectTo` since SDK 58) is the declarative auth gate; never navigate from a root layout before it renders a navigator.
- Data loaders run on the server; on native they are fetched and suspend on first read; use them for universal routes, keep a client cache for native data.
- Keep route files thin; features own the screens.
