---
title: React Navigation Fundamentals
summary: How React Navigation models navigation as a state tree reduced by routers, native stack versus JS stack, tabs, drawers and nesting, params and options, focus-based screen lifecycle, the static and dynamic APIs with full typing, and what React Navigation 8 changes.
level: core
tags: [react-native, navigation, react-navigation, native-stack, tabs, typescript]
checked: 2026-12-23
---

## Overview

React Native ships no navigation system. There is no built-in `UINavigationController` or `NavHost`: a navigation library decides which screens exist, which are mounted, how transitions animate and how the back gesture works. The two answers in 2026 are:

- **React Navigation**: the long-standing community standard, maintained by Callstack and Expo contributors. **Version 7** is the current stable major. **Version 8 is in pre-release**: it requires React Native 0.86 or later (and Expo SDK 56 or later), drops the legacy architecture, makes native bottom tabs the default and reworks the static API's types.
- **Expo Router**: file-based routing for Expo apps. It was built on React Navigation and, since Expo Router for SDK 56, ships its own fork of the React Navigation internals (imported from `expo-router/react-navigation`). It is covered in the Expo Router topic.

Even if you use Expo Router, the concepts in this topic are what it is made of: stacks, tabs, nesting, params, focus, options. Interviewers ask about them to check whether you understand screen lifecycle (why your data does not refresh when you go back), the cost of nesting, the difference between `navigate`, `push` and `popTo` (which changed in version 7), how to type params, and why the native stack is the default choice.

Deep linking, authentication flows and state persistence are covered in the deep links topic.

## How it works under the hood

### Navigation is state

React Navigation models navigation as a plain, serialisable **state tree** held by `NavigationContainer` (or the component returned by `createStaticNavigation`). Each navigator owns one level:

```typescript
// A simplified stack state with a tab navigator nested in the first route.
const state = {
  type: 'stack',
  key: 'stack-abc',
  routeNames: ['Home', 'Profile', 'Compose'],
  index: 1,                                   // the focused route
  routes: [
    {
      key: 'Home-1',
      name: 'Home',
      state: {                                  // nested tab navigator's state
        type: 'tab',
        index: 0,
        routeNames: ['Feed', 'Inbox', 'Settings'],
        routes: [{ key: 'Feed-1', name: 'Feed' }, { key: 'Inbox-1', name: 'Inbox' }, { key: 'Settings-1', name: 'Settings' }],
      },
    },
    { key: 'Profile-7', name: 'Profile', params: { userId: '42' } },
  ],
};
```

Each navigator has a **router** (`StackRouter`, `TabRouter`, `DrawerRouter`): a pure function that takes the current state and an **action** (`NAVIGATE`, `PUSH`, `POP`, `POP_TO`, `REPLACE`, `RESET`, `JUMP_TO`, `GO_BACK`) and returns the new state. Calling `navigation.navigate('Profile', { userId: '42' })` dispatches an action. If the current navigator's router cannot handle it (no screen with that name), the action bubbles to the parent navigator, and so on up to the root.

```mermaid
flowchart LR
  A["navigation.navigate"] --> B["Dispatch NAVIGATE action"]
  B --> C["Focused navigator router"]
  C -->|"handles it"| D["New state tree"]
  C -->|"unknown screen"| E["Parent navigator router"]
  E --> D
  D --> F["Navigator re-renders screens"]
  F --> G["Native transition"]
```

Because the state is plain data, the same model gives you deep linking (a URL is parsed into a state), state persistence (save and restore the tree), devtools and server rendering on the web.

### Navigators are components

A navigator is a React component that reads its slice of state and renders screens plus chrome (headers, tab bars). Screens are ordinary components that receive `navigation` and `route` props (or read them with `useNavigation` and `useRoute`).

Crucially, **a stack keeps every screen in its history mounted**. When you push B on top of A, A stays mounted (its state, effects and subscriptions remain), just not focused. That is the same as `UINavigationController` keeping view controllers in `viewControllers`, and different from many web routers that unmount the previous page.

### Native stack versus JS stack

| | `@react-navigation/native-stack` | `@react-navigation/stack` |
| --- | --- | --- |
| Implementation | `react-native-screens`: `UINavigationController` on iOS, Fragments on Android | JS: `Animated` transitions and `react-native-gesture-handler` |
| Transitions and gestures | Platform-native, run on the UI thread | Reimplemented in JS, fully customisable |
| Header | Native navigation bar (large titles, search bar, blur on iOS) | JS header component |
| Customisation | Limited to what the platform exposes | Any transition, any header |
| Performance and memory | Best: native view controllers, native back gesture | Good, but more JS work during transitions |
| Default choice | Yes | Only for custom transitions the platform cannot do |

The native stack also gives you native presentations: `presentation: 'modal'`, `'formSheet'` (with `sheetAllowedDetents` for a resizable sheet), `'transparentModal'`, and `'fullScreenModal'`.

### Tabs and drawers

- **Bottom tabs** (`@react-navigation/bottom-tabs`): in version 7 the default navigator is drawn in JavaScript (a custom tab bar you fully control). A native implementation (`UITabBarController` and Material bottom navigation through `react-native-screens`) is available in 7.x from an unstable entry point, and becomes the default in version 8 (with `implementation: 'custom'` to keep the JS tabs).
- **Material top tabs** (`@react-navigation/material-top-tabs`): swipeable tabs backed by a native pager.
- **Drawer** (`@react-navigation/drawer`): a side menu driven by Reanimated and Gesture Handler.

Tabs render screens **lazily** by default (a tab mounts the first time it is focused) and keep them mounted afterwards, so switching tabs preserves scroll position and state.

### Screen lifecycle: mount is not focus

Because screens stay mounted, in version 7 `useEffect` with an empty dependency array runs **once**, when the screen first mounts, not every time the user returns to it. React Navigation adds a focus model:

| Need | API |
| --- | --- |
| Run something each time the screen gains focus, with cleanup on blur | `useFocusEffect(useCallback(() => { ...; return cleanup; }, [deps]))` |
| Render differently when focused | `useIsFocused()` (re-renders on focus change) |
| Listen to events | `navigation.addListener('focus' \| 'blur' \| 'beforeRemove' \| 'state' \| 'transitionStart' \| 'transitionEnd', ...)` |
| Block leaving a screen (unsaved changes) | `usePreventRemove(condition, callback)` |
| React to a tab press (scroll to top) | `tabPress` event, or `useScrollToTop(ref)` |

For memory and CPU, version 7 also offers `freezeOnBlur` (built on `react-freeze`, which suspends rendering of unfocused screens), and version 8 replaces it and the `detach*` options with a single `inactiveBehavior` option: `'pause'` (the default) cleans up the effects of an inactive screen and keeps its state, `'unmount'` (stacks only) removes it, `'none'` leaves it running. Under `'pause'` an effect with `[]` can therefore run again when the user returns, with no guarantee about timing, so focus APIs are still the right tool for focus logic.

> [!NOTE]
> **Coming from Flutter or iOS:** the native stack is literally a `UINavigationController`, and `useFocusEffect` plays the role of `viewWillAppear` and `viewWillDisappear`, or SwiftUI's `onAppear` and `onDisappear` on a view in a `NavigationStack`. The navigation state tree is closest to go_router's model of a location parsed into a route match list, or SwiftUI's `NavigationPath`: navigation as data you can serialise and restore. Nesting a stack inside each tab is go_router's `StatefulShellRoute` with one branch per tab.

### Params and options

**Params** are the inputs to a screen (`route.params`). They are part of the navigation state, so they should be small and serialisable: ids and simple values, not whole objects, class instances or functions. Objects go stale (the screen shows a copy that never updates), break state persistence and cannot be expressed in a deep link URL. Fetch the entity by id from a cache instead.

**Options** configure chrome: `title`, header buttons, `headerShown`, `presentation`, gestures, tab icons. They can be static, a function of `{ route, navigation, theme }`, set for all screens with `screenOptions`, or set from inside a screen with `navigation.setOptions` (in `useLayoutEffect`, so the header updates before paint).

### Navigation actions in version 7

| Method | Effect |
| --- | --- |
| `navigate(name, params)` | Go to the screen. If the current screen has that name, replace its params (pass `{ merge: true }` as the third argument to merge). In version 7 it **no longer goes back** to an earlier screen with the same name: it pushes a new one. |
| `push(name, params)` | Always add a new screen on top, even if one with that name exists (stack only). |
| `popTo(name, params)` | Go back to an existing screen with that name, or replace the current one if none exists (new in 7; replaces the old `navigate` going-back behaviour). |
| `goBack()` / `pop(n)` / `popToTop()` | Remove screens. |
| `replace(name, params)` | Swap the current screen (for example after a successful payment). |
| `reset(state)` | Replace the whole state (rarely needed: auth changes are better handled declaratively). |
| `setParams(params)` | Merge params into the current route. |
| `preload(name, params)` | Render a screen in the background before navigating to it (new in 7). |

`navigateDeprecated` kept the old behaviour during migration and is removed in version 8. Also in version 7, navigating straight to a screen inside a nested navigator by its name alone stopped being the default: you write `navigate('Settings', { screen: 'Notifications' })` with the parent's screen name. The temporary `navigationInChildEnabled` prop restored the old behaviour and is removed in version 8.

### Static and dynamic APIs

Version 7 added a **static API** next to the long-standing **dynamic API**:

- **Dynamic**: navigators are JSX (`<Stack.Navigator><Stack.Screen name="Home" component={HomeScreen} /></Stack.Navigator>`), so screens can be computed at runtime from props, state or feature flags. You write the param list types yourself.
- **Static**: navigators are configuration objects (`createNativeStackNavigator({ screens: { Home: HomeScreen } })`) rendered with `createStaticNavigation`. TypeScript infers the param lists from the config (`StaticParamList<typeof RootStack>`), and deep link paths can be generated automatically (`linking.enabled: 'auto'`). Conditional screens use `groups` with an `if` hook, for example `if: useIsSignedIn`.

You can mix them: a static navigator can render a dynamic navigator as a screen component. Version 8 improves the static API further: hooks such as `useNavigation`, `useRoute` and `useNavigationState` take a screen name and infer types from it, root types move to module augmentation of `@react-navigation/native`, and `createNativeStackScreen`-style helpers infer param types in `options` callbacks (these helpers were backported to 7.x).

## Code examples

### A typed app with the static API (version 7)

```tsx
import { createStaticNavigation, type StaticParamList, type StaticScreenProps } from '@react-navigation/native';
import { createNativeStackNavigator, createNativeStackScreen } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useNavigation } from '@react-navigation/native';
import { Button, Text, View } from 'react-native';

function FeedScreen() {
  const navigation = useNavigation();
  return (
    <View>
      {/* Typed from the root param list: a wrong name or missing param fails to compile. */}
      <Button title="Open profile" onPress={() => navigation.navigate('Profile', { userId: '42' })} />
      <Button title="Compose" onPress={() => navigation.navigate('Compose')} />
    </View>
  );
}

function InboxScreen() {
  return <Text>Inbox</Text>;
}

// StaticScreenProps declares this screen's params for type inference.
function ProfileScreen({ route }: StaticScreenProps<{ userId: string }>) {
  return <Text>User {route.params.userId}</Text>;
}

function ComposeScreen() {
  return <Text>New post</Text>;
}

const HomeTabs = createBottomTabNavigator({
  screens: {
    Feed: FeedScreen,
    Inbox: { screen: InboxScreen, options: { tabBarBadge: 3 } },
  },
});

const RootStack = createNativeStackNavigator({
  screens: {
    Home: { screen: HomeTabs, options: { headerShown: false } },
    // The helper types `route` in options; in a plain object its params are untyped.
    Profile: createNativeStackScreen({
      screen: ProfileScreen,
      options: ({ route }) => ({ title: `Profile ${route.params.userId}` }),
      linking: { path: 'user/:userId' },          // explicit deep link path
    }),
    Compose: { screen: ComposeScreen, options: { presentation: 'modal' } },
  },
});

// Make useNavigation() and Link typed app-wide (version 7 style).
type RootStackParamList = StaticParamList<typeof RootStack>;
declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}

const Navigation = createStaticNavigation(RootStack);

export default function App() {
  return (
    <Navigation
      linking={{
        enabled: 'auto',                          // generate paths for screens without one
        prefixes: ['myapp://', 'https://app.example.com'],
      }}
    />
  );
}
```

### The same structure with the dynamic API

```tsx
import { NavigationContainer, type CompositeScreenProps, type NavigatorScreenParams } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { createBottomTabNavigator, type BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import { Button, Text } from 'react-native';

// Param lists are written by hand. undefined means "no params".
export type HomeTabParamList = {
  Feed: undefined;
  Inbox: undefined;
};

export type RootStackParamList = {
  Home: NavigatorScreenParams<HomeTabParamList>;   // nested navigator
  Profile: { userId: string };
  Compose: { replyTo?: string } | undefined;
};

declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}

// A tab screen that can also navigate in the parent stack.
type FeedProps = CompositeScreenProps<
  BottomTabScreenProps<HomeTabParamList, 'Feed'>,
  NativeStackScreenProps<RootStackParamList>
>;

function FeedScreen({ navigation }: FeedProps) {
  return <Button title="Profile" onPress={() => navigation.navigate('Profile', { userId: '42' })} />;
}

function ProfileScreen({ route }: NativeStackScreenProps<RootStackParamList, 'Profile'>) {
  return <Text>User {route.params.userId}</Text>;
}

function InboxScreen() {
  return <Text>Inbox</Text>;
}

function ComposeScreen({ route }: NativeStackScreenProps<RootStackParamList, 'Compose'>) {
  return <Text>{route.params?.replyTo ? `Reply to ${route.params.replyTo}` : 'New post'}</Text>;
}

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<HomeTabParamList>();

function HomeTabs() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="Feed" component={FeedScreen} />
      <Tab.Screen name="Inbox" component={InboxScreen} />
    </Tab.Navigator>
  );
}

export function App({ showCompose }: { showCompose: boolean }) {
  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerBackButtonDisplayMode: 'minimal' }}>
        <Stack.Screen name="Home" component={HomeTabs} options={{ headerShown: false }} />
        <Stack.Screen name="Profile" component={ProfileScreen} />
        {/* Dynamic: screens can depend on runtime values such as a feature flag. */}
        {showCompose ? (
          <Stack.Screen name="Compose" component={ComposeScreen} options={{ presentation: 'modal' }} />
        ) : null}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
```

### Refreshing data when a screen regains focus

```tsx
import { useCallback, useLayoutEffect, useState } from 'react';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { Button, FlatList, Text } from 'react-native';

type Order = { id: string; status: string };

export function OrdersScreen({ load, orders }: { load: () => Promise<void>; orders: Order[] }) {
  const navigation = useNavigation();
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(
    () => load().then(() => setFailed(false), () => setFailed(true)),   // never rejects
    [load],
  );

  // Header options from inside the screen: useLayoutEffect avoids a flash of the old header.
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => <Button title="Refresh" onPress={() => void refresh()} />,
    });
  }, [navigation, refresh]);

  // Runs on every focus (first mount and each return), cleans up on blur.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      load().then(
        () => { if (active) setFailed(false); },
        () => { if (active) setFailed(true); },
      );
      return () => {
        active = false;      // ignore an outcome that arrives after the user left
      };
    }, [load]),
  );

  return (
    <FlatList
      data={orders}
      ListHeaderComponent={failed ? <Text>Could not refresh</Text> : undefined}
      keyExtractor={(order) => order.id}
      renderItem={({ item }) => <Text>{item.status}</Text>}
    />
  );
}
```

With TanStack Query, refetch on focus is usually configured once through its `focusManager` and per-screen `refetchOnMount` settings rather than with `useFocusEffect` in every screen; that is covered in the TanStack Query topic.

### Guarding unsaved changes

```tsx
import { useState } from 'react';
import { Alert, TextInput } from 'react-native';
import { usePreventRemove, useNavigation } from '@react-navigation/native';

export function EditPostScreen({ initialText }: { initialText: string }) {
  const navigation = useNavigation();
  const [text, setText] = useState(initialText);
  const hasUnsavedChanges = text !== initialText;

  // Intercepts back button, back gesture, header back and programmatic goBack.
  usePreventRemove(hasUnsavedChanges, ({ data }) => {
    Alert.alert('Discard changes?', 'Your edits will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => navigation.dispatch(data.action),   // continue the original action
      },
    ]);
  });

  return <TextInput value={text} onChangeText={setText} multiline />;
}
```

With the native stack, JavaScript cannot stop the iOS swipe-back gesture itself: when the swipe completes, `react-native-screens` puts the screen back and your callback runs. If that bounce looks wrong, set `gestureEnabled: false` while there are unsaved changes.

### Navigating into a nested navigator

```tsx
import { useNavigation } from '@react-navigation/native';
import { Button } from 'react-native';

export function NotificationBell() {
  const navigation = useNavigation();
  return (
    <Button
      title="Notification settings"
      // Name the parent screen, then the nested screen. In version 7 the short
      // form navigate('Notifications') no longer reaches into children by default.
      onPress={() => navigation.navigate('Settings', { screen: 'Notifications', params: { highlight: 'email' } })}
    />
  );
}
```

### Scroll to top when the active tab is pressed again

```tsx
import { useRef } from 'react';
import { FlatList, Text } from 'react-native';
import { useScrollToTop } from '@react-navigation/native';

export function FeedList({ items }: { items: { id: string; title: string }[] }) {
  const listRef = useRef<FlatList<{ id: string; title: string }>>(null);
  useScrollToTop(listRef);          // tabPress on the focused tab scrolls to the top

  return (
    <FlatList
      ref={listRef}
      data={items}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => <Text>{item.title}</Text>}
    />
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> "My screen does not refresh when I go back to it." The screen never unmounted, so its `useEffect` with `[]` does not run again. Use `useFocusEffect`, a focus listener, or a data layer that refetches on focus. Do not "fix" it by unmounting screens on blur, which throws away state and costs performance.

> [!TRAP]
> Expecting `navigate('Profile')` to go back to an existing Profile screen. In React Navigation 7 it pushes a new one; use `popTo('Profile')` to go back. Interviewers ask this to see if your knowledge is current.

> [!TRAP]
> Passing objects or callbacks in params: `navigate('Edit', { post, onSave })`. The screen shows a stale copy, React Navigation warns about non-serialisable values, state persistence and deep links break. Pass `postId` and read the post from the cache; communicate results back with `popTo('List', { savedId })`, a shared store, or a mutation that invalidates the list.

> [!WARNING]
> Defining screen components inline (`component={() => <Profile />}`) or creating a navigator inside a component that re-renders. Each render creates a new component type, so the screen remounts and loses its state. Define screens at module level; use the `children` render prop only when you genuinely need to pass props, and memoise the content.

> [!TRAP]
> Nesting navigators "for organisation". Every navigator adds a level of state, its own header or tab bar, and its own rules for which header shows. Nest only when the UI needs it: tabs inside a stack, a stack inside a tab, a modal stack. Prefer one root stack with tabs as its first screen, so detail screens push over the tab bar.

> [!TRAP]
> Calling `navigation.navigate('Home')` after sign-in. With conditional screens (dynamic) or `groups` with `if` (static), changing the auth state swaps the available screens and React Navigation moves to the right one automatically; manual navigation there causes errors and flicker. See the auth flows section of the deep links topic.

> [!WARNING]
> Using the JS stack because a tutorial did. The native stack gives native transitions, the native back gesture, large titles and better memory behaviour. Choose the JS stack only for transitions the platform cannot do.

## Interview questions

### Q1. Why does React Native not have built-in navigation, and what are the options?

React Native's core deliberately stays small: components, layout, the renderer and platform APIs. Navigation involves opinions (stack semantics, URL mapping, transitions, typing) that evolve faster than the core, so it lives in libraries. The core only provides the building blocks, and the community library `react-native-screens` exposes native screen containers (`UINavigationController`, Fragments) that navigation libraries use.

The mainstream options are React Navigation (version 7 stable, version 8 in pre-release), which you configure in code, and Expo Router, which derives navigation from files in an `app` directory and since SDK 56 ships its own fork of React Navigation's core. Older choices such as `react-native-navigation` by Wix (fully native screens, one root per screen) still exist in some large apps. For a new Expo app I default to Expo Router; for bare apps, brownfield integrations or teams that want navigation defined in code, React Navigation.

### Q2. How does React Navigation represent and change navigation state?

The container holds a serialisable state tree: each navigator level has `routes` (each with a `key`, `name`, `params` and optionally a nested `state`), an `index` for the focused route, and `routeNames`. Every navigator has a router, a pure reducer that takes the state and an action such as `NAVIGATE`, `PUSH`, `POP_TO`, `REPLACE` or `GO_BACK` and returns a new state. `navigation.navigate()` just dispatches an action; if the focused navigator cannot handle it, the action bubbles to the parent.

That design is why the same library supports deep links (a URL becomes a state through `getStateFromPath`), persistence (save the state and pass it back as `initialState`), devtools and web history. It is Redux-like: state as data, changes as actions, reducers as the only place that change it. A senior answer mentions that you can write a custom router or navigator with `useNavigationBuilder` when the built-ins do not fit.

### Q3. Native stack or JS stack? Explain the difference.

The native stack (`@react-navigation/native-stack`) uses `react-native-screens` to render each screen in a real platform container: `UINavigationController` on iOS and Fragments on Android. Transitions, the back gesture and the header are the platform's own, run on the UI thread, and look right on every OS version, including iOS large titles, search bars and modern header styles.

The JS stack (`@react-navigation/stack`) implements transitions with `Animated` and gestures with Gesture Handler. It can do any custom transition and header, at the cost of more JavaScript work during transitions and a look that only approximates the platform.

I use the native stack by default and switch a specific navigator to the JS stack only for a transition that the platform cannot do, such as a custom shared element style card animation. Performance and native feel matter more than customisation for most screens.

### Q4. You push screen B from screen A. What happens to A?

A stays mounted. Its component instance, state, effects and subscriptions remain alive; it just loses focus. A receives a `blur` event, B mounts and receives `focus`. When the user goes back, B is removed and unmounted (its effects clean up), and A receives `focus` again without re-mounting.

This matches `UINavigationController`, which keeps view controllers in its stack. The consequences in version 7: effects with empty dependencies on A do not re-run on return (use `useFocusEffect`), A keeps consuming memory and may keep timers or socket listeners running (pause them on blur), and a deep stack of heavy screens can pressure memory, which is what `freezeOnBlur` in version 7 and `inactiveBehavior` in version 8 address.

### Q5. What is wrong with this code?

```tsx
function CartScreen() {
  const [cart, setCart] = useState<Cart | null>(null);
  useEffect(() => {
    api.getCart().then(setCart);
  }, []);
  return <CartView cart={cart} />;
}
```

The cart is fetched once, when the screen first mounts. If `CartScreen` is a tab, or a screen the user pushes something on top of, it stays mounted, so after adding an item on a product screen and coming back, the cart is stale. There is also no cancellation: if the screen unmounts before the request completes, the result is still set.

Fixes: refetch on focus with `useFocusEffect(useCallback(() => { ... }, []))` and ignore results after blur, or, better, read the cart from a server-state cache (TanStack Query) that the add-to-cart mutation invalidates, so every screen showing the cart updates without caring about focus. The deeper principle: in a stack, screen lifecycle and data freshness are separate concerns.

### Q6. What is the difference between `navigate`, `push`, `popTo` and `replace` in React Navigation 7?

`push` always adds a new route on top of the stack. `navigate` goes to a screen: if the focused screen already has that name it replaces its params; otherwise, in version 7, it adds a new route, and **it no longer goes back** to an earlier route with the same name, which was the version 6 behaviour. `popTo` is the new explicit way to go back to an existing route (or replace the current one if none exists). `replace` swaps the current route, for example replacing a checkout screen with a confirmation so back does not return to payment.

The change in version 7 made `navigate` predictable: before, the same call could go forwards or backwards depending on history, which confused deep links and analytics. Migrating code used `navigateDeprecated` temporarily; it is removed in version 8, so a migration plan should search for it.

### Q7. What should you put in route params?

Only small, serialisable identifiers and options: `{ userId: '42' }`, `{ tab: 'reviews' }`. Not whole entities, not class instances, not functions. Params are part of the navigation state, so they must survive serialisation for state persistence, be expressible in a URL for deep links, and they are a snapshot: an object passed as a param does not update when the underlying data changes.

The screen reads the entity by id from a cache or store, which gives one source of truth across screens. To return a result, use `popTo('List', { highlightedId })` (the new params replace the existing route's params unless you pass `{ merge: true }`), a shared store, or an invalidated query. In TypeScript, typing params per screen makes this contract explicit and catches mistakes such as a missing id.

### Q8. How does nesting navigators affect headers, back behaviour and navigation calls?

Each navigator renders its own chrome, so a stack inside a tab inside a stack can show two headers unless you hide one. The usual structure is a root stack whose first screen is the tab navigator (with the root header hidden), and detail screens pushed on the root stack so they cover the tab bar; or a stack per tab when each tab needs its own history (like Instagram or a ride-hailing app's trips tab).

Back goes to the innermost navigator that can handle it: a stack inside a tab pops first, and only when it is at its root does the tab navigator handle back (depending on `backBehavior`). Navigation actions bubble upwards, so a tab screen can `navigate('Profile')` on the root stack. Going downwards into a nested navigator needs the parent's name in version 7: `navigate('Settings', { screen: 'Notifications' })`. To set the parent header from the focused child, use `getFocusedRouteNameFromRoute(route)` in the parent screen's options.

> [!SENIOR]
> Nesting depth is an architecture decision with costs: each level adds state, re-renders on navigation and header rules that new team members get wrong. I document the navigation tree as a diagram in the repository, keep it to two or three levels, and route every cross-feature navigation through typed helpers so features do not depend on each other's navigator structure.

### Q9. Static API or dynamic API: which do you choose?

The static API (version 7) defines navigators as configuration objects. Its advantages: TypeScript infers every param list from the config, so you do not maintain separate types; deep link paths can be generated automatically; and conditional screens are declared with `groups` and an `if` hook, which makes auth flows declarative. The dynamic API defines navigators in JSX, so screens can depend on props, state and runtime data, and it is what most existing code and libraries use.

I choose the static API for new apps on React Navigation, because the type inference removes a whole class of bugs and version 8 invests further in it (hooks that take a screen name and infer types). I keep dynamic navigators where the screen list is truly data-driven, such as a server-configured set of tabs, and embed them in the static tree as a screen component. For an existing large app, I would not rewrite everything; I would adopt static config for new features and convert opportunistically.

### Q10. How do you type navigation in TypeScript?

Dynamic API: declare a param list type per navigator, mapping screen names to params (`undefined` for none, `NavigatorScreenParams<ChildParamList>` for a nested navigator). Type screens with `NativeStackScreenProps<RootStackParamList, 'Profile'>` (or the tabs and drawer equivalents), and use `CompositeScreenProps` when a nested screen needs to navigate in a parent. Declare the root param list globally (`declare global { namespace ReactNavigation { interface RootParamList extends RootStackParamList {} } }`) so `useNavigation()` and `Link` are typed without generics.

Static API: annotate each screen's params with `StaticScreenProps<{ userId: string }>`, derive the root list with `StaticParamList<typeof RootStack>`, and declare it globally the same way. In version 8 the root type moves to module augmentation of `@react-navigation/native`, and hooks such as `useRoute('Profile')` infer types from the screen name instead of taking generics. Typing params is also the place to brand ids (`UserId`) so a post id cannot be passed where a user id is expected; that is covered in the advanced TypeScript topic.

### Q11. How do you stop the user leaving a screen with unsaved changes?

Use `usePreventRemove(hasUnsavedChanges, callback)`. While the condition is true, any action that would remove the screen (header back, Android back button, iOS swipe-back, `goBack`) is prevented, and your callback receives the original action. Show a confirmation, and if the user confirms, `navigation.dispatch(data.action)` to continue exactly what they were doing.

Details a senior answer adds: on the native stack, a completed iOS swipe-back is undone natively (the screen is put back) and then your callback runs, so some teams also set `gestureEnabled: false` while there are changes; prevention does not cover the app being killed, so persist drafts as well; and it does not cover switching tabs, because the screen is not removed, which is usually the desired behaviour. In version 6 this was done with the `beforeRemove` event, which still exists.

### Q12. How do tabs manage their screens, and what changes with native tabs?

The bottom tab navigator mounts a tab the first time it is focused (`lazy` is true by default) and keeps it mounted when you switch away, so state and scroll position persist. Options like `unmountOnBlur` from older versions were removed in favour of explicitly resetting state; in version 8, `inactiveBehavior` controls whether an inactive tab is paused (its effects are cleaned up, its state is kept) or stays live. Each tab can host its own stack for independent history.

In version 7 the default tab bar is drawn in JavaScript, which gives full control over its look. The native implementation uses `UITabBarController` on iOS and Material bottom navigation on Android through `react-native-screens`: system look (including the newer iOS tab bar styles), native accessibility and haptics, less JS work, but less customisation, and Android's Material component limits the number of items. It was an unstable entry point in 7.x and is the default in version 8, with `implementation: 'custom'` to keep the JS bar. Expo Router's `NativeTabs`, stable since SDK 58, is the equivalent for file-based apps.

### Q13. How do modals work in React Navigation?

Modals are screens in a stack with a modal presentation: `options={{ presentation: 'modal' }}` on the native stack gives an iOS page sheet that the user can swipe down and an Android modal transition. Other presentations include `formSheet` (with `sheetAllowedDetents` for resizable sheets), `fullScreenModal`, `transparentModal` for custom overlays, and `containedModal`.

Put modal screens in the root stack, often in a group with shared options, so they cover tabs and headers. Because modals are routes, they get deep links, back handling and typing for free, which a component-level `Modal` does not. For small, transient UI tied to one screen (a confirmation, a picker), a component-level sheet is fine; for anything with its own flow, a modal route is better.

### Q14. A long session makes the app slow and memory grows. Navigation is suspected. What do you check?

First, the stack depth: flows that `push` the same detail screen repeatedly (profile to profile to profile) keep every screen mounted. Use `navigate` or `popTo` where repeated pushes are not meaningful, or cap history. Second, work in unfocused screens: timers, subscriptions, animations and polling that keep running in blurred screens. Pause them in `useFocusEffect` cleanup. Third, freeze inactive screens: `freezeOnBlur` in version 7 (React stops rendering their updates until they refocus) or `inactiveBehavior: 'pause'` in version 8.

Then I measure: heap snapshots in React Native DevTools for JS leaks (screens retained by global listeners), the Android Studio and Xcode memory tools for native views and images, and navigation state size in development. A common leak is a module-level event emitter that screens subscribe to without unsubscribing, which keeps unmounted screens alive.

### Q15. How would you explain React Navigation to an iOS team used to UIKit and SwiftUI?

The native stack is a `UINavigationController`; each screen is a view controller hosting a React component. Pushing keeps the previous screens alive, `useFocusEffect` is `viewWillAppear` and `viewWillDisappear`, and `navigation.setOptions` is setting `navigationItem` properties. Modal presentations map to `present(_:animated:)` with page sheets and form sheets.

The main conceptual shift is that the stack's contents are a state tree you can serialise, like SwiftUI's `NavigationPath`, and navigation calls are actions dispatched to reducers rather than imperative calls on a controller. Deep links become "parse a URL into a state". For a Flutter team, the closest model is go_router: URL-first routing, nested navigators as shell routes, and redirects for auth.

### Q16. What does React Navigation 8 change, and would you adopt it now?

Version 8 is in pre-release. It requires React Native 0.86 or newer (Expo SDK 56 or newer, development builds rather than Expo Go) and `react-native-screens` 4.30 or newer, and drops the legacy architecture. Native bottom tabs become the default. The static API gets better types: root types via module augmentation, hooks that take a screen name, and helper functions for screens; deep linking is enabled by default with static config. `navigateDeprecated` and `navigationInChildEnabled` are removed, `inactiveBehavior` replaces `freezeOnBlur` and the `detach*` options, actions dispatched from a screen now apply to that screen rather than the focused one, and there are new features such as `pushParams`, a `dismiss` action, a `persistor` prop for state persistence and Suspense-compatible navigations.

I would not move a production app to a pre-release major. I would prepare: remove `navigateDeprecated` and child navigation shortcuts while still on 7, adopt the static API and the screen helpers already backported to 7.x, test native tabs through the 7.x unstable entry point, and run a spike branch on the pre-release to estimate the migration. Then upgrade shortly after the stable release, once the libraries we depend on support it.

> [!SENIOR]
> Navigation majors touch every screen, so I treat them as platform projects: a migration guide for the team, codemods where possible, typed navigation helpers so most features never call the library directly, and an end-to-end smoke suite that walks every top-level route and deep link. That suite is what makes a navigation upgrade a day of work instead of a month of regressions.

### Q17. React Navigation or Expo Router for a new app?

If the app is an Expo app (which most new React Native apps are), Expo Router: routes come from files, deep links and typed routes come for free, web and server features are available, and Expo's own native components (native tabs, toolbars) integrate first. Since SDK 56 it uses its own fork of React Navigation's core, so you import navigation primitives from `expo-router/react-navigation`, not `@react-navigation/*`.

React Navigation fits better for bare React Native apps that do not use Expo's tooling, brownfield apps that embed React Native screens into a native app, apps whose navigation is generated at runtime from server configuration, and teams that prefer navigation defined in code. The concepts are the same, so engineers move between them easily; the decision is mostly about tooling and how routes are declared. The Expo Router topic covers the trade-offs in detail.

### Q18. What happens when the button is pressed twice?

```tsx
function ProductScreen({ route, navigation }: NativeStackScreenProps<RootStackParamList, 'Product'>) {
  return (
    <Button
      title="Similar"
      onPress={() => navigation.navigate('Product', { id: route.params.similarId })}
    />
  );
}
```

On the first press, the focused screen is already named `Product`, so `navigate` replaces the current route's params instead of pushing: the same screen instance re-renders with the new id, and there is no back step to the previous product. If the screen uses the id only in a mount effect, it even keeps showing the old product's data.

The second press is worse. Params are replaced, not merged, so after the first press the route holds only `{ id }` and `route.params.similarId` is `undefined`: the screen navigates to a product with no id. (If the second tap lands before the re-render, it just repeats the first navigation.) The similar id should come from the loaded product, not from params; a param list with `similarId` as a required param would also have made this call a compile error.

If each similar product should be a new page with back navigation, use `push('Product', { id })`. If updating in place is intended, make the screen react to `route.params.id` changes (effects keyed on the id, or a query keyed on it). And guard against double taps where a push is expensive, for example by ignoring presses during a transition.

## Problem solving

### Problem 1: Design the navigation tree for a ride-hailing app

Requirements: a sign-in flow; three tabs (Ride, Trips, Account); trip details reachable from Trips and from a push notification; a full-screen ride-in-progress screen that must cover tabs; a payment methods modal reachable from Ride and Account; deep links to trip details. Describe the tree and the key decisions.

#### Solution

```mermaid
flowchart TB
  R["Root native stack"] --> A["SignedOut group: Welcome, SignIn, VerifyCode"]
  R --> B["SignedIn group"]
  B --> T["Tabs screen"]
  T --> T1["Ride: map home"]
  T --> T2["Trips stack: TripList"]
  T --> T3["Account stack: Profile, Settings"]
  B --> D["TripDetails, pushed on root"]
  B --> P["RideInProgress, fullScreenModal"]
  B --> M["PaymentMethods, modal"]
```

Decisions:

- **One root native stack** with two groups selected by auth state (`groups` with `if: useIsSignedIn` in the static API, or conditional screens in the dynamic API). Sign-in and sign-out swap the groups; no manual `navigate` after sign-in.
- **Tabs as the first signed-in screen.** Trip details are pushed on the **root** stack, so they cover the tab bar and the same screen serves Trips and notifications with one route and one deep link (`trips/:tripId`).
- **Stacks inside Trips and Account** only for screens that belong to the tab and should keep the tab bar.
- **RideInProgress** as `fullScreenModal` on the root, so nothing else is reachable while a ride is active, with `usePreventRemove` to stop accidental dismissal.
- **PaymentMethods** as a `modal` route on the root, reachable from anywhere, with a typed param saying where it was opened from so it can `popTo` correctly.
- Native bottom tabs if the design allows the system look; otherwise the JS tab bar.
- Typed helpers (`openTrip(tripId)`) used by features and the notification handler, so the tree can change without touching every caller.

### Problem 2: Fix the stale title and the remount

```tsx
const Stack = createNativeStackNavigator<RootStackParamList>();

export function AppNavigator({ user }: { user: User }) {
  return (
    <Stack.Navigator>
      <Stack.Screen name="Profile" component={() => <ProfileScreen user={user} />} />
    </Stack.Navigator>
  );
}

function ProfileScreen({ user }: { user: User }) {
  const navigation = useNavigation();
  useEffect(() => {
    navigation.setOptions({ title: user.name });
  }, []);
  return <ProfileView user={user} />;
}
```

When the user edits their name, the title does not update, and the profile screen loses its scroll position whenever `AppNavigator` re-renders. Explain and fix.

#### Solution

The inline arrow passed to `component` is a new component type on every render of `AppNavigator`, so React unmounts and remounts `ProfileScreen` each time, losing scroll position and state. The title effect has an empty dependency array, so it captures the first `user.name` and never updates (on the remount it happens to re-run, which hides the bug sometimes). Passing the user object through props also bypasses params and the data layer.

```tsx
import { useLayoutEffect } from 'react';
import { useNavigation } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

type RootStackParamList = { Profile: undefined };

const Stack = createNativeStackNavigator<RootStackParamList>();

export function AppNavigator() {
  return (
    <Stack.Navigator>
      {/* A stable, module-level component: no remounts. */}
      <Stack.Screen name="Profile" component={ProfileScreen} />
    </Stack.Navigator>
  );
}

function ProfileScreen() {
  const navigation = useNavigation();
  const user = useCurrentUser();          // read from the store or server cache

  // Layout effect: the header updates before paint, and whenever the name changes.
  useLayoutEffect(() => {
    navigation.setOptions({ title: user.name });
  }, [navigation, user.name]);

  return <ProfileView user={user} />;
}
```

If the screen genuinely needs props from the navigator, use the `children` render prop (`<Stack.Screen name="Profile">{() => <ProfileScreen />}</Stack.Screen>`), which does not create a new component type, but reading from a store or context is usually cleaner.

### Problem 3: A typed navigation helper layer

Write a small module that features use instead of calling `navigation.navigate` directly, so the navigation tree can be restructured without touching features.

#### Solution

```tsx
import { createNavigationContainerRef, StackActions } from '@react-navigation/native';
import type { RootStackParamList } from './types';

// The container must receive this ref: <NavigationContainer ref={navigationRef}>.
export const navigationRef = createNavigationContainerRef<RootStackParamList>();

function whenReady(run: () => void) {
  if (navigationRef.isReady()) run();
  // Not ready yet (app still starting): callers such as push handlers should
  // queue the intent; see the deep links topic for a pending-link queue.
}

export const routes = {
  openTrip(tripId: string) {
    whenReady(() => navigationRef.navigate('TripDetails', { tripId }));
  },
  openPaymentMethods(source: 'ride' | 'account') {
    whenReady(() => navigationRef.navigate('PaymentMethods', { source }));
  },
  finishCheckout(orderId: string) {
    // Replace so back does not return to the payment form.
    whenReady(() => navigationRef.dispatch(StackActions.replace('OrderConfirmation', { orderId })));
  },
};
```

Features call `routes.openTrip(id)`. If trip details later move into the Trips tab's stack, only this module changes (to `navigate('Tabs', { screen: 'Trips', params: { screen: 'TripDetails', params: { tripId } } })`). It also gives one place to add analytics, guards and logging. Navigating from outside React components is covered in more depth in the deep links topic.

## Recap

- React Navigation 7 is stable; version 8 is in pre-release (React Native 0.86+, native tabs by default, better static types, `inactiveBehavior`). Expo Router forks its core since SDK 56.
- Navigation state is a serialisable tree; routers are pure reducers over actions that bubble up to parent navigators.
- Prefer the native stack (`UINavigationController` and Fragments via `react-native-screens`); the JS stack only for custom transitions.
- Screens in a stack stay mounted: mount is not focus. Use `useFocusEffect`, `useIsFocused`, focus and blur events; guard exits with `usePreventRemove`.
- Version 7: `navigate` no longer goes back (use `popTo`), nested navigation needs the parent name, `preload` exists.
- Params are small, serialisable ids; never objects or callbacks. Set header options in `useLayoutEffect`.
- Static API: config objects, inferred types with `StaticParamList` and `StaticScreenProps`, auto linking, `groups` with `if` for auth. Dynamic API: JSX, hand-written param lists, `CompositeScreenProps`.
- Keep nesting shallow, define screens at module level, and route cross-feature navigation through typed helpers.
