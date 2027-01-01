---
title: Reanimated & Worklets
summary: How Reanimated 4 runs animation logic as worklets on a separate UI runtime, how shared values and mappers reach the screen through Fabric, the scheduleOnRN and scheduleOnUI threading APIs, CSS animations and transitions, and layout and shared element transitions.
level: senior
tags: [react-native, reanimated, worklets, shared-values, css-animations, layout-animations, shared-element-transitions, ui-thread]
checked: 2026-12-23
---

## Overview

The download bar grows smoothly to the end, while the number beside it stays at 0%. Both read the same value. When somebody opens the row's menu, the number suddenly jumps to 64% and stops there.

```tsx
const progress = useSharedValue(0); // updated during the download
const bar = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));

return (
  <View>
    <Animated.View style={[styles.bar, bar]} />
    <Text>{Math.round(progress.value * 100)}%</Text>
  </View>
);
```

Changing a shared value never renders the component. The bar moves because its style function runs again on the UI thread. The number is computed only when React renders, and the menu happened to cause a render.

Reanimated (by Software Mansion) has one core idea: **run the per-frame animation code on the UI thread, in JavaScript**. A Babel plugin extracts small functions called **worklets**, and they execute in a second JavaScript runtime on the UI thread. Values that both sides need are held in **shared values**. A busy JS thread therefore does not drop animation frames, and gesture-driven animation responds in the same frame as the touch.

Reanimated 4 (first stable in 2025, **4.9.0 is the newest release in December 2026, and Expo SDK 59 beta bundles 4.8.1**) made three changes that interviewers expect you to know:

- It supports **only the New Architecture** (Fabric).
- Worklets moved into their own package, **`react-native-worklets`** (0.14.x pairs with Reanimated 4.8, 0.15.x with 4.9), with the Babel plugin `react-native-worklets/plugin`. `runOnJS` became **`scheduleOnRN`**, `runOnUI` became **`scheduleOnUI`**, `executeOnUIRuntimeSync` became **`runOnUISync`**. The old names are deprecated.
- It added **CSS animations and transitions**, which need no shared values or worklets.

Since then, Reanimated 4.8 turned **shared element transitions** on by default, and React Native 0.89 turned on the core **Shared Animation Backend** that Reanimated can opt into. Reanimated 4.8 and 4.9 support React Native 0.87 to 0.89. Gestures are covered in the Gesture Handler and Interactive UI topic.

## How it works under the hood

### Two runtimes, two threads

```mermaid
flowchart LR
  subgraph JST["JS thread"]
    RN["RN runtime: React, your app code"]
  end
  subgraph UIT["UI thread"]
    UI["UI runtime: worklets, mappers, animations"]
    V["Native views via Fabric"]
  end
  SV["Shared values in C++"]
  RN -->|"scheduleOnUI"| UI
  UI -->|"scheduleOnRN"| RN
  RN <--> SV
  UI <--> SV
  UI --> V
```

- The **RN runtime** is the normal Hermes runtime on the JS thread. React, your components, hooks, state libraries and network code live here.
- The **UI runtime** is a separate, smaller Hermes runtime created by `react-native-worklets` and run on the UI (main) thread. It has no React, no `fetch`, none of your modules. It only has the worklets you send to it and the globals Reanimated installs.
- **Worker runtimes** can be created with `createWorkletRuntime` and run worklets on their own threads.

The two main runtimes do not share a heap. Anything that crosses between them is either **copied** (serialised) or lives in C++ and is reachable from both (shared values, other shareable objects). This is the single most important fact for answering "why does my worklet not see my change" questions.

### What a worklet is and what the Babel plugin does

A worklet is a JavaScript function that can run on another runtime. You mark it with a `'worklet'` directive, or it is marked automatically when you pass it to Reanimated APIs (`useAnimatedStyle`, `useDerivedValue`, `useAnimatedReaction`, `useAnimatedScrollHandler`, animation callbacks) and to Gesture Handler gesture configs.

At build time, `react-native-worklets/plugin` rewrites each worklet into:

- the function's **source code** (as a string, or in newer setups a reference into the bundle) so the other runtime can evaluate it,
- a **closure object** listing the variables it captured from the outer scope,
- a hash for caching and debugging information.

At runtime, when a worklet is sent to the UI runtime, its captured variables are **serialised** into that runtime: numbers, strings, booleans and plain objects and arrays are copied; shared values are passed by reference to their C++ storage; other worklets are passed recursively; regular (non-worklet) functions are passed as **remote functions** that can only be called back on the RN runtime through `scheduleOnRN`.

> [!TRAP]
> A captured object is a **copy** taken when the worklet is created or scheduled. Mutating that object on the JS side later does not change what the worklet sees, and mutating it inside the worklet does not change the JS object. Shared values are the way to share changing state.

### Shared values

`useSharedValue(initial)` creates a mutable container whose storage is in C++ and is reachable from both runtimes.

- On the **UI runtime**, reads and writes are synchronous and cheap. Assigning to `.value` inside a worklet marks dependents (mappers) dirty for the next frame.
- On the **RN runtime**, writing `sv.value = 10` (or `sv.set(10)`) schedules the update on the UI runtime. Reading `sv.value` returns the current state. Since Reanimated 4.7, shared values are always backed by a synchronizable state, which removed most of the synchronous calls into the UI thread that reads used to make; reading on the JS side is still something to do in event handlers, not in render.
- Assigning an **animation object** (`sv.value = withSpring(1)`) does not set the value: it starts an animation on the UI runtime that writes a new value each frame.
- **`.get()` and `.set()`** are equivalent to reading and assigning `.value`. They exist for the **React Compiler**, which assumes objects returned from hooks are not mutated through property assignment. Use them in components compiled by the React Compiler (covered in the Memoization and the React Compiler topic).

Changing a shared value **never re-renders a React component**. That is the point: per-frame values stay out of React.

### Mappers: how `useAnimatedStyle` updates a view

`useAnimatedStyle(updater)` registers a **mapper** on the UI runtime: the updater worklet, the shared values it reads (collected automatically by the plugin), and the view it is attached to. On every frame where one of those inputs changed, the UI runtime:

1. Runs all running animations, which write new values into their shared values.
2. Runs the mappers whose inputs changed, in dependency order (`useDerivedValue` mappers before the style mappers that read them).
3. Collects the resulting props per view and applies them.

```mermaid
sequenceDiagram
  participant G as Gesture or JS event
  participant SV as Shared value
  participant M as Mapper on UI runtime
  participant F as Fabric
  participant V as Native view
  G->>SV: write value or start animation
  loop each frame while dirty
    SV->>M: inputs changed
    M->>M: run updater worklet
    M->>F: animated props for view
    F->>V: apply directly or via commit
  end
```

Since Reanimated 4.8, mappers only run when there is work to do, so an idle screen with many animated components costs nothing per frame.

### How animated props reach Fabric

This is where the senior questions live. In Fabric, the source of truth for layout is the immutable C++ **shadow tree**. Reanimated has two ways to get a prop onto the screen:

- **Through the shadow tree.** Reanimated clones the affected shadow nodes with the new props and commits the tree, so Yoga lays out and Fabric mounts the change. This is required for **layout props** (width, height, margin, flex, position) and is the default for all props. A **commit hook** reapplies Reanimated's latest values whenever React commits, so a React re-render does not throw them away. Since 4.3 the hook only runs for React commits by default (`USE_COMMIT_HOOK_ONLY_FOR_REACT_COMMITS`), and settled animated styles are periodically synced back to React with a render (`FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS`) to reduce shadow node cloning.
- **Synchronously on the platform view**, skipping the commit, for non-layout props such as `opacity`, `transform` and `backgroundColor`. This is behind the static flags `IOS_SYNCHRONOUSLY_UPDATE_UI_PROPS` and `ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS` (both still off by default in 4.9), because it has side effects, for example on touch handling for `Pressable` inside animated views.

React Native's **Shared Animation Backend** (on by default for Animated in 0.89) implements exactly this split in core. Reanimated 4.8 and 4.9 can use it through the experimental `USE_ANIMATION_BACKEND` static flag, which requires React Native's backend to be on and `FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS` to be set to `false`. Expect this to become the default path in a future Reanimated release; today a senior answer says "available, experimental, off by default".

Static feature flags live in your app's `package.json` and need a native rebuild, so they do not work in Expo Go:

```json
{
  "reanimated": {
    "staticFeatureFlags": {
      "IOS_SYNCHRONOUSLY_UPDATE_UI_PROPS": true,
      "ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS": true
    }
  }
}
```

> [!SENIOR]
> Animating layout props in Reanimated means a shadow tree commit and a Yoga pass per frame for that subtree. It runs on the UI thread, so the JS thread is not involved, but on low-end Android a 300 ms height animation on a complex card can still cost more than the frame budget. Prefer transforms and opacity for anything large or frequent, keep layout animations to small subtrees, and measure with the Frames track in the DevTools Performance panel or the Android GPU rendering profile.

### Animations are objects that run on the UI runtime

`withTiming`, `withSpring`, `withDecay`, `withRepeat`, `withSequence`, `withDelay` and `withClamp` return **animation objects**. Assigning one to a shared value hands it to the UI runtime, which advances it each frame from the current value. Key behaviours:

- **Interruption is free.** Assigning a new animation replaces the running one and starts from the current value, so a card dragged and released mid-animation never jumps. `withSpring` also keeps the **velocity** of the spring it replaces, but only if it already points towards the new target.
- **Callbacks run on the UI runtime**: `withTiming(1, config, (finished) => { ... })`. To call React state setters or navigation from there, use `scheduleOnRN`.
- **Defaults**: `withTiming` runs for 300 ms with an `inOut(quad)` curve. In Reanimated 4 the default spring is the "gentle" preset, rest detection uses a single `energyThreshold`, and a spring's `duration` became **perceptual**: the spring actually settles in about 1.5 times that value. Presets such as `SnappySpringConfig`, `WigglySpringConfig` and `Reanimated3DefaultSpringConfig` (to keep the old feel) are exported.
- **Reduce motion**: every animation accepts `reduceMotion` (`ReduceMotion.System` by default, `Always`, `Never`). `ReducedMotionConfig` sets it for the whole app, wherever you render it, and `useReducedMotion()` reads the setting.
- `cancelAnimation(sv)` stops an animation and leaves the value where it is.

### Threading APIs in Reanimated 4

All of these come from `react-native-worklets` (Reanimated re-exports some old names for compatibility):

| API | From | To | Sync? | Replaces |
| --- | --- | --- | --- | --- |
| `scheduleOnUI(fn, ...args)` | RN runtime | UI runtime | No, scheduled for the next UI frame batch | `runOnUI(fn)(...args)` |
| `runOnUISync(fn, ...args)` | RN runtime | UI runtime | Yes, blocks JS until it returns | `executeOnUIRuntimeSync` |
| `runOnUIAsync(fn, ...args)` | RN runtime | UI runtime | Returns a promise | new |
| `scheduleOnRN(fn, ...args)` | Any runtime | RN runtime | No | `runOnJS(fn)(...args)` |
| `runOnRNSync(fn, ...args)` | Any runtime | RN runtime | Yes | new, needs Bundle Mode |
| `createWorkletRuntime(config)` | RN runtime | new runtime | n/a | moved from Reanimated |
| `scheduleOnRuntime(rt, fn, ...args)` | Any | a worker runtime | No | `runOnRuntime` |

The signature change matters in code review: arguments are now passed **in the same call** (`scheduleOnRN(setCount, 5)`) instead of through a returned function (`runOnJS(setCount)(5)`).

### CSS animations and transitions

Reanimated 4 added an API modelled on CSS, written directly in the `style` of an animated component, with **no shared values and no worklets**. It is implemented natively, so these animations run on the UI thread without executing JavaScript per frame.

- **Animations** use `animationName` with a keyframes object (inline, or created once with `css.keyframes`), plus `animationDuration`, `animationDelay`, `animationIterationCount`, `animationDirection`, `animationFillMode`, `animationPlayState` and `animationTimingFunction` (named curves, `cubicBezier()`, `steps()`, `linear()`).
- **Transitions** use `transitionProperty`, `transitionDuration`, `transitionTimingFunction`, `transitionDelay` and `transitionBehavior`. When a listed style property changes **between renders**, the change animates. Discrete properties such as `flexDirection` switch instantly.

Two consequences interviewers like: CSS transitions are triggered by **React re-renders**, so changing a shared value does not trigger them; and they are the cheapest way to animate state-driven UI (a toggle, a selected tab, a skeleton shimmer). Later 4.x releases extended them: pseudo-selector states (4.5), animated gradients via `backgroundImage` (4.7 and 4.8), SVG props, and experimental flags that route some iOS transitions to Core Animation (`IOS_CSS_CORE_ANIMATION`) and Android transitions to platform animators.

| Use | Pick |
| --- | --- |
| State changes, toggles, looping decorative motion | CSS transitions and animations |
| Gesture-driven, scroll-driven, per-frame logic, interruption with velocity | Shared values and worklets |
| Mount, unmount and reorder | Layout animations |
| Element moving between screens | Shared element transitions |

### Layout animations

Every `Animated.*` component accepts three props:

- `entering`: runs when the component mounts (`FadeIn`, `SlideInRight`, `ZoomIn`, a `Keyframe`, or a custom worklet).
- `exiting`: runs when it unmounts. Reanimated keeps the native view on screen until the exit animation finishes, even though React has already removed it.
- `layout`: runs when its frame changes because of a layout change (`LinearTransition`, `FadingTransition`, `SequencedTransition`, `CurvedTransition`, `JumpingTransition`, `EntryExitTransition`).

Builders chain configuration: `FadeIn.duration(250).delay(50)`, `LinearTransition.springify().damping(18)`. `LayoutAnimationConfig` with `skipEntering` or `skipExiting` disables them for a subtree (useful on first render of a list), and `Animated.FlatList` has `itemLayoutAnimation` for reordering. Compared with core `LayoutAnimation`, these are **per component**, not per commit, so unrelated updates do not animate by accident.

### Shared element transitions

A view tagged with the same `sharedTransitionTag` on two screens animates from its position and size on the first screen to the second during navigation. History matters here because answers go stale:

- Reanimated 3 had an experimental version; Reanimated 4.2 to 4.7 shipped a rewritten one behind the `ENABLE_SHARED_ELEMENT_TRANSITIONS` flag.
- **Since 4.8.0 they are enabled by default**, need the matching `react-native-worklets`, and on Android need `react-native-screens` 4.28 or newer. The moving view is the real view, not a snapshot copy, so a playing video or a loaded image stays on screen. Transitions track their targets through native stacks, modals, sheets, back gestures, tabs and scrolled lists.
- Each screen is wrapped in `SharedTransitionBoundary` with `isActive` true for the focused screen (added in 4.5), so only matching elements inside active boundaries pair up.
- The default transition is a 500 ms timing animation of every property that differs (position, size, opacity, colours, borders, transforms, shadows). `sharedTransitionStyle` takes a `SharedTransition` builder for custom duration, easing, springs, `custom()` or `progressAnimation()`, and `fadeContent()` cross-fades children that differ between the two views.

> [!NOTE]
> **Coming from Flutter or iOS:** a shared value with `useAnimatedStyle` is close to an `AnimationController` driving an `AnimatedBuilder`, except the builder runs on the UI thread and never rebuilds the widget. CSS transitions map to Flutter's implicit animations (`AnimatedContainer`, `AnimatedOpacity`) and SwiftUI's `.animation(_:value:)`: change state, the framework animates. Layout animations resemble SwiftUI's `.transition()` and Flutter's `AnimatedList`. Shared element transitions are Flutter's `Hero` and SwiftUI's `matchedGeometryEffect` or the iOS 18 zoom navigation transition. The worklet model has no direct equivalent: it is as if a Dart closure could be shipped to the raster thread and run there each frame, with captured variables copied.

## Code examples

### Setup

```bash
npx expo install react-native-reanimated react-native-worklets
# Bare React Native: npm install both, then rebuild the native app (pod install on iOS).
```

```javascript
// babel.config.js (bare React Native). Expo's Babel preset adds the plugin automatically.
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    // Reanimated 4: the plugin lives in react-native-worklets and should be listed last.
    'react-native-worklets/plugin',
  ],
};
```

After changing the plugin, clear Metro's cache (`npx expo start -c` or `npx react-native start --reset-cache`), because stale transformed files are the most common "worklet not found" cause.

### Shared value, spring, and an animated style

```tsx
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

export function ToggleChip({ label }: { label: string }) {
  const progress = useSharedValue(0); // 0 = off, 1 = on

  // Auto-workletized: runs on the UI runtime whenever progress changes.
  const animatedStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.value, [0, 1], ['#e9ecef', '#4263eb']),
    transform: [{ scale: 0.95 + progress.value * 0.05 }],
  }));

  return (
    <Pressable
      // Handlers run on the JS thread; assigning an animation hands it to the UI runtime.
      onPress={() => {
        progress.value = withSpring(progress.value > 0.5 ? 0 : 1);
      }}
      accessibilityRole="switch"
    >
      <Animated.View style={[styles.chip, animatedStyle]}>
        <Text>{label}</Text>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16 },
});
```

> [!TIP]
> The `progress.value > 0.5` read happens on the JS thread inside an event handler, which is fine. Keeping your own boolean in React state for the "on" status is cleaner when other UI depends on it; the shared value is only the visual progress.

### Derived values, interpolation and a scroll handler

```tsx
import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
} from 'react-native-reanimated';

const HEADER = 200;

export function ParallaxScreen({ children }: { children: ReactNode }) {
  const scrollY = useSharedValue(0);

  // Runs on the UI thread for every scroll event; no JS thread involvement.
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.value = e.contentOffset.y;
  });

  // Derived values are recomputed before the style mappers that read them.
  const collapse = useDerivedValue(() =>
    interpolate(scrollY.value, [0, HEADER], [0, 1], Extrapolation.CLAMP),
  );

  const imageStyle = useAnimatedStyle(() => ({
    transform: [
      // Parallax: the image moves at half the scroll speed, and stretches on overscroll.
      { translateY: interpolate(scrollY.value, [-HEADER, 0, HEADER], [-HEADER / 2, 0, HEADER * 0.5]) },
      { scale: interpolate(scrollY.value, [-HEADER, 0], [2, 1], Extrapolation.CLAMP) },
    ],
  }));

  const titleStyle = useAnimatedStyle(() => ({ opacity: 1 - collapse.value }));

  return (
    <Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16}>
      <Animated.Image source={{ uri: 'https://example.com/cover.jpg' }} style={[styles.image, imageStyle]} />
      <Animated.Text style={[styles.title, titleStyle]}>Album</Animated.Text>
      {children}
    </Animated.ScrollView>
  );
}

const styles = StyleSheet.create({
  image: { height: HEADER, width: '100%' },
  title: { fontSize: 28, fontWeight: '700', padding: 16 },
});
```

### Calling back into React: `scheduleOnRN` and `useAnimatedReaction`

```tsx
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

const THRESHOLD = 120;

export function useThresholdHaptic(offset: SharedValue<number>) {
  // Both functions run every time offset changes, so compare with the previous result.
  useAnimatedReaction(
    () => offset.value > THRESHOLD,
    (crossed, previous) => {
      if (crossed && previous === false) {
        // Haptics is a native module call from the RN runtime: hop back to JS.
        scheduleOnRN(Haptics.impactAsync, Haptics.ImpactFeedbackStyle.Medium);
      }
    },
  );
}

export function SaveBanner() {
  const [visible, setVisible] = useState(true);
  const opacity = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));

  const dismiss = () => {
    opacity.value = withTiming(0, { duration: 200 }, (finished) => {
      // This callback is a worklet on the UI runtime.
      if (finished) scheduleOnRN(setVisible, false); // React state lives on the RN runtime
    });
  };

  if (!visible) return null;
  return <Animated.View style={style} onTouchEnd={dismiss} />;
}
```

### CSS animation and CSS transition

```tsx
import { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { css } from 'react-native-reanimated';

// Created once at module scope; reused by every instance.
const shimmer = css.keyframes({
  from: { opacity: 0.4 },
  to: { opacity: 1 },
});

export function SkeletonLine() {
  return (
    <Animated.View
      style={[
        styles.line,
        {
          animationName: shimmer,
          animationDuration: '900ms',
          animationIterationCount: 'infinite',
          animationDirection: 'alternate',
          animationTimingFunction: 'ease-in-out',
        },
      ]}
    />
  );
}

export function ExpandableCard() {
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen((o) => !o)}>
      <Animated.View
        style={{
          // Plain React state drives the values; the transition animates the change.
          height: open ? 220 : 96,
          backgroundColor: open ? '#d0ebff' : '#f1f3f5',
          transitionProperty: ['height', 'backgroundColor'],
          transitionDuration: 250,
          transitionTimingFunction: 'ease-out',
        }}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: { height: 12, borderRadius: 6, backgroundColor: '#dee2e6', marginVertical: 6 },
});
```

### Layout animations for a list

```tsx
import { Pressable, Text } from 'react-native';
import Animated, { FadeInDown, FadeOut, LayoutAnimationConfig, LinearTransition } from 'react-native-reanimated';

type Todo = { id: string; title: string };

export function TodoList({ todos, onRemove }: { todos: Todo[]; onRemove: (id: string) => void }) {
  return (
    // Do not animate the items that are already there on the first render.
    <LayoutAnimationConfig skipEntering>
      {todos.map((t, i) => (
        <Animated.View
          key={t.id} // stable keys are essential: exit and layout animations follow identity
          entering={FadeInDown.duration(220).delay(i * 30)}
          exiting={FadeOut.duration(150)}
          layout={LinearTransition.springify().damping(18)}
        >
          <Pressable onPress={() => onRemove(t.id)}>
            <Text>{t.title}</Text>
          </Pressable>
        </Animated.View>
      ))}
    </LayoutAnimationConfig>
  );
}
```

### A shared element transition with a native stack (Reanimated 4.8+)

```tsx
import { useIsFocused } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { Pressable } from 'react-native';
import Animated, { SharedTransition, SharedTransitionBoundary } from 'react-native-reanimated';

type Params = { Gallery: undefined; Photo: { id: string; uri: string } };
const Stack = createNativeStackNavigator<Params>();

// Optional: spring instead of the default 500 ms timing, and cross-fade differing children.
const photoTransition = SharedTransition.springify().fadeContent();

function Gallery({ navigation }: NativeStackScreenProps<Params, 'Gallery'>) {
  const isFocused = useIsFocused();
  const photo = { id: '42', uri: 'https://example.com/42.jpg' };
  return (
    <SharedTransitionBoundary isActive={isFocused}>
      <Pressable onPress={() => navigation.navigate('Photo', photo)}>
        <Animated.Image
          source={{ uri: photo.uri }}
          style={{ width: 120, height: 120, borderRadius: 12 }}
          sharedTransitionTag={`photo-${photo.id}`} // same tag on both screens
          sharedTransitionStyle={photoTransition}
        />
      </Pressable>
    </SharedTransitionBoundary>
  );
}

function Photo({ route }: NativeStackScreenProps<Params, 'Photo'>) {
  const isFocused = useIsFocused();
  return (
    <SharedTransitionBoundary isActive={isFocused}>
      <Animated.Image
        source={{ uri: route.params.uri }}
        style={{ width: '100%', aspectRatio: 1 }}
        sharedTransitionTag={`photo-${route.params.id}`}
        sharedTransitionStyle={photoTransition}
      />
    </SharedTransitionBoundary>
  );
}

export function GalleryStack() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="Gallery" component={Gallery} />
      <Stack.Screen name="Photo" component={Photo} />
    </Stack.Navigator>
  );
}
```

> [!WARNING]
> Check the exact `SharedTransition` builder methods and the boundary setup against the Reanimated version you ship: this API was rewritten between 4.2 and 4.8, and older blog posts show the Reanimated 3 API. Tags must be unique per screen; two views with the same tag on one screen pair unpredictably.

### Heavy work on a worker runtime

```typescript
import { createWorkletRuntime, scheduleOnRN, scheduleOnRuntime } from 'react-native-worklets';

// One long-lived runtime, created at module scope, not per call.
const analytics = createWorkletRuntime({ name: 'analytics' });

export function summariseInBackground(samples: number[], onDone: (avg: number) => void) {
  scheduleOnRuntime(
    analytics,
    (data: number[]) => {
      'worklet';
      // Runs on the worker runtime's thread: no React, no fetch, no app modules.
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      scheduleOnRN(onDone, sum / data.length); // results go back as a copy
    },
    samples, // copied into the worker runtime
  );
}
```

This is useful for CPU-bound pure functions (parsing, sorting, image maths). Everything passed in and out is copied, so it only pays off when the computation is large compared with the data. Offloading strategies are compared in the Offloading Work, Worklets and Background Tasks topic.

### Code compatible with the React Compiler

```tsx
import { useEffect } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

export function Fader({ visible }: { visible: boolean }) {
  const opacity = useSharedValue(visible ? 1 : 0);

  // .set() and .get() instead of .value: no property mutation on a hook result,
  // so the React Compiler can memoize this component safely.
  useEffect(() => {
    opacity.set(withTiming(visible ? 1 : 0));
  }, [visible, opacity]);

  // Reads belong in worklets, effects and event handlers, never in the render body.
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return <Animated.View style={style} />;
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Calling a normal JS function inside a worklet.** `onFinish()` or `setState(x)` inside `useAnimatedStyle`, an animation callback or a gesture callback crashes with an error about calling a non-worklet function on the UI runtime. Use `scheduleOnRN(onFinish)` or `scheduleOnRN(setState, x)`, or mark the helper with `'worklet'` if it is pure.

> [!TRAP]
> **Reading `.value` during render.** `return <Text>{progress.value}</Text>` shows a stale number that never updates, because changing a shared value never re-renders. Display animated numbers with `useAnimatedProps` on a `TextInput`, or since 4.8 pass the shared value as a child of `Animated.Text`, or mirror a coarse value into React state with `useAnimatedReaction` plus `scheduleOnRN`.

> [!TRAP]
> **Mutating an object inside a shared value.** `pos.value.x = 10` does not notify mappers. Assign a new object (`pos.value = { ...pos.value, x: 10 }`), use `pos.modify((v) => { 'worklet'; v.x = 10; return v; })`, or better, use two numeric shared values.

> [!TRAP]
> **Expecting a CSS transition from a shared value.** CSS transitions fire on prop changes between renders. Putting a shared value in a transitioned style does nothing; use `useAnimatedStyle` for shared-value-driven motion.

> [!TRAP]
> **Static styles in `useAnimatedStyle`.** Returning `padding: 16` from the updater makes the mapper process it every frame and can override the static style. Keep static styles in `StyleSheet` and only animated keys in the updater.

> [!TRAP]
> **Using `runOnJS` in new code.** It still works but is deprecated in Reanimated 4. Reviewers expect `scheduleOnRN(fn, ...args)`, and the call shape differs: `runOnJS(fn)(a)` becomes `scheduleOnRN(fn, a)`.

> [!TRAP]
> **Spring timings after upgrading from 3.x.** A spring with `duration: 600` now settles in about 900 ms because `duration` is perceptual in 4.x, and default spring parameters changed. Divide old durations by 1.5 or use `Reanimated3DefaultSpringConfig`.

> [!WARNING]
> `useAnimatedGestureHandler` and `useWorkletCallback` were removed in Reanimated 4. Gesture code must use Gesture Handler's gesture API, and `useWorkletCallback(fn, deps)` becomes `useCallback` with a `'worklet'` directive inside the function. Old versions of popular libraries (for example bottom sheets) used them, so the Reanimated upgrade often forces library upgrades first.

> [!WARNING]
> Hundreds of simultaneously animated views (each with its own `useAnimatedStyle`) cost real UI-thread time, especially with layout props, and each commit clones shadow nodes. For particle effects, charts and large grids, draw with Skia (covered in the Gesture Handler and Interactive UI topic) instead of animating hundreds of views.

## Interview questions

### Q1. Why does Reanimated exist when React Native has Animated?

Animated's native driver serialises a fixed graph at start, which is great for fire-and-forget animations, but you cannot run arbitrary logic per frame on the UI thread. Anything conditional (snap to the nearest point, clamp with rubber banding, trigger a haptic at a threshold, combine two gestures) needs JavaScript, and on Animated that means the JS thread.

Reanimated runs arbitrary JavaScript on the UI thread as worklets. So per-frame logic, gesture handling and animation all happen in the same frame as the touch, independent of the JS thread. It also brings interruptible animations with velocity, layout animations, shared element transitions and the CSS-style API. The cost is a native dependency with tight React Native version coupling, a Babel plugin and a second runtime with its own memory.

### Q2. What exactly is a worklet?

A worklet is a JavaScript function that the `react-native-worklets` Babel plugin has prepared to run on another runtime. The plugin keeps the function's code in a form the other runtime can evaluate and records the variables it captures from the outer scope. At runtime, when the worklet is scheduled on the UI runtime, those captured variables are serialised: primitives and plain objects are copied, shared values are passed by reference to their C++ storage, nested worklets are converted the same way, and regular functions become remote functions that can only be invoked back on the RN runtime.

You mark a worklet with the `'worklet'` directive at the top of the function body, but callbacks passed directly to Reanimated hooks and to Gesture Handler gesture configs are workletized automatically. So are functions defined in the same file and passed by name. A function imported from another file, or wrapped in `useCallback`, needs the directive explicitly.

### Q3. Describe the runtimes involved and what can run where.

The RN runtime on the JS thread runs React and all app code. The UI runtime is a separate Hermes instance on the main thread that runs worklets: mappers from `useAnimatedStyle` and `useDerivedValue`, animation steps, scroll handlers and gesture callbacks. Worker runtimes created with `createWorkletRuntime` run worklets on their own threads.

They do not share a JavaScript heap. The UI runtime cannot see your modules, React, `fetch` or closures that were not captured into a worklet. Communication happens through shared values (C++ storage readable from both sides), through scheduling functions (`scheduleOnUI`, `scheduleOnRN`, `scheduleOnRuntime`) that copy arguments, and through synchronous calls (`runOnUISync`) that block the caller. Understanding that boundary explains most Reanimated bugs: stale captured values, crashes when calling non-worklet functions, and data that does not update.

### Q4. How do shared values work across the two runtimes?

A shared value's state lives in C++. On the UI runtime, reads and writes are direct and synchronous, and a write marks the mappers that depend on it as dirty for the next frame. On the RN runtime, writing schedules the update on the UI runtime, and reading returns the current state; since Reanimated 4.7 shared values are always backed by synchronizable state, which removed most of the blocking calls into the UI thread that reads used to cause.

Assigning an animation object does not store it as the value: it starts the animation on the UI runtime, which then writes a new number each frame. Writes never re-render React. In components compiled by the React Compiler you use `.get()` and `.set()` instead of `.value`, because the compiler assumes hook results are not mutated through property assignment.

### Q5. Walk me through what happens when `progress.value = withSpring(1)` is called from a button handler.

The handler runs on the JS thread. The assignment creates a spring animation object and schedules it onto the UI runtime. On the next frame, the UI runtime starts the spring from the shared value's current value and velocity. Every frame after that it advances the spring, writes the new value, and runs the mappers that read `progress`, for example the `useAnimatedStyle` updater on the chip. The mapper produces a style object; Reanimated applies it, through a shadow tree commit by default or directly on the view for non-layout props when the synchronous update flags are on. When the spring settles (energy below the threshold), the animation ends and its callback runs on the UI runtime with `finished: true`.

If the user taps again mid-flight, the new assignment replaces the running spring, starting from the current value and velocity, so there is no jump.

### Q6. What replaced `runOnJS` and `runOnUI` in Reanimated 4, and why does the change matter?

The threading functions moved to `react-native-worklets` and were renamed: `runOnJS` is now `scheduleOnRN`, `runOnUI` is `scheduleOnUI`, `executeOnUIRuntimeSync` is `runOnUISync`, and `runOnRuntime` is `scheduleOnRuntime`. The old names are deprecated but still exported.

The call shape changed too: arguments go in the same call, `scheduleOnRN(setCount, 5)` rather than `runOnJS(setCount)(5)`. The new names describe the behaviour honestly: "schedule" means asynchronous, the function runs later on the target runtime and you get no return value; "run ... Sync" means the caller blocks until the result comes back. In review I look for `runOnUISync` on hot paths, because blocking the JS thread on the UI thread (or the reverse with `runOnRNSync`, which needs Bundle Mode) can cost frames and, used carelessly, deadlock-like stalls.

### Q7. What is wrong with this code?

```tsx
function Slider({ onChange }: { onChange: (v: number) => void }) {
  const x = useSharedValue(0);
  const style = useAnimatedStyle(() => {
    onChange(x.value);
    return { transform: [{ translateX: x.value }] };
  });
  return <Animated.View style={style} />;
}
```

`onChange` is a regular function from the RN runtime, called directly inside a worklet on the UI runtime, so it crashes. Even if it were allowed, an animated style updater must be pure: it runs every frame the value changes and is not the place for side effects.

The fix is to move the side effect into `useAnimatedReaction` and hop to the RN runtime: `useAnimatedReaction(() => x.value, (v) => scheduleOnRN(onChange, v))`. If `onChange` updates React state, also throttle it (for example only report on gesture end, or round the value in the first function and hop only when it differs from `previous`, the second function's second argument), because scheduling a React update 120 times a second defeats the purpose of running the animation off the JS thread.

### Q8. What does this render, and how do you fix it?

```tsx
function Counter() {
  const count = useSharedValue(0);
  return (
    <Pressable onPress={() => { count.value += 1; }}>
      <Text>{count.value}</Text>
    </Pressable>
  );
}
```

It renders `0` forever. Pressing increments the shared value, but shared value changes never trigger a React render, so the `Text` keeps the value read during the first render. If something else re-renders the component, it would jump to the current count, which is even more confusing.

If the number is UI state, it should be `useState`. If it really is an animated number (a counter rolling up during an animation), use an animated text: since Reanimated 4.8 `Animated.Text` accepts shared values as children; on older versions the common pattern is `useAnimatedProps` writing `text` into a read-only `Animated` `TextInput`.

### Q9. How do mappers and `useDerivedValue` work, and why does the order matter?

`useAnimatedStyle`, `useAnimatedProps`, `useDerivedValue` and `useAnimatedReaction` all register mappers on the UI runtime: a worklet plus the list of shared values it reads, collected by the Babel plugin. Each frame, after animations have written new values, the runtime runs the mappers whose inputs changed. Derived values are themselves shared values, so a style that reads a derived value depends on the derived mapper; Reanimated sorts mappers so producers run before consumers within the same frame. That guarantees a style never sees a derived value from the previous frame.

Practically: put shared computations in `useDerivedValue` once instead of repeating them in several styles, keep updaters cheap, and know that since 4.8 mappers only run when there is work, so idle animated screens cost nothing.

### Q10. How does Reanimated apply animated styles in Fabric, and what is the commit hook for?

Fabric's source of truth is the immutable shadow tree. By default Reanimated applies an animated update by cloning the affected shadow nodes with new props and committing, so layout props get a Yoga pass and everything stays consistent. Because React also commits, and React's commit is built from the props React knows about, Reanimated installs a commit hook that reapplies its latest animated values to every React commit; otherwise a parent re-render would reset an animated view. Since 4.3 the hook only runs for React commits, and settled styles are periodically synced back to React to reduce node cloning.

For non-layout props, static flags let Reanimated update the platform view synchronously, skipping the commit, which is cheaper but has side effects on touch handling. React Native 0.89's Shared Animation Backend implements the same split in core; Reanimated can opt in with the experimental `USE_ANIMATION_BACKEND` flag. A senior answer names the trade-off: commits are correct but cost CPU per frame; direct updates are cheap but bypass the shadow tree.

### Q11. When would you use Reanimated's CSS animations and transitions instead of shared values?

When the animation is a function of React state rather than of a gesture or scroll position: a toggle, a selected tab indicator, an expanding card, a skeleton shimmer, a looping spinner. The CSS API is declarative, needs no shared values or worklets, runs natively on the UI thread, and is easy for engineers coming from the web to read and review.

I switch to shared values when the animation must follow a finger or a scroll offset, needs per-frame logic, must be interrupted with velocity, or must coordinate several values. The two coexist, so in a design system I typically implement simple state-driven components with CSS transitions and reserve worklets for interactive components. One trap: a CSS transition is triggered by a change between renders, so feeding it a shared value does nothing.

### Q12. What does this do when `expanded` toggles?

```tsx
const height = useSharedValue(100);
useEffect(() => { height.value = expanded ? 300 : 100; }, [expanded, height]);

<Animated.View style={{ height, transitionProperty: 'height', transitionDuration: 300 }} />
```

The height jumps instantly between 100 and 300; there is no transition. CSS transitions react to style changes between React renders, and here the style object always contains the same shared value reference, so from the transition's point of view nothing changed. The shared value update is applied directly, without animation, because nothing animated it.

Either drive the transition with state, `style={{ height: expanded ? 300 : 100, transitionProperty: 'height', transitionDuration: 300 }}`, or stay with shared values and animate them: `height.value = withTiming(expanded ? 300 : 100)` with a `useAnimatedStyle`. Do not mix the two models on one property.

### Q13. How do layout animations work, especially exiting animations?

`entering`, `exiting` and `layout` props are animation builders attached to an animated component. When Fabric mounts the component, Reanimated runs the entering animation from the configured start values. When the component's frame changes, the layout animation interpolates from the old frame to the new one. When React removes the component, Reanimated intercepts the delete mutation and keeps the native view on screen, detached from React, until the exiting animation finishes, then removes it.

Because they are per component, unrelated updates do not animate, unlike core `LayoutAnimation`. The things that break them in practice are unstable keys (React sees a remove plus an add instead of a move, so you get exit and enter instead of a layout transition), entering animations firing for every item on first render (wrap in `LayoutAnimationConfig skipEntering`), and virtualised lists recycling cells, where you should use `Animated.FlatList` with `itemLayoutAnimation` and accept some limits.

### Q14. How do shared element transitions work in Reanimated 4.8, and what do you need for them?

You put the same `sharedTransitionTag` on an animated component on two screens and wrap each screen in `SharedTransitionBoundary` with `isActive` set for the focused screen. When navigation goes from one screen to the other, Reanimated pairs the tagged views in active boundaries and animates every differing property (position, size, colours, borders, transforms, shadows) from the source to the target; by default with a 500 ms timing. What moves is the real view from the screen you leave, not a snapshot, so media keeps playing; the view on the new screen stays hidden until the animation ends. `sharedTransitionStyle` customises it with a `SharedTransition` builder, and `fadeContent()` cross-fades children that differ.

Requirements: Reanimated 4.8 or newer, where it is enabled by default (4.2 to 4.7 had it behind the `ENABLE_SHARED_ELEMENT_TRANSITIONS` flag), the matching `react-native-worklets`, and on Android `react-native-screens` 4.28 or newer. It works through native stacks, modals, sheets, back gestures and tabs. I would still check it on the oldest devices we support and have a plain cross-fade fallback behind a flag for the first release.

### Q15. How would you use the React Compiler with Reanimated?

The React Compiler memoizes components and hooks automatically and assumes React's rules: props, state and hook return values are treated as immutable. Assigning `sv.value = 1` is a property mutation on a hook result, which the compiler may treat as a rules violation or optimise incorrectly. Reanimated provides `get()` and `set()` (`sv.set(withSpring(1))`, `sv.get()` inside worklets) so the code stays within the rules.

In a codebase adopting the compiler, I would add a lint rule that prefers `get`/`set`, migrate files as the compiler is enabled per directory, and keep shared value reads out of render, which was already a bug before the compiler.

### Q16. When would you create a worker runtime, and what are its limits?

When I have a CPU-bound, pure computation that would block the JS thread for more than a frame or two: parsing a large payload into a compact structure, filtering tens of thousands of points for a map, image maths. `createWorkletRuntime` gives a separate runtime on its own thread, and `scheduleOnRuntime` sends a worklet with its arguments there; results come back with `scheduleOnRN`.

The limits: the runtime has none of your app's modules, React or most React Native APIs; everything crossing the boundary is copied, so the computation must be large relative to the data or copying dominates; and each runtime costs memory, so you create a few long-lived ones, not one per task. For heavier needs, a native TurboModule using native threads is often clearer. The trade-offs are compared in the Offloading Work, Worklets and Background Tasks topic.

### Q17. You are upgrading a large app from Reanimated 3 to 4. How do you plan it?

First the prerequisites: the app must be on the New Architecture, and React Native must be in Reanimated's supported window (4.8 and 4.9 support 0.87 to 0.89). Then inventory: search for `useAnimatedGestureHandler` and `useWorkletCallback` (removed), `runOnJS`, `runOnUI` and `executeOnUIRuntimeSync` (deprecated), `withSpring` with `duration` or rest thresholds (behaviour changed), `combineTransition` (removed), and third-party libraries that depend on removed APIs; those libraries usually need upgrading first.

The mechanical steps are installing `react-native-worklets`, switching the Babel plugin to `react-native-worklets/plugin`, clearing caches and rebuilding. I would do it on a branch with a codemod for the threading renames, keep `Reanimated3DefaultSpringConfig` where design signed off on the old feel, and run a visual pass with the design team on the top animated flows on a low-end Android and an older iPhone. Rollout is a native release, not an OTA update, since native code changes.

### Q18. Your Reanimated screen drops UI frames on low-end Android. How do you investigate?

I separate JS frames from UI frames first (the DevTools Performance panel's Frames track in 0.89, or the perf monitor): Reanimated moves work to the UI thread, so UI frame drops mean the UI thread itself is saturated. Then I look for the usual causes: many views each with its own `useAnimatedStyle` (cost per mapper and per commit), animated layout props causing a Yoga pass per frame, heavy work inside updaters (string building, large interpolations), scroll handlers doing more than writing a value, and expensive views being animated (large shadows, blur, big images without resizing).

Fixes in order: animate transforms and opacity instead of layout; merge mappers with `useDerivedValue`; reduce the number of animated views (animate a container, not every child); try the synchronous UI props flags for non-layout props after testing touch behaviour; and for hundreds of moving elements, draw them in one Skia canvas.

### Q19. How do you test components that use Reanimated?

Reanimated ships Jest support. Animations do not run on a real UI thread in Jest, so you mock time with Jest's fake timers: call `jest.useFakeTimers()`, advance with `jest.advanceTimersByTime(250)`, then check the style with `toHaveAnimatedStyle` (added by `setUpTests()`) or read it with `getAnimatedStyle`. The older helpers `withReanimatedTimer` and `advanceAnimationByTime` only wrap those timers and are deprecated. Since 4.8, the Jest mocks of `useSharedValue`, `useDerivedValue` and the scroll offset hooks behave like the real hooks, which makes component tests more trustworthy.

What I test in unit and component tests is logic: that the right animation starts, that the end callback triggers the state change, that reduce motion skips decorative animations. Visual smoothness is verified on devices with end-to-end tests and manual checks, because no Jest test can tell you whether a frame was dropped. Testing strategy in general is covered in the Testing section.

### Q20. Map Reanimated's concepts to Flutter for a Flutter engineer.

A shared value plus `withTiming` or `withSpring` is an `AnimationController` with a curve or a spring simulation; assigning a new animation is like calling `animateTo` or `animateWith`, and like Flutter it continues from the current value. `useAnimatedStyle` is closest to an `AnimatedBuilder` that only touches render properties, except that it runs on the UI thread and never rebuilds a widget. CSS transitions are Flutter's implicit animations (`AnimatedContainer`). Layout animations are like `AnimatedList` and `AnimatedSwitcher`; shared element transitions are `Hero`.

The big difference is threading. In Flutter, animation ticks are driven by the `Ticker` on the UI isolate and the build, layout and paint all happen there, with raster on another thread; a busy UI isolate stutters animations. In React Native with Reanimated, the animation logic runs on the platform main thread in its own runtime, separate from the JS thread where React runs, so a busy React tree does not stop a gesture-driven animation.

### Q21. Your team debates "everything in Reanimated" versus "Animated where possible". What is your position?

I standardise on Reanimated plus Gesture Handler for anything interactive, and allow core Animated for trivial, isolated fades in leaf components and in code we do not plan to touch. The reasoning: one mental model and one set of review rules for interactive work, interruptible animations with velocity everywhere, layout and shared element transitions available, and the CSS API covering most simple state-driven motion without worklets.

The costs I put on the table: Reanimated is a native dependency with a narrow React Native support window, so it is on the critical path of every upgrade; its Babel plugin and second runtime add build and memory overhead; and contributors need to learn the worklet boundary. I mitigate with a short internal guide, lint rules (no `runOnJS`, no `.value` in render, `get`/`set` with the compiler), and an owner who tracks Reanimated releases alongside React Native releases.

## Problem solving

### Problem 1: A like button with a burst and a haptic

Build a heart button: tapping it toggles `liked` (React state), scales the heart down to 0.8 and springs it to 1.2 then 1, and fires a haptic exactly once per like (not on unlike). The animation must stay smooth while the JS thread is busy.

#### Solution

```tsx
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

export function LikeButton({ onToggle }: { onToggle: (liked: boolean) => void }) {
  const [liked, setLiked] = useState(false);
  const scale = useSharedValue(1);

  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));

  const press = () => {
    const next = !liked;
    setLiked(next); // React owns the "is it liked" truth
    onToggle(next);
    if (!next) {
      scale.set(withTiming(1, { duration: 120 }));
      return;
    }
    // The whole sequence runs on the UI runtime once scheduled.
    scale.set(
      withSequence(
        withTiming(0.8, { duration: 80 }),
        withSpring(1.2, { reduceMotion: ReduceMotion.System }),
        withSpring(1, {}, (finished) => {
          // Worklet callback: hop to JS for the native haptics module.
          if (finished) scheduleOnRN(Haptics.notificationAsync, Haptics.NotificationFeedbackType.Success);
        }),
      ),
    );
  };

  return (
    <Pressable onPress={press} accessibilityRole="button" accessibilityState={{ selected: liked }}>
      <Animated.View style={style}>
        <Text style={{ fontSize: 32 }}>{liked ? 'Liked' : 'Like'}</Text>
      </Animated.View>
    </Pressable>
  );
}
```

Discussion points: the haptic only fires on a completed like (`finished` is false if the user taps again mid-animation, which is arguably correct: no haptic for a like that was immediately undone); `get`/`set` keep it compiler friendly; React state, not the shared value, is the source of truth for `liked`. The callback runs only when both springs have settled, about 1.8 seconds after the tap with the default spring, so a variant fires the haptic at the start of the sequence for instant feedback; discuss which the designers want.

### Problem 2: A snapping carousel indicator

A horizontal paged `ScrollView` shows five cards of width `W`. Under it, a dot indicator must show a pill that slides and stretches smoothly with the scroll position (not jump on page change), on the UI thread. Write the indicator.

#### Solution

```tsx
import type { ReactNode } from 'react';
import { View } from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';

const DOT = 8;
const GAP = 8;

function Dot({ index, position }: { index: number; position: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    // distance is 0 when this page is centred, 1 when a full page away.
    const distance = Math.abs(position.value - index);
    return {
      width: interpolate(distance, [0, 1], [DOT * 3, DOT], Extrapolation.CLAMP),
      opacity: interpolate(distance, [0, 1], [1, 0.35], Extrapolation.CLAMP),
    };
  });
  return <Animated.View style={[{ height: DOT, borderRadius: DOT / 2, backgroundColor: '#333', marginHorizontal: GAP / 2 }, style]} />;
}

export function Carousel({ cards, W }: { cards: ReactNode[]; W: number }) {
  const position = useSharedValue(0); // fractional page index

  const onScroll = useAnimatedScrollHandler((e) => {
    position.value = e.contentOffset.x / W;
  });

  return (
    <View>
      <Animated.ScrollView horizontal pagingEnabled onScroll={onScroll} scrollEventThrottle={16} showsHorizontalScrollIndicator={false}>
        {cards.map((c, i) => (
          <View key={i} style={{ width: W }}>{c}</View>
        ))}
      </Animated.ScrollView>
      <View style={{ flexDirection: 'row', justifyContent: 'center', marginTop: 12 }}>
        {cards.map((_, i) => (
          <Dot key={i} index={i} position={position} />
        ))}
      </View>
    </View>
  );
}
```

Animating `width` is a layout prop, which is acceptable here because the subtree is five tiny views. A follow-up: with 50 pages, switch to a single sliding pill driven by `translateX` and `scaleX` to avoid 50 mappers and layout passes. Mentioning that unprompted is the senior signal.

### Problem 3: Find the bugs

```tsx
function Drawer({ open, onClosed }: { open: boolean; onClosed: () => void }) {
  const x = useSharedValue(-300);
  const config = { duration: 250 };

  useEffect(() => {
    x.value = withTiming(open ? 0 : -300, config, () => {
      if (!open) onClosed();
    });
  }, [open]);

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
    width: 300,
    backgroundColor: 'white',
  }));

  return <Animated.View style={style} />;
}
```

#### Solution

1. **`onClosed()` is called directly in a worklet callback.** Animation callbacks run on the UI runtime, so calling a JS function crashes. Use `scheduleOnRN(onClosed)`.
2. **The callback ignores `finished`.** If the drawer is reopened mid-close, the close animation is interrupted and its callback still runs with `finished: false`, calling `onClosed` for a drawer that is now open. Check `if (finished && !open)`.
3. **`open` is captured by value** in the callback worklet when the effect runs. That is correct here (it reflects the intent of that animation), but candidates should say why it is not a stale-closure bug: each effect run creates a new worklet capturing that run's `open`.
4. **Static styles inside `useAnimatedStyle`.** `width` and `backgroundColor` never change; move them to a `StyleSheet` so the mapper only handles the transform.
5. **`onClosed` is read from an old render.** The effect calls the callback captured when `open` last changed. Adding `onClosed` to the dependencies is worse: a parent that passes an inline arrow would restart the animation on every render and get `onClosed` again each time it finishes, a loop if `onClosed` sets parent state. Use `useEffectEvent` (covered in the useEffect and the Component Lifecycle topic).
6. **`onClosed` fires for a drawer that never opened.** Mounted with `open={false}`, the effect animates from -300 to -300 and reports a close. Skip the first run when closed.

```tsx
function Drawer({ open, onClosed }: { open: boolean; onClosed: () => void }) {
  const x = useSharedValue(-300);
  const wasOpen = useRef(false);
  const handleClosed = useEffectEvent(() => onClosed()); // always the latest prop

  useEffect(() => {
    if (!open && !wasOpen.current) return; // never opened: nothing to close
    wasOpen.current = open;
    const notifyClosed = () => handleClosed();
    x.set(
      withTiming(open ? 0 : -300, { duration: 250 }, (finished) => {
        if (finished && !open) scheduleOnRN(notifyClosed);
      }),
    );
  }, [open, x]);

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() }] }));
  return <Animated.View style={[styles.drawer, style]} />;
}

const styles = StyleSheet.create({ drawer: { width: 300, backgroundColor: 'white' } });
```

## Recap

- Reanimated 4 (4.9.0 current, React Native 0.87 to 0.89) is New Architecture only and splits worklets into `react-native-worklets`, with the Babel plugin `react-native-worklets/plugin`.
- Worklets run on a separate UI runtime on the main thread; captured variables are copied, shared values live in C++, regular functions are callable only via `scheduleOnRN`.
- `scheduleOnRN` and `scheduleOnUI` replace `runOnJS` and `runOnUI`, and take arguments in the same call; `runOnUISync` blocks.
- Shared value writes never re-render React; never read `.value` in render; use `get`/`set` with the React Compiler.
- Mappers run on the UI thread only when inputs change; Reanimated applies props through shadow tree commits by default, with a commit hook protecting them from React commits, and optional synchronous paths for non-layout props.
- The core Shared Animation Backend is opt-in for Reanimated, still so in 4.9 (`USE_ANIMATION_BACKEND`, experimental).
- Animations interrupt from the current value, and a spring keeps its velocity if it points towards the new target; v4 springs use perceptual `duration` and new defaults.
- CSS animations and transitions handle state-driven motion natively, triggered by re-renders, not shared values.
- Layout animations are per component (`entering`, `exiting`, `layout`); shared element transitions are on by default since 4.8 with `sharedTransitionTag` and `SharedTransitionBoundary`.
