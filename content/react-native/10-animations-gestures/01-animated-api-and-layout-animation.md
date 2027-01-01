---
title: The Animated API & LayoutAnimation
summary: How React Native's built-in Animated graph runs on the JS thread or the native driver, how the Shared Animation Backend in 0.89 lets the native driver animate layout props, and where LayoutAnimation still fits.
level: advanced
tags: [react-native, animated, native-driver, layout-animation, animation-backend, performance, interpolation]
checked: 2026-12-23
---

## Overview

React Native ships two animation systems in core. **`Animated`** is a declarative graph of values, operators and props that you build in JavaScript and then drive frame by frame, either from the JS thread or, with `useNativeDriver: true`, from native code on the UI thread. **`LayoutAnimation`** is a one-line, global switch: "animate whatever layout changes the next commit produces".

Most production apps now use Reanimated for anything interactive (covered in the Reanimated and Worklets topic), so why do interviewers still ask about `Animated`? Three reasons. It is in every legacy codebase you will inherit. It is the cleanest way to test whether you understand **which thread runs an animation and why that matters**. And it changed meaningfully in the New Architecture: since React Native 0.85 a **Shared Animation Backend** (built with Software Mansion) moves the frame-update logic that Animated and Reanimated each used to own into React Native core (Animated uses it by default, Reanimated can opt in), and in **0.89 it is on by default**, so the native driver can now animate width, height, margin, padding, flex and position. The old answer "the native driver cannot animate layout props" is now version dependent, and a senior candidate says so.

This topic covers the Animated model, the native driver, interpolation and composition, the shared backend, `LayoutAnimation`, and how to reason about frame drops. Gestures are in the Gesture Handler and Interactive UI topic.

## How it works under the hood

### The frame budget and the two threads

A display at 60 Hz gives you 16.7 ms per frame; at 120 Hz (ProMotion iPhones, many Android flagships) you get 8.3 ms. An animation is smooth only if a new value is applied before every frame deadline.

In React Native, your component code, state updates, reconciliation and most business logic run on the **JS thread**. Views are created, laid out (Yoga runs in C++ as part of Fabric's commit) and drawn on the **UI (main) thread**, which also receives touches. The threading model in detail is covered in the Threading Model topic; for animations the rule is simple:

- If each frame's value is computed in JavaScript, the animation stutters whenever the JS thread is busy (a large list render, JSON parsing, a slow effect).
- If each frame's value is computed on the UI thread, the JS thread can be completely blocked and the animation keeps running.

### What Animated actually is: a node graph

`Animated` does not animate by calling `setState` 60 times a second. You build a **graph of animated nodes**:

| Node | Created by | What it does |
| --- | --- | --- |
| `AnimatedValue` | `useAnimatedValue(0)`, `new Animated.Value(0)` | A number that animations write to |
| `AnimatedValueXY` | `useAnimatedValueXY({ x: 0, y: 0 })` | Two values, convenient for drag positions |
| `AnimatedColor` | `useAnimatedColor('red')` | A colour value |
| `AnimatedInterpolation` | `value.interpolate({...})` | Maps an input range to an output range |
| Operators | `Animated.add`, `subtract`, `multiply`, `divide`, `modulo`, `diffClamp` | Combine values |
| `AnimatedStyle`, `AnimatedTransform`, `AnimatedProps` | Passing nodes into the `style` of an `Animated.View` | Connect the graph to a view |

`Animated.View`, `Animated.Text`, `Animated.Image`, `Animated.ScrollView`, `Animated.FlatList` and anything wrapped with `Animated.createAnimatedComponent` know how to read those nodes. When a value changes, the props node at the bottom of the graph recomputes and the new props are applied **directly to the native view, without re-rendering the React component**. That is the first thing to say in an interview: Animated is fast because it bypasses React's render and reconciliation, not because it is magic.

An **animation driver** (`Animated.timing`, `Animated.spring`, `Animated.decay`) writes to a value over time. Drivers can be composed with `Animated.sequence`, `parallel`, `stagger`, `delay` and `loop`.

### The JS driver

With `useNativeDriver: false`, the driver runs in JavaScript. On every `requestAnimationFrame` tick it computes the next value, walks the graph, and pushes the resulting props to the native view. Every frame needs the JS thread. If the JS thread is busy for 50 ms, three frames are missed and the user sees a stutter.

The JS driver is still useful for props the native driver cannot animate on your version, and for values you must read back in JavaScript every frame.

### The native driver

With `useNativeDriver: true`, at `start()` the whole relevant part of the graph (the value, interpolations, operators, the props node, the animation config) is **serialised and sent to native once**. Native code then ticks the animation from the display's frame callback (`CADisplayLink` on iOS, `Choreographer` on Android), evaluates the graph and applies props to the view on the UI thread. JavaScript is not involved again until the animation ends and the `start` callback fires.

The consequences that interviewers probe:

- **The JS thread can block** and the animation keeps going.
- **The JS copy of the value is stale** during the animation. Reading it back requires `addListener` (native sends updates to JS, which costs traffic and JS work) or the value passed to the `stopAnimation` callback.
- **A value belongs to one driver.** If any animation on a value uses the native driver, every animation on that value must use it.
- **Only allowlisted props are supported.** Historically: `opacity`, `transform`, colours, border radius, a few others. Since 0.89 (shared backend on) the allowlist also includes dimensions, position, flex, margin, padding, border width and gap.
- **`Animated.event` with the native driver only works for direct events** such as `ScrollView`'s `onScroll`, not for bubbling events such as those produced by `PanResponder`.
- **`useNativeDriver` is required in the config.** Leaving it out is a TypeScript error and a runtime warning, and it defaults to `false` for legacy reasons.

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant N as Native animated
  participant UI as UI thread views
  JS->>N: start, send serialised graph and config once
  loop every frame
    N->>N: compute next value and evaluate graph
    N->>UI: apply props directly to the view
  end
  JS-->>JS: free to do other work or block
  N-->>JS: animation finished, run start callback
```

### Why layout props were off limits, and what the Shared Animation Backend changed

Transform and opacity are **compositor properties**: changing them does not change anyone's layout, so native code can poke the view directly. Width, height, margin or flex change the result of **Yoga layout** for the view and potentially its siblings and parents. In Fabric, layout is computed from the immutable **shadow tree** in C++. If native code simply resized the platform view, the shadow tree would disagree with the screen, and the next React commit would put the old size back.

So before the backend, animating `height` meant `useNativeDriver: false`: every frame JavaScript computed the height, and the update went through a commit and layout pass. That is the classic "accordion animation that janks on a mid-range Android" interview story.

The **Shared Animation Backend** (introduced in 0.85 as an experimental opt-in from 0.85.1, **on by default in 0.89 together with the C++ implementation of Native Animated**) solves this in core:

1. An animation framework (Animated's native driver, or Reanimated when opted in) registers a per-frame callback with the backend. The backend's choreographer runs it on each native frame and the callback returns the prop updates for that timestamp.
2. **Views whose animated props are non-layout** are updated through a synchronous fast path that skips the commit.
3. **Views with animated layout props** get a Fabric commit on the main thread, so Yoga lays them out and the shadow tree stays true.
4. Every animated update is also written to an **animated props registry**, and a **commit hook** reapplies those values whenever React commits, so a re-render of the component does not overwrite in-flight animated values. This was a long-standing source of "my animation jumps back when the parent re-renders" bugs.

Because the logic lives in core, Animated and, once it opts in, Reanimated get the same reconciliation rules, and the React Native team can test them with every release. In 0.89 the legacy iOS `RCTNativeAnimatedModule` was removed; libraries that still reference it must migrate.

> [!SENIOR]
> A layout prop on the native driver is still a **layout pass per frame**. The JS thread is no longer involved, which removes the most common source of jank, but Yoga still recalculates the animated view and anything its size affects. Animating the height of a row at the top of a 200-item `ScrollView` is more expensive than animating `transform: [{ scaleY }]` on a clipped container. A senior answer says: "on 0.89 I can animate layout on the native driver; I still prefer transforms for large subtrees and measure both with the Frames track in the DevTools Performance panel."

```mermaid
flowchart TD
  A["Animated value changes on native driver"] --> B{"Layout prop animated?"}
  B -->|"No"| C["Synchronous prop update on the view"]
  B -->|"Yes"| D["Fabric commit on main thread"]
  D --> E["Yoga layout and mount"]
  C --> F["Registry stores latest values"]
  E --> F
  F --> G["Commit hook reapplies values on next React commit"]
```

### Timing, springs and decay

- **`Animated.timing`** interpolates from the current value to `toValue` over `duration` milliseconds using an `easing` function (default `Easing.inOut(Easing.ease)`). `Easing` offers `linear`, `quad`, `cubic`, `bezier(x1, y1, x2, y2)`, `back`, `bounce`, `elastic`, plus `in`, `out` and `inOut` modifiers.
- **`Animated.spring`** simulates a damped spring. You configure it with exactly one of three parameter families: `stiffness`, `damping`, `mass` (physical); `friction` and `tension` (Origami-style); or `bounciness` and `speed`. Springs accept a starting `velocity` in units per second, so a spring that gets the release velocity of a fling continues the motion naturally. On the JS driver a new spring also inherits the velocity of the spring it interrupts; on the native driver it keeps the position but starts at rest, and a `velocity` you pass only counts if you call `stopAnimation()` on the value first. `overshootClamping` stops it from passing the target.
- **`Animated.decay`** starts with a `velocity` and slows down with `deceleration` (default 0.998), like a scroll view fling. It has no target value.

All drivers call `start(callback)` with `{ finished: boolean }` (and `value` on some paths). `finished` is `false` when the animation was stopped or interrupted by another animation on the same value. Starting a new animation on a value stops the running one; with the native driver the value continues from where native left it.

### Interpolation

`interpolate` maps an input range to an output range, piecewise linearly by default:

```typescript
const rotate = progress.interpolate({
  inputRange: [0, 1],
  outputRange: ['0deg', '180deg'],   // strings with units work
  extrapolate: 'clamp',               // 'extend' (default), 'clamp' or 'identity'
});
```

Rules worth remembering: `inputRange` must be non-decreasing, both ranges need the same length, outputs can be numbers, angle strings or colours, and you can pass an `easing` per interpolation. `extrapolate: 'extend'` (the default) continues the line beyond the ends, which is how a header ends up translated to -400 when you only meant -100.

### Composition

| Helper | Behaviour |
| --- | --- |
| `Animated.sequence([a, b])` | Runs one after another; stopping it stops the current one and skips the rest |
| `Animated.parallel([a, b], { stopTogether })` | Starts all at once; by default stopping or interrupting one stops all |
| `Animated.stagger(ms, [a, b, c])` | Parallel with increasing start delays |
| `Animated.delay(ms)` | A pause inside a sequence |
| `Animated.loop(anim, { iterations })` | Repeats, `-1` (default) for forever; a single native-driven `timing`, `spring` or `decay` loops natively without a JS round trip per iteration, but a loop around a `sequence` or `parallel` comes back to JS after every step |

### LayoutAnimation

`LayoutAnimation.configureNext(config)` does not animate a value. It tells the renderer: **for the next commit, animate the differences**. When your state update produces a new shadow tree, Fabric computes the mutations (create, update, delete) for the transaction, and a C++ layout animation manager in the mounting layer interpolates them on the UI thread over the configured duration:

- **create**: new views fade or scale in (`opacity`, `scaleX`, `scaleY`, `scaleXY` are the only "properties").
- **update**: existing views move and resize from their old frame to the new one.
- **delete**: removed views fade or scale out before being unmounted.

Presets exist (`LayoutAnimation.easeInEaseOut()`, `linear()`, `spring()`), or you build one with `LayoutAnimation.create(duration, type, property)`. On the New Architecture the docs say layout animations are enabled automatically, and the old Android call `UIManager.setLayoutAnimationEnabledExperimental(true)` is a no-op that warns in development. Check Android on a device, though: in the 0.89.1 source the animation driver is on for iOS, while the Android flag (`enableLayoutAnimationsOnAndroid`) is still off by default, so the change can simply appear without animating.

The strength is zero bookkeeping: an expanding card that pushes every row below it down animates all of them together, because the whole commit is animated. The weaknesses are the same property: **every** layout change in that commit animates (including ones you did not intend), you cannot interrupt or drive it with a gesture, there is no per-view timing, and `onAnimationDidFail` only fires on config errors in Fabric.

> [!NOTE]
> **Coming from Flutter or iOS:** an `Animated.Value` driven by `Animated.timing` is close to Flutter's `AnimationController` plus a `Tween` and `CurvedAnimation`; `interpolate` is a `Tween` with an `Interval`. The native driver is conceptually like Core Animation: you describe the animation once and the render server (here, native code on the UI thread) runs it even if your main logic is busy. `LayoutAnimation` is the React Native cousin of wrapping a layout change in `UIView.animate { view.layoutIfNeeded() }`, SwiftUI's `withAnimation { expanded.toggle() }`, or Flutter's `AnimatedSize`: you change layout and the framework animates the frames.

### Choosing between the options

| Option | Runs on | Layout props | Gesture driven | Interruptible with velocity | Typical use in 2026 |
| --- | --- | --- | --- | --- | --- |
| Animated, JS driver | JS thread per frame | Yes | Via `PanResponder` only, laggy | Partly | Legacy code, props the native driver cannot do |
| Animated, native driver | UI thread | Since 0.89 with the shared backend | Through `Animated.event` on direct events, or Gesture Handler's Animated integration | From the current position, but at rest | Simple fades, scales, scroll-linked headers with no extra dependency |
| LayoutAnimation | UI thread, per commit (verify on Android) | Yes, implicitly | No | No | Quick list insert or expand animations |
| Reanimated | UI runtime worklets | Yes | Yes, natively with Gesture Handler | Yes | Anything interactive, shared element transitions, complex choreography |

## Code examples

### A fade-in that cleans up after itself

```tsx
import { useEffect } from 'react';
import { Animated, Easing, StyleSheet, Text, useAnimatedValue } from 'react-native';

type Props = { message: string };

export function Toast({ message }: Props) {
  // useAnimatedValue creates the Animated.Value once per component instance.
  const opacity = useAnimatedValue(0);

  useEffect(() => {
    const animation = Animated.timing(opacity, {
      toValue: 1,
      duration: 250,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true, // opacity is a compositor prop: always native-driver safe
    });
    animation.start();
    // Stop the animation if the toast unmounts mid-fade.
    return () => animation.stop();
  }, [opacity]);

  return (
    <Animated.View style={[styles.toast, { opacity }]}>
      <Text style={styles.text}>{message}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  toast: { padding: 12, borderRadius: 8, backgroundColor: '#222' },
  text: { color: 'white' },
});
```

### A spring press effect

```tsx
import type { ReactNode } from 'react';
import { Animated, Pressable, useAnimatedValue } from 'react-native';

type Props = { onPress: () => void; children: ReactNode };

export function SpringButton({ onPress, children }: Props) {
  const scale = useAnimatedValue(1);

  // Each call starts a new spring on the same value; the previous one stops
  // and the new spring continues from the current native value.
  const animateTo = (toValue: number) =>
    Animated.spring(scale, {
      toValue,
      stiffness: 400,
      damping: 25,
      mass: 1,
      useNativeDriver: true,
    }).start();

  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => animateTo(0.95)}
      onPressOut={() => animateTo(1)}
      accessibilityRole="button"
    >
      <Animated.View style={{ transform: [{ scale }] }}>{children}</Animated.View>
    </Pressable>
  );
}
```

### A collapsing header driven by scroll on the native driver

`Animated.event` maps the native scroll event straight into a value. With the native driver, the mapping happens on the UI thread, so the header never lags a frame behind the content.

```tsx
import { Animated, StyleSheet, Text, useAnimatedValue, View } from 'react-native';

const HEADER_MAX = 160;
const HEADER_MIN = 64;
const RANGE = HEADER_MAX - HEADER_MIN;

export function ProfileScreen({ posts }: { posts: string[] }) {
  const scrollY = useAnimatedValue(0);

  // Move the header up by at most RANGE, never further: clamp is essential here.
  const translateY = scrollY.interpolate({
    inputRange: [0, RANGE],
    outputRange: [0, -RANGE],
    extrapolate: 'clamp',
  });
  // Fade the big title out during the first half of the collapse.
  const titleOpacity = scrollY.interpolate({
    inputRange: [0, RANGE / 2],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.root}>
      <Animated.ScrollView
        contentContainerStyle={{ paddingTop: HEADER_MAX }}
        scrollEventThrottle={16} // 16 or less means no throttling, also the default in 0.89
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
      >
        {posts.map((p) => (
          <Text key={p} style={styles.row}>{p}</Text>
        ))}
      </Animated.ScrollView>

      {/* Absolutely positioned header: we translate it, we never change its height. */}
      <Animated.View style={[styles.header, { transform: [{ translateY }] }]}>
        <Animated.Text style={[styles.title, { opacity: titleOpacity }]}>Profile</Animated.Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    position: 'absolute', top: 0, left: 0, right: 0,
    height: HEADER_MAX, justifyContent: 'flex-end', padding: 16, backgroundColor: '#3b5bdb',
  },
  title: { fontSize: 28, color: 'white', fontWeight: '700' },
  row: { padding: 16, borderBottomWidth: StyleSheet.hairlineWidth },
});
```

### Staggered entrance and a looping pulse

```tsx
import { useEffect, useState } from 'react';
import { Animated, useAnimatedValue } from 'react-native';

export function useStaggeredEntrance(count: number) {
  // One value per item, created once from the first count; the array stays stable across renders.
  const [values] = useState(() => Array.from({ length: count }, () => new Animated.Value(0)));

  useEffect(() => {
    const anim = Animated.stagger(
      60,
      values.map((v) =>
        Animated.timing(v, { toValue: 1, duration: 300, useNativeDriver: true }),
      ),
    );
    anim.start();
    return () => anim.stop();
  }, [values]);

  // Each item fades and slides up from 12 points below.
  return values.map((v) => ({
    opacity: v,
    transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
  }));
}

// Goes 0 → 1 → 0 within one timing. A native loop can only repeat a single animation:
// with Animated.sequence inside, JavaScript would have to start every half cycle.
const breathe = (t: number) => (1 - Math.cos(2 * Math.PI * t)) / 2;

export function usePulse(active: boolean) {
  const scale = useAnimatedValue(1);

  useEffect(() => {
    if (!active) return;
    const loop = Animated.loop(
      Animated.timing(scale, { toValue: 1.15, duration: 1200, easing: breathe, useNativeDriver: true }),
    );
    loop.start();
    // Without this, the loop keeps running when active turns false.
    return () => {
      loop.stop();
      scale.setValue(1);
    };
  }, [active, scale]);

  return scale;
}
```

### Animating height on the native driver (React Native 0.89)

```tsx
import { useState } from 'react';
import { Animated, Button, View, useAnimatedValue } from 'react-native';

export function ExpandingPanel() {
  const height = useAnimatedValue(80);
  const [open, setOpen] = useState(false);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    Animated.timing(height, {
      toValue: next ? 240 : 80,
      duration: 250,
      // 0.89+: layout props run on the native driver via the Shared Animation Backend.
      // On 0.88 and earlier this needs useNativeDriver: false (JS-driven, every frame).
      useNativeDriver: true,
    }).start();
  };

  return (
    <View>
      <Animated.View style={{ height, overflow: 'hidden', backgroundColor: '#eef' }} />
      <Button title={open ? 'Collapse' : 'Expand'} onPress={toggle} />
    </View>
  );
}
```

> [!WARNING]
> If your app supports several React Native versions (a library, or a brownfield app that cannot upgrade every surface at once), a hard-coded `useNativeDriver: true` on a layout prop throws on versions where the prop is not in the native allowlist. Libraries should keep layout animations on the JS driver, or detect support, until their minimum supported version is 0.89.

### LayoutAnimation for an expanding card

```tsx
import { useState } from 'react';
import { LayoutAnimation, Pressable, StyleSheet, Text, View } from 'react-native';

export function FaqItem({ question, answer }: { question: string; answer: string }) {
  const [open, setOpen] = useState(false);

  const toggle = () => {
    // Must be called in the same tick, before the state update that changes layout.
    LayoutAnimation.configureNext(
      LayoutAnimation.create(220, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity),
    );
    setOpen((o) => !o);
  };

  return (
    <View style={styles.card}>
      <Pressable onPress={toggle} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Text style={styles.q}>{question}</Text>
      </Pressable>
      {open && <Text style={styles.a}>{answer}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  q: { fontWeight: '600' },
  a: { marginTop: 8, color: '#444' },
});
```

Every view whose frame changes in that commit animates: the answer fades in and every card below slides down, with no measuring code.

### Respecting reduced motion

```tsx
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((v) => mounted && setReduce(v));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  return reduce;
}

// Usage: shorten or skip decorative motion, keep motion that conveys meaning.
// const duration = reduceMotion ? 0 : 300;
```

### A drag with PanResponder (legacy, for comparison)

You will meet this in older code. It works, but every move event goes through the JS responder system and the JS driver, so it lags when the JS thread is busy. The modern replacement is Gesture Handler plus Reanimated, or Gesture Handler's Animated integration.

```tsx
import { useRef } from 'react';
import { Animated, PanResponder, useAnimatedValueXY } from 'react-native';

export function DraggableBadge() {
  const pan = useAnimatedValueXY({ x: 0, y: 0 });

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      // Bubbling responder events: this mapping must use the JS driver.
      onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }),
      onPanResponderRelease: (_e, g) => {
        Animated.spring(pan, {
          toValue: { x: 0, y: 0 },
          velocity: { x: g.vx * 1000, y: g.vy * 1000 }, // points per ms → points per second
          useNativeDriver: false, // the same value already uses the JS driver above
        }).start();
      },
    }),
  ).current;

  return (
    <Animated.View
      {...responder.panHandlers}
      style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: 'tomato', transform: pan.getTranslateTransform() }}
    />
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"The native driver can only animate transform and opacity."** Never quite true (colours, border radius and a few other non-layout props work too), but up to 0.88 layout props were indeed out. Since 0.89 the Shared Animation Backend is on by default and the native allowlist includes dimensions, position, flex, margin, padding, border width and gap. Say the version.

> [!TRAP]
> **Mixing drivers on one value.** Starting a native-driven `timing` and then a JS-driven `spring` on the same `Animated.Value` throws, because the value now lives in native. Use one driver per value, or separate values combined with `Animated.add`.

> [!TRAP]
> **Creating values in the render body.** `const opacity = new Animated.Value(0)` inside a component creates a fresh value every render, so the animation resets whenever a parent re-renders. Use `useAnimatedValue`, or `useRef(new Animated.Value(0)).current`.

> [!TRAP]
> **Reading the value during a native animation.** `value.__getValue()` or the private `_value` field on the JS side shows the last value JS knew, not what is on screen. Use the `stopAnimation(v => ...)` callback or a listener, and accept that listeners send traffic back to JS every frame.

> [!TRAP]
> **`Animated.event` with `PanResponder` and `useNativeDriver: true`.** The native driver only supports direct events. Responder events bubble through JS, so this throws. Either use the JS driver or move the gesture to Gesture Handler.

> [!TRAP]
> **Forgetting `extrapolate: 'clamp'`.** The default `'extend'` continues past the input range: pull-to-refresh overscroll makes the header slide down, fast scrolls push opacity below 0 (harmless) or translations far beyond the screen (visible).

> [!TRAP]
> **Infinite loops that never stop.** Animated stops a value's animation when its last animated view unmounts, but nothing stops `Animated.loop` when only a prop changes (`active` becomes false), when the view stays mounted off screen, or when another mounted view still uses the value. It keeps ticking every frame and wastes battery. Calling `stop()` in the effect cleanup is part of a correct answer.

> [!TRAP]
> **Calling `LayoutAnimation.configureNext` in the wrong place.** It applies to the next commit. Calling it after an `await`, in a different event, or after `setState` in a separate tick animates the wrong commit, or an unrelated one triggered by a timer or a network response. Call it synchronously, immediately before the state update.

> [!WARNING]
> `scrollEventThrottle` limits how often scroll events fire. In 0.89 the default is `0` and any value up to `16` means no throttling, so the old advice that iOS delivers `onScroll` rarely without it no longer holds. A larger value (say `100`) spares a JS listener work, but it also throttles a native-driven `Animated.event` on the same scroll view and makes it choppy.

> [!WARNING]
> `InteractionManager` has been removed from React Native core (accessing it in 0.89 throws in development), so old advice about `isInteraction: false` and `runAfterInteractions` no longer applies. Long JS work should be chunked or deferred, as covered in the Offloading Work topic.

## Interview questions

### Q1. How does the Animated API avoid re-rendering the component on every frame?

Animated builds a graph of nodes: values, interpolations, operators, and at the bottom a props node attached to an animated component such as `Animated.View`. When a driver changes a value, only that graph is recomputed, and the resulting style or props are applied directly to the underlying native view. React's render function is not called, there is no reconciliation and no new element tree. So a 300 ms fade costs no React work at all.

That also explains the limitation: because the update bypasses React, the component's state does not know about the animated value. If you need the current value in React (to render a label, for example), you have to listen to it or keep a separate piece of state, and both cost JS work. In production I keep animated values purely visual and drive logic from the start and end callbacks.

### Q2. What does `useNativeDriver: true` actually do?

At `start()`, Animated serialises the parts of the graph the animation affects (the value, interpolations, operators, the props node and the animation config) and sends them to native once. Native code then advances the animation from the display's frame callback, `CADisplayLink` on iOS and `Choreographer` on Android, evaluates the graph and applies the props on the UI thread. JavaScript is only called back when the animation ends.

The practical effect is that the animation survives a blocked JS thread. The trade-offs are that the value now belongs to native: you cannot mix drivers on it, the JS copy is stale until the animation ends, and only allowlisted props can be animated. The config field is required; omitting it is a TypeScript error and it falls back to `false` with a warning.

### Q3. Which props can the native driver animate? Has that changed?

Historically only a set of non-layout props: `opacity`, `transform`, colours such as `backgroundColor`, border radius, shadow opacity and radius on iOS, elevation and a few others. Flexbox and position props were not allowed because changing them requires Yoga layout, which lives in the shadow tree, and native-only changes would be overwritten by the next commit.

React Native 0.85 introduced the Shared Animation Backend as an experimental opt-in, and in 0.89 it is on by default with the C++ Native Animated implementation. With it, the native allowlist also includes width, height, min and max sizes, top, left, right, bottom, flex, flexGrow, flexShrink, flexBasis, aspectRatio, margin, padding, border widths and gap. Those updates go through a Fabric commit on the main thread so layout stays correct. So the answer is: transform and opacity everywhere, layout props from 0.89 on.

### Q4. Explain the Shared Animation Backend. Why did React Native need it?

It is an engine in React Native core that both Animated and Reanimated can use to apply animated props. A framework registers a per-frame callback; the backend's choreographer calls it on each display frame and receives the prop updates for that timestamp. For a view whose animated props are all non-layout, the backend updates the view through a synchronous path that skips the commit. For a view with animated layout props, it performs a Fabric commit on the main thread so Yoga lays it out.

The hard problem it solves is keeping animations and React consistent. A React commit builds its shadow tree from the props React holds, so anything an animation library changed outside React gets overwritten. The backend records animated values in a registry and a commit hook reapplies them during every React commit. Before this, Reanimated maintained its own version of that machinery, and Animated simply could not animate layout natively. Moving it into core means one tested implementation, it ships with every React Native release, and Reanimated can build on it. In 0.89 it is on by default for Animated; Reanimated 4.8 still opts in through a static feature flag.

### Q5. What is the difference between `Animated.timing`, `Animated.spring` and `Animated.decay`?

`timing` goes from the current value to a target over a fixed duration along an easing curve. It is predictable and good for fades, small slides and anything that must take a known time.

`spring` models a damped spring towards a target. Duration emerges from the physics. You configure it with stiffness, damping and mass, or the friction and tension pair, or bounciness and speed, but only one family at a time. Its big advantage is velocity: pass the release velocity of a fling and the spring carries the motion forward, so it feels physical (with the native driver, an interrupting spring does not pick up the old spring's velocity by itself). Use it for interactive things such as snapping a dragged card back.

`decay` has no target: it starts with a velocity and decelerates, like a scroll fling. You use it to continue a gesture's momentum, then usually clamp or snap afterwards.

### Q6. What does this render after the animation finishes?

```tsx
const x = useAnimatedValue(0);
const translateX = x.interpolate({ inputRange: [0, 100], outputRange: [0, 50] });

useEffect(() => {
  Animated.timing(x, { toValue: 300, duration: 500, useNativeDriver: true }).start();
}, [x]);

return <Animated.View style={{ transform: [{ translateX }] }} />;
```

The view ends up translated by 150 points, not 50. The default `extrapolate` is `'extend'`, so the line from (0, 0) to (100, 50) continues with the same slope: input 300 maps to output 150. If the intent was "at most 50", the interpolation needs `extrapolate: 'clamp'` or `extrapolateRight: 'clamp'`. This is one of the most common real bugs with scroll-linked headers.

### Q7. What is wrong with this code?

```tsx
function Badge({ count }: { count: number }) {
  const scale = new Animated.Value(1);

  useEffect(() => {
    Animated.sequence([
      Animated.timing(scale, { toValue: 1.3, duration: 120, useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: 120, useNativeDriver: true }),
    ]).start();
  }, [count]);

  return <Animated.Text style={{ transform: [{ scale }] }}>{count}</Animated.Text>;
}
```

The value is created in the render body, so each render makes a new `Animated.Value`. When `count` changes, the component renders with a new value object, the effect animates that object, and any unrelated re-render (a parent updating) replaces it again mid-animation, snapping the badge back to scale 1. The effect also captures whatever value existed in that render, and the linter would flag the missing dependency. The fix is `const scale = useAnimatedValue(1)` (or `useRef(new Animated.Value(1)).current`) and stopping the sequence in the effect cleanup so a rapid count change does not stack animations.

### Q8. Why can't you use `useNativeDriver: true` with `PanResponder`?

`Animated.event` with the native driver works by attaching the mapping to a native event emitter on a specific view, so the event is mapped in native code without reaching JavaScript. That only works for **direct events** such as `onScroll`, which are emitted by one view. `PanResponder` is built on React Native's JS responder system: touches are delivered to JavaScript, the responder negotiation (`onStartShouldSetResponder` and friends) happens in JS, and the move events are synthesised there. There is no native event to attach to, so the combination throws.

The answer for gesture-driven animation is to recognise the gesture natively too: Gesture Handler, either with Reanimated worklets or with its Animated integration (`useAnimated: true` and an `Animated.event` on `onUpdate`).

### Q9. How do you read the current value of a native-driven animated value?

During the animation the JS side does not know it. Options, in order of preference:

1. Do not read it: express the logic as interpolations in the graph or react in the `start` callback.
2. `value.stopAnimation(current => ...)` gives you the native value at the moment you stop, which is what you need to resume a gesture from where an animation was interrupted.
3. `value.addListener(({ value }) => ...)` makes native send every frame's value to JavaScript. It works but brings back exactly the per-frame JS work the native driver avoided, so I only use it for low-frequency needs or debugging.

If the product truly needs per-frame logic (haptics at a threshold, snapping decisions mid-gesture), that is a signal to use Reanimated, where the logic runs as a worklet on the UI thread.

### Q10. Walk me through how `LayoutAnimation` works in Fabric.

`configureNext` stores an animation config for the next commit. When the state update commits a new shadow tree, Fabric computes the list of mount mutations: views created, updated (new frame or props) and deleted. Instead of applying them instantly, the layout animation manager in Fabric's C++ mounting layer intercepts them and produces interpolated frames on the UI thread: creates fade or scale in, updates move and resize from the old frame to the new one, deletes fade or scale out before the view is actually removed.

The docs describe it as enabled automatically on the New Architecture, and the old Android `setLayoutAnimationEnabledExperimental` is a no-op. In the 0.89.1 source, however, the Android side still sits behind an internal flag that is off by default, so I would verify Android on a device before relying on it. The downside is that it is global and per commit: every layout change in that commit animates, including ones from unrelated components that happened to update at the same time, and you cannot interrupt it or tie it to a gesture.

### Q11. When would you choose `LayoutAnimation` over Animated or Reanimated?

When the change is a one-off layout change whose ripple effects are hard to animate manually: expanding an FAQ item that pushes everything below it down, inserting a row into a short list, switching a layout from row to column. `LayoutAnimation` animates all affected views with zero measuring code.

I avoid it when the screen has other things committing at the same time (a list receiving socket updates, a timer), when I need the animation to be interruptible or gesture-driven, and in large virtualised lists where many cells mount or recycle in the same commit. In an app that already uses Reanimated, its `layout={LinearTransition}` prop gives the same "animate my frame changes" behaviour per component instead of per commit, which is easier to control.

### Q12. What is `Animated.diffClamp` and where is it useful?

`Animated.diffClamp(value, min, max)` produces a node that follows the **changes** of the input value but keeps its own output between `min` and `max`. When the input increases by 10, the output increases by 10 until it hits `max`; when the input decreases, the output decreases immediately from wherever it is.

The classic use is a header that hides when you scroll down and reappears as soon as you scroll up, no matter how far down the page you are. Plain interpolation of `scrollY` would only show the header near the top. With `diffClamp(scrollY, 0, headerHeight)` interpolated to a `translateY`, the header slides out after `headerHeight` points of downward scroll and back in after the same amount of upward scroll. It works on the native driver because it is just another node in the graph.

### Q13. How does stopping work in `parallel`, `sequence` and `loop`?

Stopping a `sequence` stops the currently running child and skips the rest; the `start` callback receives `finished: false`. A `parallel` by default stops all children when any of them is stopped or interrupted (`stopTogether: true`); with `stopTogether: false` the others continue. A `loop` repeats its child until `iterations` runs out or you call `stop()`. It repeats natively only when the child is a single native-driven animation; around a `sequence` or `parallel`, JavaScript starts every step, so a blocked JS thread stalls the loop between steps.

Interruption is also a stop: starting a new animation on a value stops the one running on it. That matters in composed animations: if one child of a `parallel` is interrupted by a gesture starting another animation on the same value, the whole group stops unless you opted out.

### Q14. Your accordion animates `height` with the JS driver and janks on mid-range Android. How do you fix it?

First I would confirm it is JS-thread jank: the Frames track in the React Native DevTools Performance panel (0.89), or the perf monitor, will show JS frames dropping while UI frames are fine. Then, depending on constraints:

- On 0.89 or later, switch that animation to `useNativeDriver: true`. Height is in the native allowlist with the shared backend, so the JS thread is out of the loop.
- On older versions, animate a transform instead: keep the content at full height inside a clipping container and animate `translateY` or `scaleY`, or animate a mask.
- Use `LayoutAnimation` if the rest of the screen is quiet when the toggle happens (and check that it animates on your Android version).
- Use Reanimated with `layout={LinearTransition}` or an animated height computed on the UI thread.

Then I would check what else the JS thread is doing during the toggle, because the real fix is often removing the heavy render that coincides with the animation (for example the expanded content rendering a big list on mount: defer it until the animation ends).

### Q15. What does this print?

```tsx
const v = new Animated.Value(0);
Animated.timing(v, { toValue: 1, duration: 1000, useNativeDriver: true }).start(({ finished }) => {
  console.log('A', finished);
});
setTimeout(() => {
  Animated.timing(v, { toValue: 0, duration: 200, useNativeDriver: true }).start(({ finished }) => {
    console.log('B', finished);
  });
}, 100);
```

About 100 ms in, the second animation starts on the same value, which stops the first. So it logs `A false` first, then roughly 200 ms later `B true`. The second animation starts from wherever the first left the value natively (a small number, well under 0.1, because the default `Easing.inOut(Easing.ease)` starts slowly), not from 1 and not from 0. Candidates often predict `A true` because they expect animations to queue; they do not, a new animation on a value replaces the old one.

### Q16. How do the native driver and Core Animation compare?

They share the idea of describing an animation once and letting something other than your main logic run it. Core Animation goes further: animations are committed to the render server, a separate process, which interpolates layer properties even if your app's main thread is completely blocked. React Native's native driver runs in your process on the UI thread: it is independent of the JS thread but not of the main thread, so a blocked main thread (heavy native work, a synchronous layout of a huge tree) still drops frames.

On iOS, the native driver applies values to views every frame from a display link; it does not translate an `Animated.timing` into a `CABasicAnimation`. That is why it can do things Core Animation cannot easily express, such as an interpolation chain driven by scroll, and also why it costs a little main-thread time per frame. Reanimated 4.x has experimental flags that route some CSS transitions to Core Animation on iOS, which is the closest the React Native ecosystem gets to the render server model.

### Q17. You inherit a large app with hundreds of Animated usages and a plan to adopt Reanimated. How do you approach it?

I would not rewrite working animations for the sake of it. Animated on the native driver is fine for fades, scales and scroll-linked headers, and on 0.89 it covers layout props too. The migration case is strongest for: gesture-driven interactions built on `PanResponder` (move to Gesture Handler plus Reanimated), JS-driven animations that show up in frame-drop traces, anything needing interruptible springs with velocity, and screens where we want shared element transitions.

Concretely: add Reanimated and Gesture Handler as platform dependencies with an owner, write a small internal guide (which tool for which job), migrate the top five janky interactions measured on a mid-range Android device, and add a lint rule that flags new `PanResponder` usage and `useNativeDriver: false` without a comment. Both libraries can coexist indefinitely, as long as they do not animate the same view. Once Reanimated moves onto the shared backend (still an opt-in flag), both will apply props through the same core machinery.

### Q18. How do you make animations accessible?

Respect the system reduce motion setting: read it with `AccessibilityInfo.isReduceMotionEnabled()` and subscribe to `reduceMotionChanged`. When it is on, remove decorative motion (parallax, looping pulses, large zooms) and keep only motion that conveys meaning, shortened or replaced by a cross-fade. Never make information available only through motion, and make sure animated controls keep correct `accessibilityState` (for example `expanded` on an accordion header).

Also watch timing: a toast that fades out after two seconds may be too fast for screen reader users, so pair it with `AccessibilityInfo.announceForAccessibility` and a longer display time. Reanimated has this built in (`ReduceMotion` on animations and `useReducedMotion`), covered in the next topic.

### Q19. A product manager asks why a simple fade "needs a library". What do you say?

That it does not. Core `Animated` with the native driver handles fades, slides, scales, colour changes, scroll-linked effects and, on 0.89, layout props, all on the UI thread with no extra dependency. I reach for Reanimated when the animation is **interactive** (driven by a finger, needing per-frame logic or interruption with velocity), when we need layout or shared element transitions, or when several animations must be choreographed with logic in between.

The cost of adding Reanimated and Gesture Handler is real: native code, a Babel plugin, version coupling with React Native (Reanimated 4.8 and 4.9 support 0.87 to 0.89), and upgrade work every release. For a team that ships often, that cost is worth it; for a mostly static content app, core `Animated` may be enough.

## Problem solving

### Problem 1: A "live" indicator dot

Build a `LiveDot` component that pulses (scale 1 to 1.4 and opacity 1 to 0.4, back and forth, 800 ms per half cycle) while `live` is true, stops cleanly when `live` becomes false or the component unmounts, and shows a static dot when the user has reduce motion enabled. It must not drop frames when the JS thread is busy.

#### Solution

```tsx
import { useEffect } from 'react';
import { Animated, StyleSheet, useAnimatedValue } from 'react-native';
import { useReduceMotion } from './useReduceMotion'; // the hook from Code examples

// One full cycle, 0 → 1 → 0, so the native driver can loop it without JavaScript.
const breathe = (t: number) => (1 - Math.cos(2 * Math.PI * t)) / 2;

export function LiveDot({ live }: { live: boolean }) {
  const progress = useAnimatedValue(0);
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    if (!live || reduceMotion) {
      progress.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1600, // 800 ms up, 800 ms down
        easing: breathe,
        useNativeDriver: true, // scale and opacity: UI thread, survives a busy JS thread
      }),
    );
    loop.start();
    return () => loop.stop(); // stops on live=false, reduce motion on, or unmount
  }, [live, reduceMotion, progress]);

  // One driver value, two interpolations: fewer values, one native loop.
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [1, 1.4] });
  const opacity = progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.4] });

  return <Animated.View style={[styles.dot, { opacity, transform: [{ scale }] }]} />;
}

const styles = StyleSheet.create({
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#e03131' },
});
```

Points interviewers look for: a single progress value with interpolations, the native driver, one looped `timing` rather than a looped `Animated.sequence` (which needs JavaScript to start every half cycle and would stall when the JS thread is busy), cleanup in the effect, `setValue(0)` so the static dot is not frozen mid-pulse, and reduce motion handled as a first-class input.

### Problem 2: A header that hides on scroll down and returns on scroll up

Given a `FlatList` and a 56-point header, make the header slide out as the user scrolls down and slide back in as soon as they scroll up, anywhere in the list. Ignore negative overscroll on iOS. Use only core React Native.

#### Solution

```tsx
import { useMemo } from 'react';
import { Animated, StyleSheet, Text, useAnimatedValue, View } from 'react-native';

const HEADER = 56;

export function Feed({ items }: { items: string[] }) {
  const scrollY = useAnimatedValue(0);

  // diffClamp remembers how far the header is hidden. Created in the render body, it would
  // lose that on every re-render and the header would jump, so build the chain once.
  const translateY = useMemo(() => {
    // Ignore iOS bounce at the top: negative offsets are clamped to 0 first.
    const clampedScroll = scrollY.interpolate({
      inputRange: [0, 1],
      outputRange: [0, 1],
      extrapolateLeft: 'clamp',
    });
    // Follows scroll deltas but stays within [0, HEADER].
    const hidden = Animated.diffClamp(clampedScroll, 0, HEADER);
    return hidden.interpolate({ inputRange: [0, HEADER], outputRange: [0, -HEADER] });
  }, [scrollY]);

  return (
    <View style={styles.root}>
      <Animated.FlatList
        data={items}
        keyExtractor={(i) => i}
        renderItem={({ item }) => <Text style={styles.row}>{item}</Text>}
        contentContainerStyle={{ paddingTop: HEADER }}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
          useNativeDriver: true,
        })}
      />
      <Animated.View style={[styles.header, { transform: [{ translateY }] }]}>
        <Text style={styles.title}>Feed</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    position: 'absolute', top: 0, left: 0, right: 0, height: HEADER,
    justifyContent: 'center', paddingHorizontal: 16, backgroundColor: 'white', elevation: 4,
  },
  title: { fontSize: 18, fontWeight: '600' },
  row: { padding: 16 },
});
```

Follow-ups you should be ready for: snapping the header fully in or out when scrolling stops (needs `onMomentumScrollEnd` and reading the value, which is easier in Reanimated), and why the header is translated rather than resized (no layout pass, and it stays native-driver safe on every version).

### Problem 3: Diagnose the jumping animation

A teammate reports: "The progress bar animates to 70%, then snaps back to 0 whenever the screen receives a socket update." The code:

```tsx
function Upload({ percent, status }: { percent: number; status: string }) {
  const width = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(width, { toValue: percent, duration: 300, useNativeDriver: false }).start();
  }, [percent, width]);

  return (
    <View>
      <Text>{status}</Text>
      <Animated.View
        style={{ height: 4, backgroundColor: 'blue', width: width.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }) }}
      />
    </View>
  );
}
```

Explain the likely cause and give a robust fix.

#### Solution

Read the code carefully first: a plain re-render does **not** reset this bar. The value lives in a `useRef`, so it survives re-renders, and although the interpolation is recreated inline on every render, the new node reads the same value, so the width stays at 70%. If the bar snaps to 0 on a socket update, the component is being **remounted**, not re-rendered. Typical culprits in the parent: `<Upload key={status} />` or a key derived from the socket payload, a conditional that swaps between two branches that wrap `Upload` in different parents (React sees a different tree and builds a new one), or a loading wrapper that unmounts children while a refresh is in flight. A remount creates a new instance, so `useRef` hands out a brand-new value starting at 0.

Confirm it with a `useEffect(() => () => console.log('unmount'), [])` or the React DevTools highlight, then fix the identity in the parent. While you are there, harden the component:

```tsx
function Upload({ percent, status }: { percent: number; status: string }) {
  const progress = useAnimatedValue(0);
  // Created once per instance, not per render.
  const scaleX = useMemo(
    () => progress.interpolate({ inputRange: [0, 100], outputRange: [0, 1], extrapolate: 'clamp' }),
    [progress],
  );

  useEffect(() => {
    const anim = Animated.timing(progress, { toValue: percent, duration: 300, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [percent, progress]);

  return (
    <View>
      <Text>{status}</Text>
      <View style={{ height: 4, overflow: 'hidden', backgroundColor: '#ddd' }}>
        {/* Full-width bar scaled from the left: a transform, native-driver safe on any version. */}
        <Animated.View
          style={{ height: 4, backgroundColor: 'blue', transformOrigin: 'left', transform: [{ scaleX }] }}
        />
      </View>
    </View>
  );
}
```

The interpolation is memoised, the animation is stopped on unmount, and the bar is a transform, so it runs on the native driver on any version and avoids a layout pass per frame. On 0.89 you could keep animating `width` on the native driver instead. Explaining the identity rules (covered in the Reconciliation, Keys and Fiber topic) and showing how you proved it was a remount is what turns this from a fix into a senior answer.

## Recap

- `Animated` is a node graph (values, interpolations, operators, props) applied directly to native views, bypassing React renders.
- The JS driver computes every frame on the JS thread; the native driver serialises the graph once and runs it on the UI thread, so a blocked JS thread does not drop frames.
- Native driver rules: one driver per value, stale JS value during animation, `Animated.event` only for direct events, `useNativeDriver` is required.
- The Shared Animation Backend (0.85 experimental, default in 0.89 with C++ Native Animated) lets the native driver animate layout props via main-thread Fabric commits, and a commit hook keeps animated values from being overwritten by React commits.
- Layout props on the native driver still cost a layout pass per frame; transforms remain cheaper for large subtrees.
- `interpolate` extends by default: clamp scroll-linked animations. `diffClamp` powers hide-on-scroll headers.
- Springs carry velocity and suit interaction; `timing` suits fixed-duration motion; `decay` continues a fling.
- `LayoutAnimation` animates every layout change of the next commit; call `configureNext` synchronously right before the state update; the old Android switch is a no-op, so verify on a device that Android animates.
- Always stop loops in cleanup, create values once per instance, and respect reduce motion.
