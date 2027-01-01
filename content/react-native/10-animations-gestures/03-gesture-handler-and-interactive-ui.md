---
title: Gesture Handler & Interactive UI
summary: How React Native Gesture Handler recognises touches natively, the hook-based API of Gesture Handler 3, composing and coordinating gestures, driving Reanimated from gestures, building bottom sheets, swipe actions and zoomable views, and when to draw with Skia.
level: senior
tags: [react-native, gesture-handler, gestures, reanimated, bottom-sheet, skia, interactive-ui]
checked: 2026-12-23
---

## Overview

Interactive UI (dragging, swiping, pinching, sheets that follow your finger) is where React Native apps most visibly lose to native ones, and where interviewers check whether you understand threads rather than just APIs. React Native's built-in touch system, the **JS responder system** (`PanResponder`, `onStartShouldSetResponder`), negotiates touches and delivers every move event in JavaScript. If the JS thread is busy, the gesture lags, and the native driver cannot help because responder events are not native events.

**React Native Gesture Handler** (Software Mansion) replaces that for anything non-trivial. Gestures are **recognised natively** by platform-level handlers, coordinated with each other and with native scroll views by a native orchestrator, and their events are delivered straight to **Reanimated worklets on the UI thread**. Touch, logic and animation happen in the same frame, regardless of what React is doing.

The version matters in 2026:

- **Gesture Handler 3** (3.0 in May 2026, 3.5.x in December 2026) introduced a **hook-based API**: `usePanGesture`, `useTapGesture`, `usePinchGesture` and friends, composition hooks such as `useSimultaneousGestures`, and relations passed in the config. It requires the **New Architecture** and React Native **0.82 or newer**, and supports the three latest React Native minors.
- The **Gesture Handler 2** builder API (`Gesture.Pan().onUpdate(...)`) still ships in v3 as the legacy API, so most existing code keeps working after renames, but **relations cannot be set between hook-based gestures and v2-style gestures**.

This topic covers how Gesture Handler works, the v3 API, coordinating gestures, the core interactive patterns (drag with snapping, sheets, swipe actions, zoom), and **React Native Skia** for custom drawing. Reanimated itself is covered in the Reanimated and Worklets topic.

## How it works under the hood

### From touch to handler

```mermaid
flowchart TD
  T["Touch on screen"] --> R["GestureHandlerRootView intercepts"]
  R --> O["Native orchestrator"]
  O --> H1["Pan handler on card"]
  O --> H2["Native handler on ScrollView"]
  O --> H3["Tap handler on button"]
  H1 --> D{"Relations and activation rules"}
  H2 --> D
  H3 --> D
  D --> W["Events to UI runtime worklets"]
  D --> J["Or to JS thread if runOnJS"]
```

1. **`GestureHandlerRootView`** wraps your app (usually once, at the root). It is the native view where Gesture Handler intercepts touches before the platform's normal dispatch. Without it, `GestureDetector` throws in development, and in a release build gestures do nothing.
2. A **`GestureDetector`** wraps the view a gesture belongs to. In v3 it is itself a host (native) view, which is how the handler is attached to the right place in the native hierarchy.
3. The gesture's config is sent to native once, where a **handler** is created. On iOS, handlers are built on `UIGestureRecognizer` subclasses; on Android, Gesture Handler has its own handler implementations and a `GestureHandlerOrchestrator` that receives the root view's touch events.
4. For each touch, the orchestrator finds all handlers whose views are under the finger, feeds them the events, and applies **activation criteria** (minimum distance, offsets, duration) and **relations** (who may run together, who waits for whom) to decide which handlers become active and which fail or are cancelled.
5. Events of active handlers are delivered, by default, to your callbacks as **worklets on the UI runtime**. That is the key performance property: no hop through the JS thread.

### The gesture state machine

Every handler moves through the same states, which mirror UIKit's recogniser states:

```mermaid
stateDiagram-v2
  [*] --> UNDETERMINED
  UNDETERMINED --> BEGAN: "finger down"
  BEGAN --> ACTIVE: "activation criteria met"
  BEGAN --> FAILED: "criteria fail or another wins"
  ACTIVE --> END: "finger up"
  ACTIVE --> CANCELLED: "interrupted"
  FAILED --> UNDETERMINED
  END --> UNDETERMINED
  CANCELLED --> UNDETERMINED
```

The v3 callbacks map onto these transitions:

| Callback | When | Typical use |
| --- | --- | --- |
| `onBegin` | Handler starts receiving touches (BEGAN) | Pressed state, stop a running animation |
| `onActivate` | Gesture is recognised (ACTIVE); was `onStart` in v2 | Remember the start position |
| `onUpdate` | Every event while active; carries `change*` deltas (v2's `onChange` is merged here) | Move the view |
| `onDeactivate` | Leaves ACTIVE; event has `canceled`; was `onEnd` in v2 | Snap or fling with velocity |
| `onFinalize` | Always, after the gesture ends or fails, even if it never activated | Clear pressed state |
| `onTouchesDown`, `onTouchesMove`, `onTouchesUp`, `onTouchesCancel` | Raw pointer events | Manual gestures, multi-touch details |

`onBegin` and `onFinalize` always come in pairs, even for a gesture that failed; `onActivate` and `onDeactivate` only happen for a gesture that activated. Confusing these two pairs is the source of many "pressed state stuck" bugs.

### Where callbacks run

- Callbacks written **inline in the gesture config** are workletized automatically by the worklets Babel plugin and run on the **UI runtime**.
- A function defined in the same file and passed by name is workletized too. One that is imported from another file, or wrapped in `useCallback` or `useMemo`, is **not**: add a `'worklet'` directive inside it.
- `runOnJS: true` in the config runs the callbacks on the **JS thread** instead. It can be a shared value, so you can switch at runtime.
- `disableReanimated: true` removes the Reanimated integration for that gesture entirely (useful when you only need JS callbacks and want to avoid the overhead). It cannot change during the gesture's lifetime.
- `useAnimated: true` lets you pass an `Animated.event` to `onUpdate` and drive core Animated values natively; Reanimated and Animated cannot be mixed in one detector.
- Config properties such as `enabled`, `numberOfTaps` or offsets can be **shared values**, so you can change them without re-rendering.

From a worklet callback, anything that touches React state, navigation or native modules goes through `scheduleOnRN`.

### Activation criteria: the heart of good gesture UX

A pan handler does not activate on the first pixel of movement. You tell it when to activate and when to give up:

- `minDistance`: total movement before activating.
- `activeOffsetX` and `activeOffsetY`: activate once the translation leaves this range, for example `[-10, 10]` means "activate after 10 points horizontally in either direction".
- `failOffsetX` and `failOffsetY`: fail if the translation leaves this range before activation, for example `failOffsetY: [-5, 5]` means "if the finger moves 5 points vertically first, this is not my gesture".
- `minPointers`, `maxPointers`, `activateAfterLongPress`, `minVelocity`.

A horizontal swipe-to-delete inside a vertical list is exactly `activeOffsetX: [-10, 10]` plus `failOffsetY: [-5, 5]`: vertical drags fail the pan quickly so the list scrolls; horizontal drags activate it and the list's native scroll handler is cancelled.

### Relations and composition

When several gestures could claim the same touch, you declare how they relate:

| Relation | v3 config key or hook | Meaning | UIKit analogue |
| --- | --- | --- | --- |
| Simultaneous | `simultaneousWith`, `useSimultaneousGestures` | Both can be active at once | `shouldRecognizeSimultaneouslyWith` returning true |
| Require to fail | `requireToFail` | This gesture waits until the other fails | `require(toFail:)` |
| Block | `block` | The other gesture waits until this one fails | The inverse of `require(toFail:)` |
| Exclusive | `useExclusiveGestures(a, b)` | Only one, with priority in argument order: `b` activates only if `a` fails | A chain of `require(toFail:)` |
| Competing (race) | `useCompetingGestures(a, b)` | The first to activate wins and cancels the others | Default recogniser competition |

`simultaneousWith`, `requireToFail` and `block` take a gesture or an array of gestures, and they work across detectors, which is how you coordinate a gesture on a card with a gesture on its parent. Gesture Handler's wrapped `ScrollView`, `FlatList`, `Switch`, `TextInput` and `RefreshControl` accept the same three props directly.

> [!NOTE]
> **Coming from Flutter or iOS:** Gesture Handler is UIKit's recogniser model brought to React Native: states, activation, `require(toFail:)` and simultaneous recognition, configured declaratively. In SwiftUI terms, `useSimultaneousGestures` is `.simultaneousGesture`, `useExclusiveGestures` is `.exclusively(before:)`, and a high-priority parent gesture is `block`. Flutter's gesture arena is the closest relative: recognisers compete for a pointer and the arena declares a winner; `useCompetingGestures` is that default behaviour, and the explicit relations replace what you would build with a `RawGestureDetector` and custom recognisers.

### Buttons in Gesture Handler 3

v3 introduced **`Touchable`** as the recommended button component: press feedback, Android ripples and opacity changes are handled natively. `RectButton` and `BorderlessButton` are deprecated but still available, and the v2 wrapped components are exported with a `Legacy` prefix (`LegacyScrollView`, `LegacyRectButton`). React Native's own `Pressable` remains a valid choice for ordinary buttons; you need Gesture Handler buttons mainly when a button lives inside a gesture-heavy surface (a swipeable row, a draggable sheet) and must take part in gesture relations. v3 also added a `cancelsJSResponder` option for controlling how an active gesture cancels React Native's responder-based touchables.

### React Native Skia in one paragraph

`@shopify/react-native-skia` (2.14 in Expo SDK 59; current 2.x requires React 19, and its animation integration expects Reanimated 4 when Reanimated is installed) gives you a `<Canvas>` where you draw with Skia, the 2D graphics engine behind Chrome and Flutter: shapes, paths, gradients, shaders written in SkSL, image filters, text and pictures. It matters for interactive UI because **Reanimated shared values can be passed directly as Skia props**, and Skia reads them on the UI thread each frame. A chart scrubber, a custom slider, a particle effect or a drawing pad becomes one canvas driven by shared values, instead of hundreds of animated views. The costs: added binary size, a canvas is opaque to accessibility unless you label it, and hit testing is your job. Recent 2.x releases make `SkPath` immutable and build paths with `Skia.PathBuilder`; check the API of the version you install, because older tutorials mutate paths in place.

### Choosing a tool for an interaction

| Need | Tool |
| --- | --- |
| A normal button or row press | `Pressable`, or `Touchable` inside gesture-heavy surfaces |
| Drag, swipe, pinch, rotate, fling | Gesture Handler with Reanimated |
| Scroll-linked effects | Reanimated scroll handlers, no gesture needed |
| A standard modal sheet | Native sheet (`presentation: 'formSheet'` with detents in React Navigation's native stack) |
| A custom sheet with rich in-sheet interactions | Gesture Handler plus Reanimated, or a maintained library such as `@gorhom/bottom-sheet` |
| Swipe actions on list rows | `ReanimatedSwipeable` from Gesture Handler |
| Hundreds of moving elements, charts, custom drawing | React Native Skia with shared values |

## Code examples

### Setup

```tsx
// App root: one GestureHandlerRootView, as high as possible (above navigation).
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { RootNavigator } from './navigation';

export default function App() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <RootNavigator />
    </GestureHandlerRootView>
  );
}
```

> [!WARNING]
> Modals rendered by React Native's `Modal` are separate native roots. On Android, gestures inside them need their own `GestureHandlerRootView` inside the modal content.

### A draggable card that snaps back or flies away

```tsx
import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

type Props = { onSwipe: (direction: 'left' | 'right') => void; children: ReactNode };

export function SwipeCard({ onSwipe, children }: Props) {
  const { width } = useWindowDimensions();
  const x = useSharedValue(0);
  const y = useSharedValue(0);

  const pan = usePanGesture({
    // Inline callbacks: workletized automatically, run on the UI runtime.
    onUpdate: (e) => {
      // Add deltas instead of assigning translationX: grabbing the card while it
      // springs back then continues from where it is, with no jump.
      x.value += e.changeX;
      y.value += e.changeY;
    },
    onDeactivate: (e) => {
      // Project where the card would land given its velocity (simple momentum model).
      const projectedX = x.value + e.velocityX * 0.2;
      if (!e.canceled && Math.abs(projectedX) > width * 0.4) {
        const direction = projectedX > 0 ? 'right' : 'left';
        x.value = withTiming(Math.sign(projectedX) * width * 1.5, { duration: 200 }, (finished) => {
          if (finished) scheduleOnRN(onSwipe, direction); // React callback lives on the JS thread
        });
      } else {
        // Spring back. The release velocity only counts if it already points back to 0.
        x.value = withSpring(0, { velocity: e.velocityX });
        y.value = withSpring(0, { velocity: e.velocityY });
      }
    },
  });

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.value },
      { translateY: y.value },
      { rotate: `${interpolate(x.value, [-width, width], [-15, 15])}deg` },
    ],
  }));

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.card, style]}>{children}</Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  card: { height: 420, borderRadius: 16, backgroundColor: 'white', elevation: 4 },
});
```

### Single tap versus double tap

```tsx
import type { ReactNode } from 'react';
import { GestureDetector, useExclusiveGestures, useTapGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';

export function MediaTile({ onOpen, onLike, children }: { onOpen: () => void; onLike: () => void; children: ReactNode }) {
  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    maxDelay: 250, // max time between taps
    onActivate: () => scheduleOnRN(onLike),
  });

  const singleTap = useTapGesture({
    onActivate: () => scheduleOnRN(onOpen),
  });

  // Priority by order: the single tap only activates after the double tap has failed.
  const taps = useExclusiveGestures(doubleTap, singleTap);

  return <GestureDetector gesture={taps}>{children}</GestureDetector>;
}
```

The cost of this correctness is latency: a single tap waits up to `maxDelay` to be sure no second tap is coming. Instagram-style UIs accept that; a list where tapping opens a screen usually should not have a double tap at all.

### Pinch, pan and double-tap zoom on a photo

```tsx
import { StyleSheet, View } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
  useCompetingGestures,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

const MIN = 1;
const MAX = 4;

export function ZoomableImage({ uri, size }: { uri: string; size: number }) {
  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);

  const pinch = usePinchGesture({
    onUpdate: (e) => {
      // Zoom around the focal point: keep the point under the fingers fixed.
      const next = Math.min(MAX * 1.2, Math.max(MIN * 0.8, scale.value * e.scaleChange));
      const applied = next / scale.value;
      // Focal point relative to the image centre after the current translation.
      const fx = e.focalX - size / 2 - tx.value;
      const fy = e.focalY - size / 2 - ty.value;
      tx.value -= fx * (applied - 1);
      ty.value -= fy * (applied - 1);
      scale.value = next;
    },
    onDeactivate: () => {
      // Rubber band back inside the allowed range.
      if (scale.value < MIN) {
        scale.value = withTiming(MIN);
        tx.value = withTiming(0);
        ty.value = withTiming(0);
      } else if (scale.value > MAX) {
        scale.value = withTiming(MAX);
      }
    },
  });

  const pan = usePanGesture({
    minPointers: 1,
    maxPointers: 2,
    averageTouches: true, // Android: follow the middle of both fingers, as iOS does
    onUpdate: (e) => {
      if (scale.value <= 1) return; // only pan when zoomed in
      tx.value += e.changeX;
      ty.value += e.changeY;
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    // Taps have no movement limit by default: the second tap must land near the first.
    maxDistance: 10,
    onActivate: () => {
      const zoomedIn = scale.value > 1;
      scale.value = withTiming(zoomedIn ? 1 : 2.5);
      tx.value = withTiming(0);
      ty.value = withTiming(0);
    },
  });

  // Pinch and pan run together and race the double tap: whichever activates first wins.
  // With useExclusiveGestures, a pinch would wait until the double tap has failed.
  const pinchAndPan = useSimultaneousGestures(pinch, pan);
  const gesture = useCompetingGestures(doubleTap, pinchAndPan);

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  // The detector sits on an untransformed container, so focalX and focalY are in
  // container coordinates, which is what the focal point maths above assumes.
  return (
    <GestureDetector gesture={gesture}>
      <View style={[{ width: size, height: size }, styles.frame]}>
        <Animated.Image source={{ uri }} style={[{ width: size, height: size }, style]} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({ frame: { overflow: 'hidden' } });
```

> [!TIP]
> Production zoom views also clamp translation so the image edges cannot be dragged inside the frame, apply `withDecay` with `clamp` on pan release for momentum, and coordinate with a parent pager (`requireToFail` on the pager's pan while zoomed in). Saying which of these you would add, and why, matters more than typing them all in an interview.

### A bottom sheet with snap points and an inner scroll view

This is the classic senior exercise: the sheet's pan and the content's scroll must cooperate. Rules: when the sheet is fully expanded and the content is scrolled down, vertical drags scroll the content; when the content is at the top and the user drags down, the sheet moves; when the sheet is not fully expanded, drags move the sheet and the content stays put.

```tsx
import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View, type ScrollView as RNScrollView } from 'react-native';
import { GestureDetector, ScrollView as GHScrollView, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

// Gesture Handler's ScrollView takes part in gesture relations; making it animated
// lets Reanimated read its scroll offset and scroll it from worklets.
const AnimatedScrollView = Animated.createAnimatedComponent(GHScrollView);

export function Sheet({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  // translateY of the sheet's top edge: smaller means higher on screen.
  const SNAPS = [height * 0.1, height * 0.5, height * 0.85]; // expanded, half, peek
  const top = useSharedValue(SNAPS[1]);
  const scrollY = useSharedValue(0);
  const scrollRef = useAnimatedRef<RNScrollView>();

  const onScroll = useAnimatedScrollHandler((e) => {
    // Until the sheet is fully open, pin the content at the top, also while it still
    // has momentum after the finger has lifted.
    if (top.value > SNAPS[0]) scrollTo(scrollRef, 0, 0, false);
    else scrollY.value = e.contentOffset.y;
  });

  const pan = usePanGesture({
    activeOffsetY: [-5, 5],
    onUpdate: (e) => {
      const expanded = top.value <= SNAPS[0];
      const contentScrolled = scrollY.value > 0;
      // Let the content scroll when the sheet is fully open and either the content
      // is already scrolled or the finger moves up (towards more content).
      if (expanded && (contentScrolled || e.changeY < 0)) return;
      // Deltas, not translationY: when the content reaches its top mid-drag, the sheet
      // picks up from here instead of jumping by the whole distance dragged so far.
      const next = top.value + e.changeY;
      top.value = Math.max(SNAPS[0], Math.min(SNAPS[2], next));
    },
    onDeactivate: (e) => {
      // The drag was scrolling content inside the open sheet: a fling must not close it.
      if (top.value <= SNAPS[0] && scrollY.value > 0) return;
      // Pick the snap point nearest to where momentum would carry the sheet.
      const projected = top.value + e.velocityY * 0.15;
      let target = SNAPS[0];
      for (const s of SNAPS) {
        if (Math.abs(s - projected) < Math.abs(target - projected)) target = s;
      }
      top.value = withSpring(target, { velocity: e.velocityY });
    },
  });

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: top.value }] }));

  return (
    <Animated.View style={[styles.sheet, { height }, sheetStyle]}>
      <GestureDetector gesture={pan}>
        <View style={styles.flex}>
          <View style={styles.handle} />
          {/* The scroll view's native gesture may run at the same time as the sheet's pan;
              the pan's onUpdate decides per frame which of the two actually moves. */}
          <AnimatedScrollView
            ref={scrollRef}
            simultaneousWith={pan}
            onScroll={onScroll}
            scrollEventThrottle={16}
            bounces={false}
            // The sheet is a full screen tall but starts SNAPS[0] lower, so its last
            // points are off screen: pad so the end of the content can be reached.
            contentContainerStyle={{ paddingBottom: SNAPS[0] }}
          >
            {children}
          </AnimatedScrollView>
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute', left: 0, right: 0, top: 0,
    backgroundColor: 'white', borderTopLeftRadius: 16, borderTopRightRadius: 16, elevation: 8,
  },
  flex: { flex: 1 },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: '#ccc', marginVertical: 8 },
});
```

What a real sheet library adds on top: keyboard handling, dynamic content height, a backdrop with tap-to-close, accessibility (an accessible "close" action and focus trapping), Android back button handling, and edge cases such as a fling that starts as a scroll. That list is why most teams use a native sheet or a maintained library, and why "build one from scratch" is an interview exercise rather than a production recommendation.

### Swipe actions on a list row

```tsx
import { useRef } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Touchable } from 'react-native-gesture-handler';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

function DeleteAction({ progress, onDelete }: { progress: SharedValue<number>; onDelete: () => void }) {
  // progress goes from 0 (closed) to 1 (fully open); scale the label in with it.
  const style = useAnimatedStyle(() => ({ transform: [{ scale: Math.min(1, progress.value) }] }));
  return (
    <Touchable onPress={onDelete} style={styles.delete} accessibilityRole="button" accessibilityLabel="Delete">
      <Animated.Text style={[styles.deleteText, style]}>Delete</Animated.Text>
    </Touchable>
  );
}

export function MailRow({ subject, onDelete }: { subject: string; onDelete: () => void }) {
  const ref = useRef<SwipeableMethods>(null);
  return (
    <ReanimatedSwipeable
      ref={ref}
      friction={2}
      rightThreshold={40}
      renderRightActions={(progress) => (
        <DeleteAction
          progress={progress}
          onDelete={() => {
            ref.current?.close();
            onDelete();
          }}
        />
      )}
    >
      <Text style={styles.row}>{subject}</Text>
    </ReanimatedSwipeable>
  );
}

const styles = StyleSheet.create({
  row: { padding: 16, backgroundColor: 'white' },
  delete: { width: 88, justifyContent: 'center', alignItems: 'center', backgroundColor: '#e03131' },
  deleteText: { color: 'white', fontWeight: '600' },
});
```

> [!WARNING]
> Swipe actions are invisible to screen reader users. Always expose the same action through `accessibilityActions` on the row (or a context menu), and test with VoiceOver and TalkBack.

### A Skia chart scrubber driven by a pan gesture

```tsx
import { Canvas, Circle, Line, Path, Skia, vec } from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { useDerivedValue, useSharedValue } from 'react-native-reanimated';

type Props = { values: number[]; width: number; height: number };

export function PriceChart({ values, width, height }: Props) {
  const max = Math.max(...values);
  const min = Math.min(...values);
  const toY = (v: number) => height - ((v - min) / (max - min || 1)) * height;
  const step = width / Math.max(1, values.length - 1);

  // Build the path once per data change, on the JS thread, from an SVG string.
  const path = useMemo(() => {
    const d = values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${i * step} ${toY(v)}`).join(' ');
    return Skia.Path.MakeFromSVGString(d)!;
  }, [values, width, height]);

  // Precompute y positions so the worklet only does array lookups.
  const ys = useMemo(() => values.map(toY), [values, height]);

  const x = useSharedValue(width);
  const active = useSharedValue(0);

  const pan = usePanGesture({
    onBegin: (e) => {
      active.value = 1;
      x.value = Math.max(0, Math.min(width, e.x));
    },
    onUpdate: (e) => {
      x.value = Math.max(0, Math.min(width, e.x));
    },
    onFinalize: () => {
      active.value = 0;
    },
  });

  // Derived values run on the UI thread; Skia reads them directly as props.
  const cy = useDerivedValue(() => {
    const i = Math.round(x.value / step);
    return ys[Math.min(ys.length - 1, Math.max(0, i))];
  });
  const p1 = useDerivedValue(() => vec(x.value, 0));
  const p2 = useDerivedValue(() => vec(x.value, height));

  return (
    <GestureDetector gesture={pan}>
      <Canvas style={{ width, height }} accessibilityLabel="Price chart" accessible>
        <Path path={path} style="stroke" strokeWidth={2} color="#4263eb" />
        <Line p1={p1} p2={p2} color="#adb5bd" strokeWidth={1} opacity={active} />
        <Circle cx={x} cy={cy} r={6} color="#4263eb" opacity={active} />
      </Canvas>
    </GestureDetector>
  );
}
```

To show the price as text, mirror a rounded value into React state with `useAnimatedReaction` and `scheduleOnRN` (only when it differs from the previous one), or render it inside the canvas with Skia's `Text` and a loaded font.

### A gesture that runs on the JS thread on purpose

```tsx
import type { ReactNode } from 'react';
import { GestureDetector, useLongPressGesture } from 'react-native-gesture-handler';

export function LongPressMenu({ onOpenMenu, children }: { onOpenMenu: () => void; children: ReactNode }) {
  const longPress = useLongPressGesture({
    minDuration: 400,
    runOnJS: true,            // no animation here: plain JS callback is simpler
    disableReanimated: true,  // and skip the Reanimated integration entirely
    onActivate: () => onOpenMenu(),
  });
  return <GestureDetector gesture={longPress}>{children}</GestureDetector>;
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Calling React code directly from a gesture callback.** With Reanimated installed, inline callbacks run on the UI runtime. `setState(...)` or `navigation.navigate(...)` inside `onDeactivate` crashes. Use `scheduleOnRN(fn, ...args)`, or set `runOnJS: true` if the gesture has no per-frame animation.

> [!TRAP]
> **Passing an imported or memoized callback.** `usePanGesture({ onUpdate: handleUpdate })` where `handleUpdate` comes from another file or from `useCallback`, without `'worklet'`, throws "Passed handlers that are not worklets". Only inline functions and ones defined in the same file are workletized automatically. Add the directive or inline it.

> [!TRAP]
> **Mixing `onBegin`/`onFinalize` with `onActivate`/`onDeactivate`.** Setting a pressed state in `onBegin` and clearing it in `onDeactivate` leaves it stuck when the gesture fails without activating (a tap that turns into a scroll). Pair `onBegin` with `onFinalize`.

> [!TRAP]
> **Single tap and double tap both firing.** Two tap gestures on one view without a relation both recognise: a double tap triggers the single-tap action too. Use `useExclusiveGestures(doubleTap, singleTap)` or `requireToFail` on the single tap.

> [!TRAP]
> **Horizontal gestures inside vertical lists.** Without `failOffsetY`, a horizontal pan activates on slightly diagonal scrolls and steals the list's scroll. Configure `activeOffsetX` and `failOffsetY`, or coordinate with the list's native gesture.

> [!TRAP]
> **Relating v3 hooks with v2 gestures.** During a gradual migration, a hook gesture cannot be `simultaneousWith` a `Gesture.Pan()` from the v2 API. Migrate both sides of a relation together.

> [!TRAP]
> **Forgetting `GestureHandlerRootView`.** With none above the detector, development builds throw and release builds silently ignore the gestures. On Android, a second root view is needed in the content of React Native's `Modal`, and there nothing throws: gestures just do nothing.

> [!WARNING]
> Upgrading to Gesture Handler 3 involves renames beyond the API: v2 components are exported as `LegacyScrollView`, `LegacyFlatList` and so on, `createNativeWrapper` becomes `legacy_createNativeWrapper`, `onStart`, `onEnd` and `onChange` are gone from hook gestures, `state` and `oldState` were removed from events, and `ReanimatedSwipeable` was rewritten (`dragOffsetFromLeftEdge` and `dragOffsetFromRightEdge` became `dragOffsetFromLeft` and `dragOffsetFromRight`, and the right one now takes negative values). Libraries that wrap Gesture Handler (sheets, drawers, carousels) must support v3 before you can upgrade.

## Interview questions

### Q1. Why use Gesture Handler instead of `PanResponder`?

`PanResponder` is built on React Native's JS responder system. The negotiation of who owns a touch happens in JavaScript, and every move event is delivered to the JS thread. If the JS thread is busy rendering or parsing, the gesture lags behind the finger, and because responder events are not native events, the Animated native driver cannot take over the mapping. Coordination with native scroll views is also weak: you cannot express "this pan waits for the scroll view to fail" properly.

Gesture Handler recognises gestures natively (UIKit recognisers on iOS, its own handlers and orchestrator on Android), coordinates them with each other and with native scroll views through declared relations, and delivers events to Reanimated worklets on the UI thread. The finger, the logic and the animation are handled in the same frame. The trade-off is another native dependency with a React Native support window, and a worklet boundary that the team must understand.

### Q2. Walk me through what happens from a finger touching the screen to a Reanimated style updating.

`GestureHandlerRootView` intercepts the touch at the root of the native hierarchy. The native orchestrator finds every handler attached (through `GestureDetector`) to views under the touch point and feeds them the event. Each handler moves from UNDETERMINED to BEGAN and evaluates its activation criteria; the orchestrator applies relations, so for example a pan with `failOffsetY` fails when the finger moves vertically, letting the scroll view's native handler win.

Once the pan activates, each subsequent touch event produces an update event. Because the callbacks are worklets, Gesture Handler invokes them on the UI runtime directly. The `onUpdate` worklet writes to shared values; Reanimated marks the dependent mappers dirty and, in the same frame, runs the `useAnimatedStyle` updater and applies the new transform. The JS thread is never involved.

### Q3. What are the v3 gesture callbacks and how do they relate to the gesture states?

`onBegin` fires when the handler starts receiving touches (BEGAN). `onActivate` fires when the gesture is recognised (ACTIVE); it was `onStart` in v2. `onUpdate` fires for each event while active and now carries the `changeX`/`changeY` style deltas that v2 delivered through `onChange`. `onDeactivate` fires when an active gesture ends, with a `canceled` flag telling you whether it ended normally or was interrupted; it was `onEnd`. `onFinalize` fires at the very end in every case, including when the gesture failed before activating. There are also raw `onTouchesDown`, `onTouchesMove`, `onTouchesUp` and `onTouchesCancel` callbacks.

The practical rule: pair `onBegin` with `onFinalize` for anything that must be undone (pressed state, stopping an animation), and use `onActivate` and `onDeactivate` for the gesture's logic.

### Q4. Where do gesture callbacks run, and how do you control it?

With Reanimated installed, callbacks written inline in the gesture config, or defined in the same file and passed by name, are workletized automatically and run on the UI runtime. A callback imported from another file, or memoized with `useCallback`, needs an explicit `'worklet'` directive. `runOnJS: true` moves the callbacks to the JS thread, and because it can be a shared value you can switch at runtime. `disableReanimated: true` removes the Reanimated integration for that gesture, which reduces overhead when you only need JS callbacks; it cannot change dynamically. Finally, `useAnimated: true` lets you drive core Animated values with `Animated.event` on `onUpdate`.

In UI runtime callbacks, anything that needs React state, navigation or a native module call goes through `scheduleOnRN`.

### Q5. What changed between Gesture Handler 2 and 3, and how would you migrate a large app?

v3 replaced the builder API (`Gesture.Pan().minDistance(10).onUpdate(...)`) with hooks that take a config object (`usePanGesture({ minDistance: 10, onUpdate })`), replaced `Gesture.Simultaneous`, `Gesture.Exclusive` and `Gesture.Race` with `useSimultaneousGestures`, `useExclusiveGestures` and `useCompetingGestures`, moved relations into the config (`simultaneousWith`, `requireToFail`, `block`), renamed callbacks (`onStart` to `onActivate`, `onEnd` to `onDeactivate`, `onChange` merged into `onUpdate`), allowed shared values in config, made `GestureDetector` a host view, added `Touchable`, and requires the New Architecture and React Native 0.82 or newer. The v2 API remains as a legacy API, and v2 components carry a `Legacy` prefix.

For a large app: upgrade the package and fix the renames first, keeping v2-style gestures working. Then migrate feature by feature, always migrating both sides of a gesture relation together because hooks and v2 gestures cannot be related. Check every library that wraps Gesture Handler for v3 support before starting, because those are usually the blockers. Gesture tests with `fireGestureHandler` catch regressions in callback wiring; real devices catch feel regressions.

### Q6. Explain simultaneous, exclusive and competing composition with an example of each.

Simultaneous means both gestures may be active at the same time: pinch and pan on a photo, or pinch and rotate on a sticker. Exclusive means priority: in `useExclusiveGestures(doubleTap, singleTap)`, the single tap only activates after the double tap has failed, so a double tap never also triggers the single tap. Competing (a race) means whichever activates first wins and cancels the rest: a long press versus a pan on a draggable item, where holding still triggers the menu and moving triggers the drag.

The default when two gestures on nested views compete without relations is that the first to activate wins. The relation props (`simultaneousWith`, `requireToFail`, `block`) express the same ideas across detectors, for example between a card's pan and its parent pager.

### Q7. What is the difference between `requireToFail` and `block`?

They express the same waiting relationship from opposite sides. `requireToFail: other` on gesture A means "A waits until `other` fails before it can activate". `block: other` on gesture A means "`other` waits until A fails". Use whichever is declared where you have access to both gestures, or where it reads most naturally: a child gesture that must win over a parent typically uses `block: parentGesture`, while a parent that should defer to a child uses `requireToFail`.

The cost is latency: a waiting gesture cannot activate until the other fails, which for a double tap is up to its `maxDelay`. That is why I reserve these relations for real conflicts.

### Q8. How do you build a horizontal swipe on rows of a vertical list without breaking scrolling?

Use activation criteria so each gesture gets the motions that belong to it. The row's pan gets `activeOffsetX: [-10, 10]` (activate after 10 points horizontally) and `failOffsetY: [-5, 5]` (fail if the finger moves 5 points vertically first). A vertical scroll then fails the row's pan almost immediately and the list's native scroll handler wins; a horizontal swipe activates the pan and cancels the scroll. `ReanimatedSwipeable` sets the horizontal part for you (`activeOffsetX` of 10 points each way, tuned with `dragOffsetFromLeft` and `dragOffsetFromRight`), but it has no vertical fail offset.

On top of that, close an open row when another row opens or when the list scrolls (keep a ref to the open row's `SwipeableMethods`), and expose the swipe actions as accessibility actions.

### Q9. What is wrong with this code?

```tsx
function Card({ onDismiss }: { onDismiss: () => void }) {
  const x = useSharedValue(0);
  const [dragging, setDragging] = useState(false);

  const pan = usePanGesture({
    onBegin: () => setDragging(true),
    onUpdate: (e) => { x.value = e.translationX; },
    onDeactivate: (e) => {
      setDragging(false);
      if (Math.abs(e.translationX) > 120) onDismiss();
      else x.value = withSpring(0);
    },
  });
  // ...
}
```

Three problems. First, `setDragging` and `onDismiss` are JS functions called from callbacks that run on the UI runtime, which crashes; they need `scheduleOnRN(setDragging, true)` and `scheduleOnRN(onDismiss)`. Second, `dragging` is set in `onBegin` but cleared in `onDeactivate`, which never fires if the gesture fails without activating (a vertical scroll, a tap), so `dragging` sticks at true; clear it in `onFinalize`. Third, holding `dragging` in React state re-renders the card on every drag start and end; if it only drives visuals (a shadow, a scale), a shared value is better. The dismiss decision should also consider velocity, not just distance, so a quick flick dismisses.

### Q10. How do you implement pinch to zoom around the focal point?

A naive `scale.value = e.scale` zooms around the view's centre, so the content slides away from the fingers. To keep the point under the fingers fixed, combine scale with translation. Each update, compute the incremental scale (`scaleChange` in v3), the focal point relative to the view's centre in the current translated space, and shift the translation by the focal offset multiplied by `(increment - 1)` in the opposite direction. Then apply transforms in the order translate, then scale.

The details that separate a good answer: clamp the scale with a little rubber banding beyond the limits and animate back on release; only allow panning when zoomed in; clamp translation so the image edges stay outside the frame; add momentum with `withDecay` using `clamp`; and when the zoomable image lives in a horizontal pager, coordinate so the pager only takes horizontal drags when the image is at its edge or not zoomed.

### Q11. Design a bottom sheet with snap points and a scrollable list inside. What are the hard parts?

The sheet position is a shared value (`translateY`), driven by a pan gesture, released with a spring to the nearest snap point based on a velocity projection. The hard part is the hand-off with the inner scroll view. I run the sheet's pan simultaneously with the scroll view's native gesture and decide per frame who moves: if the sheet is fully expanded and the content is scrolled (or the finger moves up), the sheet stays and the content scrolls; otherwise the sheet moves and the content is pinned at offset 0 with `scrollTo`. On release, a downward fling at the top of the content collapses the sheet.

Beyond that: keyboard avoidance for inputs inside the sheet, dynamic heights, a backdrop, Android back handling, accessibility (focus moves into the sheet, an accessible close action, `accessibilityViewIsModal` on iOS), and reduce motion. Then the senior decision: for standard sheets I prefer the native sheet (`presentation: 'formSheet'` with detents in React Navigation's native stack), which gives platform behaviour and accessibility for free; I build or adopt a JS sheet only when the design needs interactions the native one cannot provide.

### Q12. How do you decide where a released gesture should snap?

Use the release velocity, not just the position. Project the final position as `position + velocity * k`, where `k` is a decay factor (around 0.1 to 0.2 seconds works for most sheets and cards, or use the exact decay distance formula for a given deceleration), then pick the nearest snap point to the projection. Animate there with `withSpring` passing the release velocity, so the motion continues smoothly instead of restarting from zero speed.

For "dismiss or return" decisions, combine thresholds: dismiss if the projected position passes the threshold, even if the finger itself did not. That is what makes a quick flick feel responsive and a slow drag feel controlled. Native platforms do the same: UIKit's scroll view uses deceleration-rate projection to pick a page.

### Q13. Can you use Gesture Handler without Reanimated?

Yes, in two ways. With `runOnJS: true` (and `disableReanimated: true` if Reanimated is not needed at all), callbacks run on the JS thread like normal functions. That is fine for discrete gestures such as a long press opening a menu, but continuous gestures will lag when JS is busy.

The second way is Gesture Handler's Animated integration: set `useAnimated: true` and pass an `Animated.event` mapping `nativeEvent.handlerData.translationX` to an `Animated.Value` with `useNativeDriver: true`. Native code then maps the gesture to the value without JavaScript. Releasing with physics still needs a JS callback to start the spring, so the release can be a frame late; for interactions where release matters, Reanimated remains the better tool.

### Q14. When would you reach for React Native Skia?

When the UI is drawing rather than a hierarchy of views: charts with scrubbing, custom progress rings and gauges, signature and drawing pads, particle effects and confetti, image filters and shaders, or any effect with hundreds of moving elements. One Skia canvas draws all of it on the GPU, and Reanimated shared values can be passed directly as Skia props, so a gesture can drive a drawing at full frame rate without creating hundreds of animated views.

The trade-offs I mention: binary size, the canvas is one accessibility element so I must label it and offer an accessible alternative (a summary, or adjustable actions), hit testing and text layout are manual, and the API evolves (current 2.x releases build immutable paths through `Skia.PathBuilder`). For a few simple shapes, `react-native-svg` or plain views are easier.

### Q15. How would you make a gesture-driven component accessible?

Every gesture must have a non-gesture equivalent. Swipe actions are also available as `accessibilityActions` on the row. A slider built from a pan gesture uses `accessibilityRole="adjustable"` with `accessibilityValue` and handles `increment` and `decrement` actions. A bottom sheet has an accessible close action, moves focus into itself, and on iOS marks itself modal. Drag-to-reorder offers "move up" and "move down" actions. Charts drawn in Skia have a label and a text summary or an adjustable scrubber.

I also respect reduce motion (shorter or no spring overshoot), keep touch targets at least 44 points, and test with VoiceOver and TalkBack, because a gesture that a screen reader cannot perform does not exist for those users.

### Q16. What does this do, and why?

```tsx
const tap = useTapGesture({ onActivate: () => { 'worklet'; console.log('tap'); } });
const pan = usePanGesture({ onUpdate: (e) => { x.value = e.translationX; } });
const gesture = useCompetingGestures(tap, pan);
```

A quick tap logs "tap"; a drag moves the view and does not log. In a race, the first gesture to activate wins and the others are cancelled. A tap activates when the finger lifts within its limits (500 ms by default; movement is only limited if you set `maxDistance` or `maxDeltaX`/`maxDeltaY`); a pan activates once the finger moves past its minimum distance. If the finger moves first, the pan activates and the tap is cancelled; if it lifts first, the tap activates. This is also roughly what happens with no composition at all on the same view, but declaring it makes the intent explicit and stops surprises when someone later adds a third gesture.

### Q17. How do native sheets compare with JavaScript sheets, and how do you choose?

Native sheets (`UISheetPresentationController` on iOS, Material bottom sheets on Android, exposed through React Navigation's native stack as `presentation: 'formSheet'` with detents) give you platform physics, the system grabber, correct keyboard and safe area behaviour, accessibility focus handling and back gestures for free, and they run entirely natively. Their limits are customisation (detent shapes, custom backdrops, unusual in-sheet interactions) and some platform differences you must accept.

JavaScript sheets built on Gesture Handler and Reanimated give total control over visuals and interactions and identical behaviour on both platforms, at the cost of code you own: nested scrolling, keyboard, accessibility, back handling and edge cases. My default is native for standard flows (filters, pickers, confirmation), and a maintained JS library for designs that truly need it, chosen after checking that it supports our Gesture Handler and Reanimated majors.

### Q18. How do you test gesture-driven components?

At the unit level, Gesture Handler ships Jest utilities in `react-native-gesture-handler/jest-utils`: `fireGestureHandler` sends a sequence of state and payload events to a gesture found by component or by `getByGestureTestId` (gestures accept a `testID` in their config), and `createGestureController` gives finer control. Combined with Reanimated's Jest helpers, that verifies wiring: a swipe past the threshold calls `onDismiss`, a short one does not.

The feel of a gesture (thresholds, velocity, conflicts with scrolling) can only be validated on devices: end-to-end tests with Detox or Maestro for the main flows (covered in the End-to-End Testing topic), plus a manual checklist on a low-end Android and an older iPhone before release. I also keep gesture constants (thresholds, projection factors) in one module so designers can tune them.

### Q19. A swipeable card stack drops frames only on low-end Android. How do you debug it?

Confirm which thread drops frames: if JS frames are fine and UI frames drop, the work on the UI thread is too heavy. Common causes in a card stack: every card in the stack has its own animated style reading the same gesture values; large images decoded at full resolution; heavy shadows and `elevation` on animated views; layout props animated instead of transforms; and `onUpdate` doing more than writing shared values.

Fixes: animate only the top one or two cards and render the rest static; resize images to display size (and use a caching image component); replace expensive shadows with a pre-rendered image or a simpler elevation; keep all motion in transforms and opacity; and try Reanimated's synchronous UI props flags for non-layout props after testing touch behaviour. If the design needs many moving elements, draw the decorative parts with Skia.

### Q20. Your team wants a drag-to-reorder list. What approach would you recommend?

First I would ask whether a "move up/down" edit mode or a long-press menu is enough, because drag-to-reorder in a virtualised list is one of the hardest interactions to get right. If it is required, I would use a maintained library built on Gesture Handler and Reanimated rather than writing one, and check its support for our versions and list component.

If we build it: a long press activates the drag (`activateAfterLongPress` on a pan, or a long press racing with the list's scroll), the dragged item is lifted into an overlay layer that follows the finger on the UI thread, the list auto-scrolls when the finger nears an edge (`scrollTo` from a frame callback), the drop index is computed from positions in a shared value, other items shift with layout animations, and the new order is committed to React state only on drop through `scheduleOnRN`. Accessibility gets move actions, and reorders are persisted optimistically with rollback on failure.

### Q21. How does Gesture Handler compare with gesture handling in SwiftUI and Flutter?

SwiftUI attaches gestures with modifiers and composes them with `.simultaneousGesture`, `.highPriorityGesture`, `.exclusively(before:)` and `.sequenced(before:)`; state flows through `@GestureState`. Flutter's `GestureDetector` creates recognisers that enter the gesture arena, where they compete for the pointer and the arena picks a winner; you customise with `RawGestureDetector` and custom recognisers.

Gesture Handler is closest to UIKit underneath (states, activation, failure requirements) with declarative composition similar to SwiftUI, and its default competition behaves like Flutter's arena. The React Native-specific part is threading: callbacks run as worklets on the UI thread, separate from the JS thread where React runs, so the boundary between gesture code and app code is explicit, which neither SwiftUI nor Flutter makes you think about.

## Problem solving

### Problem 1: A pull-down-to-dismiss image viewer

A full-screen image viewer should follow the finger vertically, fade the black backdrop as the image moves away from centre, and dismiss (calling `onClose`) when released past 150 points or flicked down faster than 1000 points per second; otherwise it springs back. Horizontal movement should be ignored.

#### Solution

```tsx
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

export function ImageViewer({ uri, onClose }: { uri: string; onClose: () => void }) {
  const { height } = useWindowDimensions();
  const y = useSharedValue(0);

  const pan = usePanGesture({
    activeOffsetY: [-10, 10], // vertical intent activates
    failOffsetX: [-20, 20],   // clearly horizontal motion fails (leaves room for a pager)
    onUpdate: (e) => {
      y.value += e.changeY; // a delta, so grabbing it mid-spring does not jump
    },
    onDeactivate: (e) => {
      const flickedDown = e.velocityY > 1000;
      const shouldClose = !e.canceled && (flickedDown || Math.abs(y.value) > 150);
      if (shouldClose) {
        const direction = flickedDown ? 1 : Math.sign(y.value);
        y.value = withTiming(direction * height, { duration: 180 }, (finished) => {
          if (finished) scheduleOnRN(onClose);
        });
      } else {
        y.value = withSpring(0, { velocity: e.velocityY });
      }
    },
  });

  const backdrop = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(y.value), [0, 300], [1, 0.2], 'clamp'),
  }));
  const image = useAnimatedStyle(() => ({
    transform: [
      { translateY: y.value },
      { scale: interpolate(Math.abs(y.value), [0, 300], [1, 0.85], 'clamp') },
    ],
  }));

  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'black' }, backdrop]} />
      <GestureDetector gesture={pan}>
        <Animated.Image source={{ uri }} resizeMode="contain" style={[StyleSheet.absoluteFill, image]} />
      </GestureDetector>
    </View>
  );
}
```

Discussion points: velocity and distance thresholds together; `failOffsetX` leaves horizontal swipes to a parent pager; the close callback only runs when the exit animation finished; scale and opacity communicate progress. Follow-ups: add an accessible close button, honour reduce motion by skipping the scale, and make it a shared element transition back to the thumbnail with Reanimated 4.8 or newer.

### Problem 2: A custom slider that is accessible

Build a horizontal slider from 0 to 100 with a draggable thumb, a tap on the track to jump, and an `onChange` called only when the user releases. It must work with screen readers.

#### Solution

```tsx
import { useEffect, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  useTapGesture,
  useCompetingGestures,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

const THUMB = 28;

export function Slider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [width, setWidth] = useState(0);
  const pos = useSharedValue(0); // thumb x in points
  const w = useSharedValue(0);   // track width mirrored for worklets

  const onLayout = (e: LayoutChangeEvent) => {
    const tw = e.nativeEvent.layout.width - THUMB;
    setWidth(tw);
    w.value = tw;
  };

  // Place the thumb after layout, and again whenever the parent changes `value`.
  useEffect(() => {
    pos.value = (value / 100) * width;
  }, [value, width, pos]);

  const commit = (x: number) => {
    'worklet';
    const clamped = Math.max(0, Math.min(w.value, x));
    pos.value = clamped;
    scheduleOnRN(onChange, Math.round((clamped / (w.value || 1)) * 100));
  };

  const pan = usePanGesture({
    onUpdate: (e) => {
      pos.value = Math.max(0, Math.min(w.value, e.x - THUMB / 2));
    },
    onDeactivate: (e) => commit(e.x - THUMB / 2),
  });
  const tap = useTapGesture({ onActivate: (e) => commit(e.x - THUMB / 2) });
  const gesture = useCompetingGestures(pan, tap);

  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: pos.value }] }));
  const fill = useAnimatedStyle(() => ({ width: pos.value + THUMB / 2 }));

  const step = (delta: number) => {
    onChange(Math.max(0, Math.min(100, value + delta))); // the effect moves the thumb
  };

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Volume"
      accessibilityValue={{ min: 0, max: 100, now: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 10 : -10)}
    >
      <GestureDetector gesture={gesture}>
        <View style={styles.track} onLayout={onLayout}>
          <Animated.View style={[styles.fill, fill]} />
          <Animated.View style={[styles.thumb, thumb]} />
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 44, justifyContent: 'center' },
  fill: { position: 'absolute', height: 4, borderRadius: 2, backgroundColor: '#4263eb' },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: 'white', elevation: 3 },
});
```

Points to raise: the `commit` helper needs `'worklet'` because it is called from callbacks but defined outside the config; the track width is mirrored into a shared value because a worklet captures a copy of React state from the render that created it; `onChange` fires only on release to avoid re-rendering the parent 120 times a second; the 44-point track keeps a usable touch target; the adjustable role gives VoiceOver and TalkBack swipe-up and swipe-down control. Animating `width` on the fill is a small layout animation; a `scaleX` transform with `transformOrigin: 'left'` would avoid the layout pass.

### Problem 3: Two gestures, one conflict

A horizontally paged gallery (a horizontal `ScrollView` with `pagingEnabled`) contains zoomable images like the one in Code examples. Users complain: when zoomed in, dragging to look at the right side of the image flips to the next page instead. Describe the fix.

#### Solution

The image's pan and the pager's native scroll gesture compete, and the scroll view wins horizontal drags. The fix is to make the pager defer to the image while it is zoomed, and to let the pager take over only when the image is at its edge.

1. Use Gesture Handler's `ScrollView` for the pager so it participates in relations.
2. Give the image pan a shared value `enabled` (config properties accept shared values) that is true only when `scale > 1`. When disabled, the pan cannot claim the touch, so the pager pages normally at scale 1.
3. When enabled, make the pager wait for the image pan: `requireToFail` from the pager to the image pan, or `block` from the image pan to the pager. Then horizontal drags pan the image.
4. In the image pan's `onUpdate`, detect when the translation is clamped at the left or right edge and the finger keeps pushing outward; at that point, fail the image gesture so the pager can take over. A manual-activation design with `GestureStateManager.fail(handlerTag)` gives that control, or simpler: on release at the edge with outward velocity, programmatically `scrollTo` the next page.
5. Double tap to zoom out stays exclusive with the image's single tap (toggle chrome).

The senior part of the answer is naming the trade-off: perfect native-feeling hand-off at the edge is fiddly; many production apps accept "zoomed images do not page; zoom out to swipe", which is simpler and predictable. Agree the behaviour with design before writing the hard version.

## Recap

- `PanResponder` handles touches on the JS thread; Gesture Handler recognises gestures natively and delivers events to UI-thread worklets.
- Gesture Handler 3 (May 2026, 3.5.x now) uses hooks (`usePanGesture`, `useTapGesture`, ...), requires the New Architecture and React Native 0.82+, and keeps the v2 builder API as legacy; v3 and v2 gestures cannot be related.
- Callbacks: `onBegin`/`onFinalize` always pair; `onActivate`/`onDeactivate` only for activated gestures; `onUpdate` carries `change*` deltas.
- Inline callbacks are worklets; imported and memoized functions need `'worklet'`; use `scheduleOnRN` for React work; `runOnJS: true` and `disableReanimated` for JS-only gestures; `useAnimated` for core Animated.
- Activation criteria (`activeOffsetX`, `failOffsetY`, `minDistance`) and relations (`simultaneousWith`, `requireToFail`, `block`, plus simultaneous, exclusive and competing hooks) resolve conflicts.
- Snap with velocity projection and springs that inherit release velocity.
- Prefer native sheets for standard flows; JS sheets mean owning nested scroll, keyboard and accessibility.
- `ReanimatedSwipeable` for swipe actions, `Touchable` for buttons in gesture-heavy surfaces, and accessibility actions for every gesture.
- Skia draws charts, effects and many moving elements in one canvas driven by shared values; label it for accessibility and watch binary size.
