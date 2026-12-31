---
title: Refs & Imperative APIs
summary: useRef as a mutable box that survives renders, refs versus state, when React attaches and detaches refs, callback refs and React 19 ref cleanup, ref as a prop, useImperativeHandle, and React Native native refs with DOM-like node APIs and layout measurement.
level: core
tags: [react, react-native, useref, refs, useimperativehandle, measure, layout, textinput]
checked: 2026-12-23
---

## Overview

React is declarative: you describe the UI for the current state and React makes the screen match. Some things do not fit that model. Focusing a `TextInput`, scrolling a list to an item, measuring where a view ended up, holding a timer id, an `AbortController` or a third-party SDK instance: these are **imperative** operations or **mutable values** that do not affect what is rendered.

**Refs** are React's escape hatch for them. `useRef(initial)` returns an object `{ current: initial }` that is the **same object on every render** and that you can mutate freely. Changing `ref.current` does **not** re-render. When you pass a ref to a host component such as `<TextInput ref={inputRef} />`, React puts the native instance in `ref.current` after mounting, so you can call methods on it.

Interviewers use refs to test several things at once:

- Do you know the difference between a ref and state, and when each is right?
- Do you know when `ref.current` is set and when it is `null`?
- Do you know React 19's changes: `ref` as a normal prop (no more `forwardRef`), ref cleanup functions, `useRef` requiring an argument in TypeScript?
- Can you expose a limited imperative API with `useImperativeHandle` instead of leaking internals?
- In React Native: can you focus inputs, scroll lists, and measure layout correctly, and do you know the DOM-like node APIs added in 0.82 and the `*Instance` ref types of the strict TypeScript API?

> [!NOTE]
> **Coming from Flutter or iOS:** a ref to a host component plays the role of a `FocusNode`, `ScrollController` or `TextEditingController` in Flutter, or a `@FocusState` binding and `ScrollViewReader` proxy in SwiftUI: a handle for imperative commands. A ref holding a mutable value is like a plain field on a Flutter `State` object that you change without calling `setState`, or a non-`@State` property on a UIKit view controller. Measuring with a ref is the React Native equivalent of `GlobalKey.currentContext.findRenderObject()` or reading `frame` and `convert(_:to:)` in UIKit.

## How it works under the hood

### `useRef` is a box stored on the fiber

On the first render `useRef(initial)` creates `{ current: initial }` and stores it in the component's hook list. On every later render it returns the **same object**, ignoring the argument. That is all: no subscription, no comparison, no scheduling.

So a ref:

- **Persists across renders** like state.
- **Is mutable**: you assign `ref.current = x` directly.
- **Does not trigger a render** when changed, unlike state.
- **Is per component instance**: each mounted instance has its own box, unlike a module-level variable shared by all instances.

### Refs versus state

| | `useState` | `useRef` |
| --- | --- | --- |
| Survives re-renders | Yes | Yes |
| Changing it re-renders | Yes, through the setter | No |
| How you change it | `setX(next)`, takes effect next render | `ref.current = next`, takes effect immediately |
| Value during a render | A snapshot, constant for that render | Whatever was last written, can change at any time |
| Safe to read during render | Yes | No (except lazy initialisation) |
| Use for | Anything that affects what is displayed | Values that do not affect output: ids, instances, previous values, native handles |

The rule of thumb: if the value appears in the JSX, or something in the JSX depends on it, it is state. If only event handlers and effects need it, it can be a ref.

### Do not read or write refs during render

Render must be pure. Reading `ref.current` during render makes the output depend on a mutable value React cannot see, so the screen can show stale data and concurrent rendering can produce inconsistent results. Writing during render is a side effect that runs twice in Strict Mode and possibly several times in concurrent renders. The React Compiler assumes refs are only accessed outside render and its lint rules flag violations.

The one accepted exception is **lazy initialisation**, which is idempotent:

```tsx
// Create an expensive object once per component instance.
const playerRef = useRef<AudioPlayer | null>(null);
if (playerRef.current === null) {
  playerRef.current = new AudioPlayer(); // runs once per mounted instance
}
```

### Refs to host components: when `current` is set

When you pass a ref object to a host component (`View`, `TextInput`, `ScrollView` and so on), React manages `ref.current`:

- During the **render** phase, `current` is not yet set for a new component: on the first render it is still `null`.
- During the **commit**, React attaches refs in the layout phase, children before parents, so by the time a component's `useLayoutEffect` and `useEffect` run, refs to the host views it rendered are set.
- When the host component **unmounts** (or the ref is moved to a different element), React sets `current` back to `null` during the mutation phase.

```mermaid
sequenceDiagram
  participant R as Render
  participant M as Commit mutation
  participant L as Commit layout
  participant E as Passive effects
  R->>R: inputRef.current is null on first render
  M->>M: host views created, old refs detached
  L->>L: refs attached, then useLayoutEffect runs
  E->>E: useEffect runs, refs are available
```

That is why code that focuses an input on mount belongs in an effect, and why event handlers can safely use refs: by the time the user can press anything, the commit has happened.

### Callback refs

Instead of a ref object you can pass a function. React calls it with the instance when the element is attached, and with `null` when it is detached:

```tsx
<View ref={(node) => { /* node is the host instance, or null on detach */ }} />
```

Callback refs are useful when you need to **react** to the node appearing (for example to measure it, or to register it in a map keyed by id), or when one component manages refs for a dynamic list of children.

An inline callback ref is a new function on every render. React treats a changed ref like a re-attach: it calls the old one with `null` and the new one with the node, on every commit. That is usually harmless but surprising in logs. A stable function (declared outside the component, memoised with `useCallback`, or produced by the React Compiler) is called only on attach and detach.

### Ref cleanup functions (React 19)

Since React 19, a callback ref may return a **cleanup function**. If it does, React calls the cleanup on detach instead of calling the ref with `null`:

```tsx
<View
  ref={(node) => {
    registry.set(id, node);       // attach
    return () => {
      registry.delete(id); // detach: React will not call the ref with null
    };
  }}
/>
```

This pairs setup and teardown the same way effects do. Two consequences: TypeScript now rejects callback refs that implicitly return a value (`ref={(n) => (saved = n)}` must become `ref={(n) => { saved = n; }}`), and the cleanup itself must not return a value either, and in Strict Mode development React 19 calls ref callbacks twice on mount (attach, cleanup, attach) to verify the cleanup.

### `ref` is a prop in React 19

Before React 19, `ref` was special: it was not passed to function components, so a component that wanted to forward a ref to its inner `TextInput` had to be wrapped in `forwardRef`. Since React 19 a function component receives `ref` in its props like any other prop and can pass it on:

```tsx
import type { Ref } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import type { TextInputInstance } from 'react-native';

type FieldProps = TextInputProps & { label: string; ref?: Ref<TextInputInstance> };

// React 19: no forwardRef needed.
export function Field({ label, ref, ...inputProps }: FieldProps) {
  return <TextInput ref={ref} accessibilityLabel={label} {...inputProps} />;
}
```

`forwardRef` still works, and React plans to deprecate it in a future version. `element.ref` is deprecated in favour of `element.props.ref`. `key` is still not a prop.

### `useImperativeHandle`: exposing a small API

Sometimes a parent should be able to command a child ("focus", "shake", "play"), but you do not want to expose the child's whole native instance. `useImperativeHandle(ref, createHandle, deps)` lets the component decide what the parent's ref receives:

```tsx
useImperativeHandle(ref, () => ({
  focus: () => inputRef.current?.focus(),
  shake: () => runShakeAnimation(),
}), []);
```

The parent's `ref.current` becomes that object, not the `TextInput`. This keeps the contract small and stable: you can change the internals without breaking callers. Imperative handles should be the exception: prefer props (`autoFocus`, `isPlaying`, `selectedIndex`) when the thing can be expressed as state.

### Native refs in React Native

A ref on a host component points to a **host instance**: React Native's JavaScript object for the native view. Its API changed in 0.82.

- **Since React Native 0.82**, native refs are **element nodes** that implement a subset of the web DOM API: traversal (`parentNode`, `parentElement`, `childNodes`, `children`, `firstChild`, `nextSibling` and so on), `getBoundingClientRect()`, `offsetWidth`, `offsetHeight`, `clientWidth`, `scrollTop` (for scroll views), `ownerDocument` (a document node for the React Native root, with `getElementById` that matches `id` or `nativeID`), `contains()`, `focus()` and `blur()`. `Text` renders text nodes you can reach through `childNodes`.
- The **legacy methods** remain for backward compatibility: `measure`, `measureInWindow`, `measureLayout` and `setNativeProps`.
- Components also keep their own imperative methods: `TextInput` has `focus()`, `blur()`, `clear()`, `isFocused()`; `ScrollView` has `scrollTo()` and `scrollToEnd()`; `FlatList` has `scrollToIndex()`, `scrollToOffset()`, `scrollToEnd()`.

**Typing refs.** Since React Native 0.87 the **strict TypeScript API** is the default. Built-in components are typed as functions, so a component name is no longer a valid ref type: `useRef<View>(null)` must become `useRef<ViewInstance>(null)`. There is an `*Instance` type for each core component that supports refs: `ViewInstance`, `TextInputInstance`, `ScrollViewInstance`, `FlatListInstance`, `PressableInstance`, `ImageInstance` and others. `React.ComponentRef<typeof View>` still works and gives the same type. (Projects can temporarily opt out of the strict API, but the opt-out is planned for removal.)

### Measuring layout

There are five ways to find out where a view is and how big it is:

| API | When it fires | Coordinates | Notes |
| --- | --- | --- | --- |
| `onLayout` prop | After layout, and whenever layout changes | `x`, `y` relative to the parent; `width`, `height` | Declarative, no ref needed. Fires asynchronously as an event |
| `ref.current.measure(cb)` | When you call it | Size plus `pageX`, `pageY` relative to the root view | Callback-based legacy method |
| `ref.current.measureInWindow(cb)` | When you call it | Relative to the window | Useful for overlays in a `Modal` or a portal |
| `ref.current.measureLayout(relativeTo, onSuccess, onFail)` | When you call it | Relative to another native view you pass | For positions inside a scroll container |
| `ref.current.getBoundingClientRect()` | When you call it, returns synchronously | A `DOMRect`, like on the web | Since 0.82 |

With the New Architecture, layout is computed synchronously by Fabric in C++, so measuring in `useLayoutEffect` returns the committed layout, and a state update in that layout effect is applied before the frame is shown. That makes tooltips, popovers and "scroll to the selected item on first render" flicker-free. `onLayout` remains the simplest option when you just need a size to render with and one extra frame is acceptable.

### `setNativeProps` and direct manipulation

`setNativeProps` changes a native view's props without a React render. It used to be the performance escape hatch for animations driven from JavaScript. Today it is a legacy method: it bypasses React, so what it set stays until React sends a new value for that same prop, and the values are invisible to React state, which makes bugs hard to find. For per-frame updates, use `Animated` with the native driver or Reanimated, which run on the UI thread (covered in the animations section). For everything else, use state.

## Code examples

### Focus management in a form

```tsx
import { useRef } from 'react';
import { Button, StyleSheet, TextInput, View } from 'react-native';
import type { TextInputInstance } from 'react-native';

export function AddressForm({ onSubmit }: { onSubmit: () => void }) {
  // One ref per input that another field needs to focus.
  const cityRef = useRef<TextInputInstance>(null);
  const postcodeRef = useRef<TextInputInstance>(null);

  return (
    <View style={styles.form}>
      <TextInput
        placeholder="Street"
        returnKeyType="next"
        // Keep the keyboard open while moving to the next field (submitBehavior replaces
        // the blurOnSubmit prop, which was removed in React Native 0.89).
        submitBehavior="submit"
        onSubmitEditing={() => cityRef.current?.focus()}
      />
      <TextInput
        ref={cityRef}
        placeholder="City"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => postcodeRef.current?.focus()}
      />
      <TextInput
        ref={postcodeRef}
        placeholder="Postcode"
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        onSubmitEditing={onSubmit}
      />
      <Button title="Save" onPress={onSubmit} />
    </View>
  );
}

const styles = StyleSheet.create({ form: { gap: 12, padding: 16 } });
```

### Values that must not re-render: timers, controllers, previous values

```tsx
import { useEffect, useRef, useState } from 'react';

// `save` must be stable (module-level or memoised), or every render restarts the timer.
export function useAutosave(text: string, save: (text: string, signal: AbortSignal) => Promise<void>) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null); // shown in UI: state
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    // Debounce: save 800 ms after the last change, replacing a save still in flight.
    timerRef.current = setTimeout(() => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      save(text, controller.signal)
        .then(() => {
          if (controller.signal.aborted) return; // a newer save replaced this one
          setLastSavedAt(new Date());
          setSaveFailed(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSaveFailed(true); // show "Not saved"
        });
    }, 800);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [text, save]);

  // A save in flight is left to finish on unmount, but an edit from the last 800 ms is
  // dropped: a real editor also flushes on blur or when leaving the screen.
  return { lastSavedAt, saveFailed };
}

// The previous value of a prop or state, read in effects or handlers.
export function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined); // React 19 types: useRef needs an argument
  useEffect(() => {
    ref.current = value; // written after commit, never during render
  });
  return ref.current; // note: reading during render; acceptable only for display of the prior commit
}
```

`usePrevious` is the classic example people ask about, and it is also a good discussion point: it reads a ref during render, which the React Compiler's rules discourage. When you only need to react to a change, compare in an effect or store the previous value in state alongside the current one (the "adjust state when a prop changes" pattern).

### Scrolling a chat to the latest message

```tsx
import { useRef } from 'react';
import { FlatList, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import type { FlatListInstance } from 'react-native';

type Message = { id: string; text: string; mine: boolean };

export function ChatList({ messages }: { messages: Message[] }) {
  const listRef = useRef<FlatListInstance>(null);
  // Not shown in UI, only read in handlers: a ref, not state.
  const isNearBottomRef = useRef(true);

  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    isNearBottomRef.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 80;
  }

  return (
    <FlatList
      ref={listRef}
      data={messages}
      keyExtractor={(m) => m.id}
      renderItem={({ item }) => <Bubble message={item} />}
      onScroll={onScroll}
      scrollEventThrottle={16}
      // Follow new messages only if the user was already at the bottom.
      onContentSizeChange={() => {
        if (isNearBottomRef.current) listRef.current?.scrollToEnd({ animated: true });
      }}
    />
  );
}
```

Chat lists are often rendered inverted (`inverted` prop) so the newest message sits at offset 0, which avoids most of this code; the trade-offs are covered in the lists topic.

### Measuring with the DOM-like API and the legacy API

```tsx
import { useLayoutEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type { ViewInstance } from 'react-native';

export function MeasuredBanner({ message }: { message: string }) {
  const ref = useRef<ViewInstance>(null);
  const [twoLines, setTwoLines] = useState(false);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;

    // React Native 0.82+: synchronous, web-style.
    const rect = node.getBoundingClientRect();
    setTwoLines(rect.height > 50); // 24 of padding plus more than one line; committed before the frame is shown

    // Legacy, still supported: callback-based.
    node.measure((x, y, width, height, pageX, pageY) => {
      console.log('legacy measure', { width, height, pageX, pageY });
    });
  }, [message]);

  return (
    <View ref={ref} style={{ padding: 12, backgroundColor: twoLines ? '#fef3c7' : '#ecfdf5' }}>
      <Text>{message}</Text>
    </View>
  );
}

// Declarative alternative when one extra frame is fine.
export function SizedBox() {
  const [width, setWidth] = useState(0);
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Text>{width > 360 ? 'Wide layout' : 'Compact layout'}</Text>
    </View>
  );
}
```

### A ref map for jump-to-section

```tsx
import { useRef } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { ScrollViewInstance } from 'react-native';

type Section = { id: string; title: string; body: string };

export function Handbook({ sections }: { sections: Section[] }) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  // Offsets are only read in a handler, never rendered: a ref, not state.
  // One Map instead of one useRef per section (hooks cannot be called in a loop).
  const offsets = useRef(new Map<string, number>());

  function scrollToSection(id: string) {
    const y = offsets.current.get(id);
    if (y !== undefined) scrollRef.current?.scrollTo({ y, animated: true });
  }

  return (
    <ScrollView ref={scrollRef}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 16 }}>
        {sections.map((s) => (
          <Text key={s.id} onPress={() => scrollToSection(s.id)} accessibilityRole="link">
            {s.title}
          </Text>
        ))}
      </View>
      {sections.map((s) => (
        <View
          key={s.id}
          // y is relative to the parent, here the scroll content container.
          onLayout={(e) => offsets.current.set(s.id, e.nativeEvent.layout.y)}
          style={{ padding: 16 }}
        >
          <Text style={{ fontWeight: '700' }}>{s.title}</Text>
          <Text>{s.body}</Text>
        </View>
      ))}
    </ScrollView>
  );
}
```

`onLayout` records each section's offset whenever layout changes, so the map stays correct when text wraps differently on rotation. The alternative is a callback ref per section and `measureLayout` against the scroll content when the user taps; a `ScrollView` ref gives access to its inner native nodes through `getNativeScrollRef()` and `getInnerViewRef()` for that kind of measurement. The OTP problem below shows a callback-ref registry with React 19 ref cleanup.

## Pitfalls and interview traps

> [!TRAP]
> Using a ref for a value shown on screen. `countRef.current += 1` changes the value but nothing re-renders, so the UI is stale until something else triggers a render. If it is displayed, it is state.

> [!TRAP]
> Reading `inputRef.current` during the first render and expecting the native instance. Refs are attached in the commit, so on the first render `current` is `null`. Use the ref in effects or event handlers.

> [!WARNING]
> Writing to refs during render (`latestRef.current = value` in the component body). It is a side effect: it runs twice in Strict Mode and can run for renders that are never committed in concurrent mode, leaving the ref ahead of what is on screen. Write in an effect or event handler; for "latest callback" use `useEffectEvent`.

> [!TRAP]
> Still reaching for `forwardRef` in new React 19 code, or saying "function components cannot receive refs". Since React 19, `ref` is a normal prop for function components.

> [!TRAP]
> `useRef<View>(null)` under React Native's strict TypeScript API (default since 0.87). Built-in components are typed as functions, so this fails; use `ViewInstance`, `TextInputInstance` and the other `*Instance` types, or `React.ComponentRef<typeof View>`.

> [!WARNING]
> Callback refs that implicitly return a value, such as `ref={(n) => (saved = n)}`. In React 19 a returned function is treated as a cleanup, and TypeScript rejects other return values. Use a block body.

> [!TRAP]
> Calling hooks in a loop to get one ref per list item (`items.map(() => useRef())`). It breaks the rules of hooks. Use one ref holding a `Map`, populated by callback refs.

> [!WARNING]
> Using `setNativeProps` for animation or to "avoid re-renders". It fights React: the value stays until React sends that prop again, and the state is invisible to React. Use the native driver, Reanimated, or state.

## Interview questions

### Q1. What is a ref, and how is it different from state?

A ref is a mutable object `{ current }` that React stores on the component's fiber and returns unchanged on every render. You read and write `current` directly, and changing it does not cause a render. State is also preserved across renders, but you change it through a setter, the new value appears only in the next render, and changing it re-renders the component.

So the choice is about whether the value affects what is displayed. If the UI depends on it, it must be state, or the screen goes stale. If only event handlers and effects use it, such as a timer id, an `AbortController`, a native instance, a "has the user scrolled" flag, or an SDK object, a ref avoids pointless renders. Refs are also not snapshots: a ref read in a closure always gives the latest value, which is why they are used to work around stale closures, with care.

### Q2. What does this print and show after pressing the button three times?

```tsx
function Clicker() {
  const countRef = useRef(0);
  const [, setTick] = useState(0);
  console.log('render', countRef.current);
  return (
    <Pressable
      onPress={() => {
        countRef.current += 1;
        console.log('pressed', countRef.current);
        if (countRef.current === 3) setTick((t) => t + 1);
      }}
    >
      <Text>{countRef.current}</Text>
    </Pressable>
  );
}
```

```text
render 0
pressed 1
pressed 2
pressed 3
render 3
```

The ref changes immediately on each press, so the handler logs 1, 2 and 3, but no render happens for the first two presses and the text still shows 0. On the third press the state update causes a render, which reads the current ref value 3 and shows it. This shows both properties of refs: immediate mutation and no re-render. It also shows why reading refs in render is risky: the displayed value only updated because an unrelated state change happened to trigger a render.

### Q3. When is `ref.current` set for a host component, and when is it `null`?

It is `null` during the first render, because the native view does not exist yet. React attaches refs during the commit's layout phase, children before parents, so by the time the component's layout effects and effects run, `ref.current` holds the host instance. In event handlers it is always set while the component is mounted. When the element unmounts, or the ref moves to another element, React detaches it during the mutation phase and sets `current` back to `null` (or, for a callback ref with a cleanup, calls the cleanup).

The practical consequences: focus on mount from an effect, not from render; use optional chaining (`ref.current?.focus()`) in callbacks that might run after unmount, such as a delayed timeout; and if an element is conditionally rendered, the ref is `null` while it is hidden.

### Q4. What changed about refs in React 19?

Three things that matter day to day. First, `ref` is a regular prop for function components, so `forwardRef` is no longer needed: a component destructures `ref` and passes it to a child. `forwardRef` still works and React plans to deprecate it. Second, callback refs can return a cleanup function, which React calls on detach instead of calling the ref with `null`, so attach and detach logic sit together, like an effect. Third, in TypeScript, `useRef` now requires an argument, all ref objects are mutable `RefObject`s (`MutableRefObject` is deprecated), and callback refs that implicitly return a value are rejected.

Two smaller changes: string refs, a class component feature, were removed, and `element.ref` is deprecated in favour of `element.props.ref`. In Strict Mode development, ref callbacks are also invoked twice on mount, to check that the cleanup is correct.

### Q5. What is a callback ref, and when would you use one instead of `useRef`?

A callback ref is a function passed as `ref`. React calls it with the instance when the element attaches and, without a cleanup, with `null` when it detaches. With a ref object you only get a box that React fills; with a callback you get notified at the exact moment the node appears or disappears.

I use callback refs when I need to do something with the node as it appears, such as measuring it, registering it in a map for a dynamic list, or attaching a third-party library to it; and when a single component needs refs for a variable number of children, since I cannot call `useRef` in a loop. With React 19 I return a cleanup from the callback to unregister, which keeps setup and teardown together.

### Q6. What does this print on mount and on one re-render, without Strict Mode?

```tsx
function Box({ label }: { label: string }) {
  return (
    <View
      ref={(node) => {
        console.log('ref', node ? 'attached' : 'null', label);
      }}
    >
      <Text>{label}</Text>
    </View>
  );
}
```

On mount: `ref attached A`. When the parent re-renders `Box` with `label="B"`: `ref null A`, then `ref attached B`.

The inline callback is a new function on every render. React treats a different ref function like a re-attachment: during the commit it detaches the old ref by calling it with `null`, which is the old closure and logs label A, and attaches the new one, which logs B. If the callback returned a cleanup function, React would call that cleanup instead of calling the old ref with `null`. With a stable callback, for example one created by `useCallback` or by the React Compiler, nothing would be logged on re-render.

### Q7. How do you let a parent focus a `TextInput` inside your custom component in React 19?

Accept `ref` as a prop and pass it to the `TextInput`: `function Field({ ref, ...props }: Props) { return <TextInput ref={ref} {...props} />; }`, with `ref?: Ref<TextInputInstance>` in the props type. The parent creates `useRef<TextInputInstance>(null)`, passes it to `<Field ref={...} />`, and calls `ref.current?.focus()`.

If I do not want the parent to have the whole `TextInput` instance, for example because the component also has a custom error animation and I want a stable API, I keep an internal ref to the `TextInput` and use `useImperativeHandle(ref, () => ({ focus, clear, shake }))` to expose only those methods. Before React 19 the same code needed `forwardRef`.

### Q8. What is `useImperativeHandle` for, and why should it be rare?

It customises what a parent receives through a ref: instead of the child's native instance, the parent gets an object you create, such as `{ focus(), scrollToTop(), play() }`. It takes the ref, a factory and dependencies, and React sets the parent's `ref.current` to the factory's result during the commit.

It is useful for components whose natural API includes commands: a video player's `seek`, a bottom sheet's `snapTo`, an OTP input's `clear`. It should be rare because it makes data flow imperative and harder to follow: the parent reaches into the child instead of passing props. If a behaviour can be described as state, such as `isOpen`, `selectedIndex` or `autoFocus`, I prefer a prop, and I keep imperative handles small and documented so the component can change internally without breaking callers.

### Q9. Why is it a problem to read or write refs during render?

Rendering must be a pure function of props, state and context. A ref is mutable data React does not track, so output that depends on it can be stale (nothing re-renders when the ref changes) and can differ between two renders of the same state. Writing during render is a side effect: it runs twice in Strict Mode, and in concurrent rendering it can run for a render that React later discards, so the ref then holds values that were never shown.

The React Compiler and its lint rules rely on this: they assume refs are only accessed in effects and event handlers, and flag violations. The accepted exception is lazy initialisation, `if (ref.current === null) ref.current = create()`, which is idempotent. For "always call the latest callback", `useEffectEvent` replaces the old pattern of writing `latestRef.current = callback` during render.

### Q10. What are React Native's DOM-like node APIs?

Since React Native 0.82, refs to native components return element nodes that implement a subset of the web DOM API. You can traverse the tree with `parentNode`, `parentElement`, `childNodes`, `children` and siblings; measure with `getBoundingClientRect()`, `offsetWidth`, `clientHeight` and similar properties, with `scrollTop` and `scrollLeft` reporting real values for `ScrollView`; use `ownerDocument`, a document node representing the React Native root, whose `getElementById` finds views by `id` or `nativeID`; and call `focus()` and `blur()`. Text inside `Text` components is exposed as text nodes.

The change is backward compatible: `measure`, `measureInWindow`, `measureLayout` and `setNativeProps` still work. The benefit is that layout reads like `getBoundingClientRect()` are synchronous and familiar to web developers, and libraries can share code between web and native. With the New Architecture's synchronous layout, calling them in `useLayoutEffect` gives accurate values before paint.

### Q11. How do you measure a view's position and size in React Native? Compare the options.

`onLayout` is the declarative option: no ref, it fires after layout and on every layout change, with `x`, `y` relative to the parent and the size. It is asynchronous, so using it to set state gives one extra frame, which is fine for most layouts.

With a ref there are the legacy callback methods: `measure` gives size plus `pageX` and `pageY` relative to the root, `measureInWindow` gives window coordinates (useful for overlays), and `measureLayout` gives coordinates relative to another native view, such as a scroll view's content. Since 0.82 `getBoundingClientRect()` returns a `DOMRect` synchronously. For measure-then-position UIs, such as tooltips, popovers and anchored menus, I measure in `useLayoutEffect` and set state there; in the New Architecture that update is committed before the user sees the frame. For anything that must follow a moving view per frame, I measure on the UI thread with Reanimated rather than round-tripping through JavaScript.

### Q12. What is wrong with this code?

```tsx
function OtpInput({ length }: { length: number }) {
  const refs = Array.from({ length }, () => useRef<TextInputInstance>(null));
  // ...
}
```

It calls `useRef` inside `Array.from`'s callback, which is a hook call in a loop. If `length` changes between renders, the number of hooks changes, React's hook list goes out of order and it throws "Rendered more hooks than during the previous render" or "Rendered fewer hooks than expected", or mixes up state. The lint rule flags it.

The fix is one ref that holds a collection, filled by callback refs:

```tsx
const inputs = useRef<(TextInputInstance | null)[]>([]);
// ...
<TextInput
  ref={(node) => {
    inputs.current[index] = node;
    return () => {
      inputs.current[index] = null;
    };
  }}
/>
```

Then focusing the next box is `inputs.current[index + 1]?.focus()`.

### Q13. When would you store a value in a ref instead of state, in a real React Native screen?

Whenever the value is needed by handlers or effects but not by the rendered output. Examples from real screens: the id of a pending `setTimeout` for a debounce; the `AbortController` of an in-flight request; whether the user has scrolled away from the bottom of a chat list, which decides whether to auto-scroll; the timestamp a gesture started; the last position reported by a location subscription for distance filtering; an instance of a native SDK such as a player or a map controller; the previous value of a prop for comparison in an effect.

Making any of these state would cause a render every time they change, which in a scroll handler or a location stream means dozens of useless renders per second. The test I apply is simple: if I change it, should the screen look different? If not, ref.

### Q14. What does `setNativeProps` do, and should you use it?

It sets props on the native view directly, without going through a React render. It was used for high-frequency updates, like following a finger, when the old bridge made renders expensive. It is now a legacy method on native refs.

I avoid it. It bypasses React, so what it set stays only until React next sends a new value for that prop, and the actual native state no longer matches React's view of it, which creates bugs that are hard to reproduce. For animation and gesture-driven updates, `Animated` with `useNativeDriver: true` or Reanimated run on the UI thread without renders; since 0.89, with the shared animation backend enabled by default, `Animated` can even drive layout props such as width and height natively. For everything else, state is fast enough in the New Architecture. If I find `setNativeProps` in a codebase, it is usually a migration candidate.

### Q15. How do refs relate to stale closures, and what is the modern way to handle "latest value" problems?

A closure created during a render sees that render's props and state forever. Long-lived callbacks, such as an interval, a WebSocket handler or a native event subscription created once in an effect, therefore see stale values. Refs do not have this problem, because a closure captures the ref object, and reading `ref.current` always gives the latest value. The classic workaround was to copy the latest value or callback into a ref in an effect and read it from the long-lived callback.

Since React 19.2, `useEffectEvent` is the intended tool for the callback case: it gives a function that always sees the latest props and state, without being a dependency of the effect, and without writing refs manually. For state updates, the updater form `setX((prev) => ...)` avoids reading stale state at all. I still use refs for values that are genuinely mutable and non-visual, but not as a general fix for stale closures.

### Q16. Your design system's `Input` component exposes its raw `TextInput` instance through a ref, and product teams call internal methods on it. You want to add a masking feature and change the internals. How do you handle the migration?

The problem is that the ref is part of the public API, and right now it is the whole `TextInput`, so every method and DOM-like property of the native node is effectively a contract. I would first find out what teams actually call, by searching the monorepo for refs passed to `Input` and the methods used on them; typically it is `focus`, `blur`, `clear` and occasionally `isFocused`.

Then I would introduce `useImperativeHandle` returning an object with exactly those methods, typed as an `InputHandle` interface, implemented against the internal `TextInput` ref. For a transition period I could include the other used methods with a development warning, or a temporary escape hatch like `getNativeInput()`, marked deprecated. After that, the internals, including masking, can change freely as long as the handle contract holds. I would ship it as a minor version with a codemod or lint rule for the deprecated calls, and a major version that removes the escape hatch. The broader lesson for the team: refs are API, so components in a shared library should expose deliberate handles, not their internals.

### Q17. How do refs in React compare with Flutter controllers and SwiftUI focus and scroll tools?

In Flutter, imperative control is done with controller objects owned by the parent: `TextEditingController`, `FocusNode`, `ScrollController`, passed down to the widget. React's equivalent is a ref created by the parent and passed to the child, plus component methods like `focus()` and `scrollToIndex()`. Flutter's `GlobalKey` gives access to an element's `State` and render object, which is like a React ref combined with `useImperativeHandle` for the state part and with measuring for the render object part.

SwiftUI deliberately hides views: focus is state (`@FocusState`), scrolling uses a `ScrollViewReader` proxy, and geometry comes from `GeometryReader` or `onGeometryChange`. React sits between the two: it prefers declarative props and state, but gives you real handles to native views through refs. One practical difference: in Flutter the controller holds the text value, while in React Native a controlled `TextInput` keeps the value in React state and the ref is only for commands like focus.

### Q18. What happens to refs in Strict Mode development, and why?

React 19 in Strict Mode calls ref callbacks twice on initial mount: it attaches, runs the detach (the cleanup, or a call with `null`), and attaches again. This mirrors what it does for effects, and it simulates a component being hidden and shown again, for example when a Suspense boundary shows a fallback or when `<Activity>` hides a subtree.

So a callback ref must be symmetrical: whatever it registers on attach, it must unregister on detach. A ref registry implemented with a cleanup that deletes the entry passes this check. One that only adds to an array will contain duplicates in development, which is exactly the bug Strict Mode is meant to reveal. Ref objects created with `useRef` are unaffected; React just sets `current` again.

## Problem solving

### Problem 1: Build an OTP input with an imperative handle

Build a six-box one-time-code input. Typing a digit moves focus to the next box, deleting in an empty box moves back, and the parent can call `clear()` and `focus()` through a ref. Expose only those two methods.

#### Solution

```tsx
import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { TextInputInstance } from 'react-native';

export type OtpHandle = { clear: () => void; focus: () => void };

type OtpInputProps = {
  length?: number;
  onComplete: (code: string) => void;
  ref?: Ref<OtpHandle>; // React 19: ref is an ordinary prop
};

export function OtpInput({ length = 6, onComplete, ref }: OtpInputProps) {
  const [digits, setDigits] = useState<string[]>(() => Array(length).fill(''));
  // One ref holding all inputs: no hooks in loops.
  const inputs = useRef<(TextInputInstance | null)[]>([]);

  // Parents get a small, stable contract, not the six native inputs.
  useImperativeHandle(
    ref,
    () => ({
      clear: () => {
        setDigits(Array(length).fill(''));
        inputs.current[0]?.focus();
      },
      focus: () => {
        const firstEmpty = digits.findIndex((d) => d === '');
        inputs.current[firstEmpty === -1 ? 0 : firstEmpty]?.focus();
      },
    }),
    [length, digits],
  );

  function onChange(index: number, text: string) {
    const typed = text.replace(/\D/g, '');
    // Autofill and paste deliver the whole code in one change: spread it over the boxes.
    // Normal typing delivers the old digit plus the new one: keep the last.
    const isFullCode = typed.length >= length;
    const next = isFullCode
      ? typed.slice(0, length).split('')
      : digits.map((d, i) => (i === index ? typed.slice(-1) : d));
    setDigits(next);
    if (isFullCode) inputs.current[length - 1]?.focus();
    else if (typed && index < length - 1) inputs.current[index + 1]?.focus();
    if (next.every((d) => d !== '')) onComplete(next.join(''));
  }

  function onKeyPress(index: number, key: string) {
    if (key === 'Backspace' && digits[index] === '' && index > 0) {
      inputs.current[index - 1]?.focus();
    }
  }

  return (
    <View style={styles.row}>
      {digits.map((digit, index) => (
        <TextInput
          key={index} // fixed-length, never reordered: index keys are fine here
          ref={(node) => {
            inputs.current[index] = node;
            return () => {
              inputs.current[index] = null;
            };
          }}
          value={digit}
          onChangeText={(t) => onChange(index, t)}
          onKeyPress={(e) => onKeyPress(index, e.nativeEvent.key)}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="sms-otp"
          // No maxLength: it would cut off an autofilled code.
          style={styles.box}
          accessibilityLabel={`Digit ${index + 1} of ${length}`}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8 },
  box: { width: 44, height: 52, borderWidth: 1, borderRadius: 8, textAlign: 'center', fontSize: 20 },
});
```

Points to discuss: `useImperativeHandle` depends on `digits` so `focus` targets the first empty box; index keys are acceptable because the list is fixed; `textContentType="oneTimeCode"` and `autoComplete="sms-otp"` enable autofill on iOS and Android, which arrives like a paste, as one change with the full code. Many production apps use one hidden `TextInput` behind six drawn boxes instead, which makes autofill, paste and screen readers simpler.

### Problem 2: Fix the auto-focus bug

The search field should focus when the screen opens. It never does. Explain why and fix it.

```tsx
function SearchScreen() {
  const inputRef = useRef<TextInputInstance>(null);
  inputRef.current?.focus();
  return <TextInput ref={inputRef} placeholder="Search" />;
}
```

#### Solution

During the first render `inputRef.current` is `null`, because React attaches refs only in the commit, so the optional chaining turns the call into a silent no-op. Without `?.` it would throw. Calling `focus` during render is also a side effect in render, which breaks purity. Move it to an effect, which runs after the ref is attached:

```tsx
function SearchScreen() {
  const inputRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return <TextInput ref={inputRef} placeholder="Search" />;
}
```

Better still for this case, use the declarative prop: `<TextInput autoFocus placeholder="Search" />`. In a React Navigation stack, focusing while the screen's push animation runs can make the keyboard animation stutter; focusing after the transition ends, through the navigator's `transitionEnd` event, or using `useFocusEffect` so it also refocuses when the user comes back, is the senior refinement.

### Problem 3: Write `useLatest` and explain when you would not use it

Implement `useLatest(value)` that returns a ref whose `current` always holds the latest committed value, so long-lived callbacks can read it. Then explain what React 19.2 offers instead for callbacks.

#### Solution

```tsx
import { useLayoutEffect, useRef } from 'react';

export function useLatest<T>(value: T) {
  const ref = useRef(value);
  // Write after commit, never during render. A layout effect updates it before
  // passive effects and before the user can interact with the new UI.
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

// Usage: a socket handler subscribed once reads the latest filter.
function LiveOrders({ filter }: { filter: OrderFilter }) {
  const latestFilter = useLatest(filter);
  const [orders, setOrders] = useState<Order[]>([]);

  useEffect(() => {
    const unsubscribe = socket.onOrder((order) => {
      if (matches(order, latestFilter.current)) setOrders((prev) => [order, ...prev]);
    });
    return unsubscribe;
  }, [latestFilter]); // the ref object is stable, so this subscribes once

  return <OrderList orders={orders} />;
}
```

When the latest value is only needed inside an effect's callback, React 19.2's `useEffectEvent` is the intended tool: `const onOrder = useEffectEvent((order: Order) => { if (matches(order, filter)) setOrders(...) })`, then subscribe with `socket.onOrder(onOrder)` inside the effect. It needs no manual ref writes and the linter understands it. `useLatest` is still useful when the value is read outside effects, for example in a gesture callback or a value passed to a non-React library, but it should not be used to hide missing dependencies.

## Recap

- `useRef` returns the same `{ current }` object every render; mutating it is immediate and does not re-render.
- State for anything displayed; refs for values only handlers and effects need: timers, controllers, instances, flags, previous values.
- Do not read or write refs during render, except idempotent lazy initialisation. The React Compiler relies on this.
- Host refs are `null` during the first render, attached in the commit's layout phase (children first), detached on unmount. Use them in effects and handlers.
- Callback refs run on attach and detach; inline ones re-run every commit. React 19 adds ref cleanup functions and double-invokes ref callbacks in Strict Mode.
- React 19: `ref` is a normal prop (no `forwardRef`), `useRef` needs an argument in TypeScript, implicit returns from callback refs are errors.
- `useImperativeHandle` exposes a small, deliberate API; prefer props when the behaviour is state.
- React Native 0.82+ native refs are DOM-like element nodes (`getBoundingClientRect`, traversal, `ownerDocument`) and keep `measure`, `measureInWindow`, `measureLayout`. Type them with `ViewInstance`, `TextInputInstance` and other `*Instance` types (strict TypeScript API, default since 0.87).
- Measure in `useLayoutEffect` for flicker-free positioning in the New Architecture; use `onLayout` when an extra frame is fine. Avoid `setNativeProps`.
