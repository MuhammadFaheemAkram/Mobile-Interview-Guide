---
title: Rendering Performance & Re-renders
summary: Why React Native screens drop frames, how a state change travels from a re-render to native views, how to find wasted renders with React DevTools and the Performance panel, and a memoisation strategy that holds up with the React Compiler.
level: senior
tags: [react-native, performance, re-renders, react-devtools, profiler, react-compiler, memoization, flashlist, fabric]
checked: 2026-12-23
---

## Overview

The Perf Monitor shows 9 frames per second for JS and 60 for UI while somebody types a note to the driver at checkout. The page scrolls well, but the character counter under the field is several letters behind. The order has sixty lines, and the project does not use the React Compiler.

```tsx
function CheckoutScreen({ lines }: { lines: Line[] }) {
  const [note, setNote] = useState('');
  return (
    <ScrollView>
      <TextInput value={note} onChangeText={setNote} />
      <Text>{note.length}/140</Text>
      {lines.map((line) => <OrderLine key={line.id} line={line} />)}
    </ScrollView>
  );
}
```

Each letter renders all sixty `OrderLine` components again, although no line changed. Before you reach for `memo`, ask why the whole screen has to know about the note.

Rendering performance comes down to one question: **did the work for each frame fit in the frame budget, on the thread that had to do it?** The budget is **16.67 ms** at 60 Hz and **8.33 ms** at 120 Hz. Two threads matter, and they drop frames independently:

- The **JavaScript thread** runs your components, hooks, state updates and event handlers. When it is busy, taps feel ignored, but a `ScrollView` still scrolls.
- The **UI thread** (the main thread) creates and updates native views, runs native animations and handles scrolling. It can stutter even when JS is idle.

The most common cause of dropped JS frames is **re-rendering more than necessary**. A senior answer covers:

- What a re-render costs on each thread, and why it is not the same as a native view update.
- Finding the cause with tools: React DevTools Profiler, highlight updates, the React performance tracks in the Performance panel of React Native DevTools and, since 0.89, the Frames track.
- Choosing the fix by cause: move state down, split context, select from a store, virtualise, use transitions, and only then memoise by hand.
- What the **React Compiler** (1.0 since October 2025) changes and what it does not.
- Preventing regressions with tests, budgets and production telemetry.

> [!NOTE]
> **Coming from Flutter or iOS:** a re-render is Flutter calling `build` again or SwiftUI re-evaluating `body`. `React.memo` plays the role of `const` widgets and `Equatable` views.

## How it works under the hood

### From a state change to pixels

When state changes, work flows through four stages. Only the first two run your code.

```mermaid
flowchart LR
  U["setState or store update"] --> R["Render: call components on JS thread"]
  R --> C["Commit: build new shadow tree in C++"]
  C --> L["Layout: Yoga computes frames"]
  L --> M["Mount: apply view mutations on UI thread"]
  M --> G["Native draw and GPU"]
```

1. **Render** (JS thread). React calls every component that needs to re-render, top down from where the update happened. Each returns a new element tree. React reconciles it against the previous tree (reconciliation is covered in the Reconciliation, Keys & Fiber topic).
2. **Commit** (JS thread, into C++). For host components that changed, the Fabric renderer clones the affected **shadow nodes** in the C++ shadow tree. Unchanged subtrees are shared, not copied, because shadow trees are immutable.
3. **Layout**. Yoga computes sizes and positions for nodes whose layout may have changed.
4. **Mount** (UI thread). Fabric diffs the new shadow tree against the one currently on screen (on Android already on the JS thread) and produces a list of **mutations** (create, delete, insert, remove, update props). Only these touch native views. Layout-only views are often **flattened** away and never become native views at all.

The consequence is important for interviews: **a component that re-renders and returns the same output costs JS time, but produces no mutations.** Wasted renders hurt because the JS thread has a fixed budget per frame, not because they redraw the screen. The Fabric details are covered in the Fabric Renderer & Yoga topic.

### What makes a component re-render

A function component renders again when one of these happens:

| Trigger | Example | Notes |
| --- | --- | --- |
| Its own state changes | `setCount(c => c + 1)` | Setting the same value (by `Object.is`) bails out early; React may still call the component once more |
| Its parent re-renders | Parent state changes | **The default**: children re-render whether or not their props changed |
| A context it reads changes | `use(ThemeContext)` value is a new object | Every consumer re-renders; `memo` does not stop it |
| An external store it subscribes to changes | Zustand, Redux, `useSyncExternalStore` | Only if the selected snapshot changed |

The trap in the second row is the source of most wasted work. **Props changing does not cause a re-render; the parent rendering does.** `React.memo` changes the rule for one component: skip rendering if every prop is equal by `Object.is` to last time. That is why referential stability of callbacks and objects matters when you memoise by hand, and why the React Compiler, which keeps references stable automatically, removes most of that work.

### Why the JS thread runs out of budget

React Native batches updates: multiple `setState` calls in the same event or microtask produce one render (automatic batching since React 18; `unstable_batchedUpdates` became a no-op in 0.86). The frame is in trouble when one of these happens:

- **One render is too big**: an update near the root re-renders hundreds of components, or a single component does heavy work in render (sorting 5,000 items, formatting dates in a loop, parsing).
- **Renders are too frequent**: a scroll handler, a text input or a timer updates state 60 times a second, and each update re-renders a large subtree.
- **Cascading updates**: an effect sets state after a render, causing a second render in the same frame. The React performance tracks mark these as **cascading updates**.
- **Unrelated JS work**: JSON parsing, analytics, crypto or logging on the JS thread compete with rendering. `console.log` in a release build is expensive; strip it with `babel-plugin-transform-remove-console`.

### Why the UI thread runs out of budget

Even with a quiet JS thread, frames can drop on the native side:

- **Mounting many new views at once**: navigating to a screen with a large tree, or a list that renders big batches of complex rows. Creating native views is expensive on both platforms.
- **Expensive drawing**: large shadows, transparency over images, `needsOffscreenAlphaCompositing` on Android, animating an `Image`'s width and height instead of `transform: [{ scale }]` (iOS re-crops and rescales the image each frame).
- **Image decoding** of images far larger than their displayed size.
- **Native work in modules** that run on the main thread.

### Symptom to thread to tool

| Symptom | Likely thread | First tool |
| --- | --- | --- |
| Taps register late, JS animations freeze, scroll still smooth | JS | Perf Monitor JS FPS, React DevTools Profiler, DevTools Performance panel |
| Typing in a field lags | JS (re-render per keystroke) | Highlight updates, Profiler |
| Scroll stutters while JS FPS stays at 60 | UI | Xcode Instruments (Animation Hitches, Time Profiler), Android Studio system trace |
| Blank cells while scrolling fast | JS cannot render rows fast enough | Profiler on rows, list configuration |
| Screen transition stutters on push | Both: JS renders the new screen, UI mounts it | Performance panel, then a native trace |
| Jank only after a few minutes | Memory pressure, GC pauses or leaks | Memory panel (covered in the Startup Time, Bundle Size & Memory topic) |

### Finding re-renders: the tools

**Highlight updates.** In React DevTools (inside React Native DevTools, open with `j` in the Metro terminal or from the Dev Menu), the settings gear has "Highlight updates when components render". Each render flashes an outline on the device. It is the fastest way to see that a keystroke re-renders the whole screen.

**React DevTools Profiler.** Record an interaction and React shows each **commit** as a bar. For each commit you get:

- A **flamegraph** of the tree, with components that rendered coloured by duration and components that did not render greyed out.
- A **ranked** view: the slowest components in that commit.
- With "Record why each component rendered while profiling" enabled in settings, the reason for each render: hook changed, props changed (with names), parent rendered, context changed.

**React performance tracks in the Performance panel.** Since React Native 0.83, the DevTools **Performance** panel records JavaScript execution, the React performance tracks, network events and your own User Timing marks in one timeline. The **Scheduler** track shows each render pass split into Update, Render, Commit and Remaining Effects, by priority (Blocking, Transition, Suspense, Idle), and flags cascading updates. The **Components** track is a flamegraph of component render durations; in development builds, clicking an entry shows the changed props.

**The Frames track** (React Native 0.89). The Performance panel gains a Frames track and an optional Screenshots toggle that records a filmstrip of changed frames with their durations. You can now line up "this frame took 48 ms" with the render that caused it, which used to require a native trace.

**`<Profiler>` and Web Performance APIs.** `<Profiler onRender>` reports render durations from code, which is useful in automated tests. `performance.mark`, `performance.measure` and `PerformanceObserver` (stable since 0.83, with `event` and `longtask` entry types) work in **production builds**, so they are how you measure render-related timings from real users. Tooling is covered in depth in the Debugging & Profiling Tools topic.

> [!WARNING]
> Development builds run React's development checks, Strict Mode double rendering and an unoptimised JS path, and they are far slower than release builds. Use the Profiler in development to find **which** components render and **why**, which is reliable. Measure **how long** things take in a release build on a real, mid-range Android device.

### Memoisation strategy in the React Compiler era

The **React Compiler** is a Babel plugin that analyses components and hooks at build time and inserts fine-grained memoisation: it caches computed values and JSX elements and reuses them when their inputs have not changed. In practice it gives you the effect of `useMemo`, `useCallback` and `memo` across the codebase, without writing them, as long as the code follows the Rules of React. Expo's default template has enabled it since SDK 54 (`experiments.reactCompiler` in the app config); in a Community CLI app you add `babel-plugin-react-compiler`. The compiler is covered in depth in the Memoization & the React Compiler topic. For performance work, what matters is the boundary of what it fixes:

| Problem | Does the compiler fix it? | What fixes it |
| --- | --- | --- |
| Child re-renders because parent re-rendered with equal props | Yes, in most cases | Compiler, or `memo` by hand |
| New inline objects and callbacks break `memo` | Yes | Compiler, or `useMemo`/`useCallback` |
| Expensive derived value recomputed every render | Yes, if inputs are stable | Compiler, or `useMemo` |
| Context value changes and every consumer re-renders | No | Split contexts, store with selectors |
| Store subscription too broad (whole store selected) | No | Narrow selectors |
| One component's single render is slow (big loop, huge tree) | No | Less work, virtualisation, move work off render |
| State lives too high, so updates start near the root | Partly (fewer children render) | Colocate state |
| Effect sets state after render (cascading update) | No | Derive during render, event handlers |
| Animation driven by `setState` per frame | No | Native driver or Reanimated |
| Component breaks the Rules of React | Compiler skips that component | Fix the code, then it compiles |

A senior strategy, in order:

1. **Structure first.** Colocate state with the component that uses it. Pass children as props so a stateful wrapper does not re-render its content. Split contexts by update frequency.
2. **Subscribe narrowly.** Select the smallest slice from stores. Never put a fast-changing value (scroll offset, input text) in a widely read context.
3. **Turn on the compiler** and run its ESLint rules so components that break the Rules of React are visible rather than silently skipped.
4. **Virtualise long lists** and keep rows cheap.
5. **Move continuous work off the JS thread**: animations with the native driver or Reanimated, gestures with Gesture Handler.
6. **Defer non-urgent rendering** with `useTransition` or `useDeferredValue`, so input stays responsive.
7. **Memoise by hand only where the profiler shows it matters** and the compiler cannot help (a library that needs a stable reference, a component opted out with `"use no memo"`).

> [!NOTE]
> **Coming from Flutter or iOS:** splitting context and selecting from a store is the same idea as Riverpod's `select`, `context.select` in Provider, `BlocSelector`, or SwiftUI's Observation framework tracking only the properties a `body` reads. All of them narrow "who rebuilds when this changes".

### Lists and images, briefly

Long lists are where render cost multiplies, so they get special treatment (covered in the Lists: FlatList, SectionList & FlashList topic):

- `FlatList` renders a window of items around the viewport (`windowSize`, `initialNumToRender`, `maxToRenderPerBatch`) and unmounts the rest. Rows that mount on scroll must render fast.
- **FlashList v2** (New Architecture only) **recycles** row components instead of mounting new ones, so scrolling mostly updates props of existing views. It no longer needs an item size estimate.
- Keep `renderItem` and row components stable, give items stable keys, use `getItemType` when rows differ in shape, and keep heavy formatting out of the row's render.

Images cost memory and decode time, and decoding can block frames. Request images close to their display size, use a caching image component such as `expo-image`, and avoid animating `width`/`height` of large images (covered in the Images, Media & Assets topic).

## Code examples

### Colocate state and pass children through

```tsx
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

// Before: the whole screen re-renders on every toggle, including ExpensiveFeed.
// After: only Collapsible re-renders. `children` is an element created by the
// parent; its identity does not change when Collapsible's own state changes,
// so React skips re-rendering it.
function Collapsible({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable onPress={() => setOpen(o => !o)} accessibilityRole="button">
        <Text>{title}</Text>
      </Pressable>
      {/* Keep children mounted but hidden so we do not pay mount cost on every toggle */}
      <View style={{ display: open ? 'flex' : 'none' }}>{children}</View>
    </View>
  );
}

export function HomeScreen() {
  return (
    <Collapsible title="Recommended">
      <ExpensiveFeed />
    </Collapsible>
  );
}

declare function ExpensiveFeed(): ReactNode;
```

### Split a context by update frequency

```tsx
import { createContext, use, useMemo, useState, type ReactNode } from 'react';

type Session = { userId: string; locale: string };
type Presence = { onlineUserIds: ReadonlySet<string> };

// Rarely changes: read by almost every screen.
const SessionContext = createContext<Session | null>(null);
// Changes several times a second: read by a few components only.
const PresenceContext = createContext<Presence>({ onlineUserIds: new Set() });

export function AppProviders({ session, children }: { session: Session; children: ReactNode }) {
  const [onlineUserIds] = useState<ReadonlySet<string>>(() => new Set());
  // Without the compiler, this useMemo keeps the value stable when AppProviders
  // re-renders for unrelated reasons. With the compiler it is inserted for you.
  const presence = useMemo(() => ({ onlineUserIds }), [onlineUserIds]);

  // React 19: <Context> is the provider, no .Provider needed.
  return (
    <SessionContext value={session}>
      <PresenceContext value={presence}>{children}</PresenceContext>
    </SessionContext>
  );
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('useSession must be used inside AppProviders');
  return session;
}

export function useIsOnline(userId: string): boolean {
  // Still re-renders on every presence change. For high-frequency data,
  // prefer a store with a selector (next example).
  return use(PresenceContext).onlineUserIds.has(userId);
}
```

### Select narrowly from a store

```tsx
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { Text } from 'react-native';

type ChatState = {
  unreadByThread: Record<string, number>;
  typingByThread: Record<string, string[]>;
  draftText: string;
  setDraft: (text: string) => void;
};

export const useChatStore = create<ChatState>()(set => ({
  unreadByThread: {},
  typingByThread: {},
  draftText: '',
  setDraft: text => set({ draftText: text }),
}));

// Bad: subscribes to the whole store, so every keystroke in the draft
// re-renders every badge in the inbox.
export function UnreadBadgeBad({ threadId }: { threadId: string }) {
  const state = useChatStore();
  return <Text>{state.unreadByThread[threadId] ?? 0}</Text>;
}

// Good: selects a primitive. Re-renders only when this thread's count changes.
export function UnreadBadge({ threadId }: { threadId: string }) {
  const unread = useChatStore(s => s.unreadByThread[threadId] ?? 0);
  return <Text>{unread}</Text>;
}

// Selecting several values: useShallow compares the returned object shallowly,
// so a new object with equal fields does not trigger a render. The fields must be
// stable themselves: an inline `?? []` is a new array each time and would loop.
const NO_TYPERS: string[] = [];

export function TypingLine({ threadId }: { threadId: string }) {
  const { typers, unread } = useChatStore(
    useShallow(s => ({
      typers: s.typingByThread[threadId] ?? NO_TYPERS,
      unread: s.unreadByThread[threadId] ?? 0,
    })),
  );
  return <Text>{typers.length ? `${typers.join(', ')} typing` : `${unread} unread`}</Text>;
}
```

### A list with cheap, stable rows

```tsx
import { memo, useCallback } from 'react';
import { Pressable, Text, View } from 'react-native';
import { FlashList, type ListRenderItem } from '@shopify/flash-list';
import { Image } from 'expo-image';

type Message = { id: string; author: string; text: string; avatarUrl: string; sentAt: number };

// Create the formatter once: constructing Intl objects costs far more than calling them.
const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

// `memo` is redundant when the React Compiler is on, but harmless; it documents
// intent and protects this hot path if the file is ever opted out.
const MessageRow = memo(function MessageRow({
  message,
  onPress,
}: {
  message: Message;
  onPress: (id: string) => void;
}) {
  return (
    <Pressable onPress={() => onPress(message.id)} style={{ flexDirection: 'row', padding: 12 }}>
      {/* Ask for a small image and let expo-image cache and downsample it */}
      <Image source={{ uri: `${message.avatarUrl}?w=120` }} style={{ width: 40, height: 40 }} recyclingKey={message.id} />
      <View style={{ marginLeft: 12, flex: 1 }}>
        <Text>{message.author}</Text>
        <Text numberOfLines={2}>{message.text}</Text>
        <Text>{timeFormatter.format(message.sentAt)}</Text>
      </View>
    </Pressable>
  );
});

export function MessageList({ messages, onOpen }: { messages: Message[]; onOpen: (id: string) => void }) {
  // Stable renderItem: rows only re-render when their message object changes.
  const renderItem = useCallback<ListRenderItem<Message>>(
    ({ item }) => <MessageRow message={item} onPress={onOpen} />,
    [onOpen],
  );

  return <FlashList data={messages} renderItem={renderItem} keyExtractor={m => m.id} />;
}
```

Note the `recyclingKey` on `expo-image`: with FlashList recycling, a row component is reused for a different item, and without a key the previous image can flash briefly before the new one loads.

### Keep typing responsive with `useDeferredValue`

```tsx
import { useDeferredValue, useMemo, useState, type MemoExoticComponent, type ReactNode } from 'react';
import { TextInput, View } from 'react-native';

type Contact = { id: string; name: string };

export function ContactSearch({ contacts }: { contacts: Contact[] }) {
  const [query, setQuery] = useState('');
  // The input renders with the urgent value; the list renders with a deferred
  // value in a lower-priority render that React can interrupt if the user types again.
  const deferredQuery = useDeferredValue(query);

  const results = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return q ? contacts.filter(c => c.name.toLowerCase().includes(q)) : contacts;
  }, [contacts, deferredQuery]);

  const isStale = query !== deferredQuery;

  return (
    <View style={{ flex: 1 }}>
      <TextInput value={query} onChangeText={setQuery} placeholder="Search" />
      <View style={{ flex: 1, opacity: isStale ? 0.6 : 1 }}>
        <ContactList contacts={results} />
      </View>
    </View>
  );
}

// Must be memoised, by `memo` or by the React Compiler. Otherwise the urgent render
// re-renders the list too and the deferred value buys nothing.
declare const ContactList: MemoExoticComponent<(props: { contacts: Contact[] }) => ReactNode>;
```

### Measure a screen's render from code

```tsx
import { Profiler, useEffect, type ProfilerOnRenderCallback, type ReactNode } from 'react';

// <Profiler> reports React render time in development and profiling builds.
// It is disabled in normal production builds, so use it in dev and in tests.
const onRender: ProfilerOnRenderCallback = (id, phase, actualDuration, baseDuration) => {
  // actualDuration: time spent rendering this commit (benefits from memoisation).
  // baseDuration: estimated time to re-render the whole subtree without memoisation.
  if (actualDuration > 8) {
    console.warn(`[render] ${id} ${phase} took ${actualDuration.toFixed(1)} ms (base ${baseDuration.toFixed(1)} ms)`);
  }
};

export function ProfiledScreen({ name, children }: { name: string; children: ReactNode }) {
  // performance.mark/measure work in production and appear as User Timings
  // in the DevTools Performance panel next to the React tracks. Jest's React Native
  // preset mocks only performance.now, so stub the other methods in tests.
  useEffect(() => {
    performance.mark(`${name}:mounted`);
    // measure() throws if a mark is missing, for example when a deep link opened the screen.
    if (performance.getEntriesByName(`${name}:navigate`, 'mark').length === 0) return;
    performance.measure(`${name}:open`, `${name}:navigate`, `${name}:mounted`);
    performance.clearMarks(`${name}:navigate`); // the next visit needs its own start mark
  }, [name]);

  return (
    <Profiler id={name} onRender={onRender}>
      {children}
    </Profiler>
  );
}

// The caller marks the start when navigation begins:
// performance.mark('Checkout:navigate'); navigation.navigate('Checkout');

// A global at runtime, but React Native's TypeScript types do not declare it.
declare const performance: {
  mark(name: string): void;
  measure(name: string, startMark: string, endMark: string): void;
  getEntriesByName(name: string, type: 'mark' | 'measure'): readonly unknown[];
  clearMarks(name: string): void;
};
```

### Catch long tasks in production

```typescript
// Long tasks (over 50 ms on the JS thread) are reported to PerformanceObserver.
// Works in release builds since React Native 0.83.
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) {
    analytics.track('js_long_task', {
      durationMs: Math.round(entry.duration),
      screen: currentRouteName(),
    });
  }
});
observer.observe({ entryTypes: ['longtask'] });

declare const analytics: { track: (name: string, props: Record<string, unknown>) => void };
declare function currentRouteName(): string;

// A global at runtime, but React Native's TypeScript types do not declare it.
declare class PerformanceObserver {
  constructor(callback: (list: { getEntries(): { duration: number }[] }) => void);
  observe(options: { entryTypes: string[] }): void;
  disconnect(): void;
}
```

## Pitfalls and interview traps

> [!TRAP]
> "The component re-renders because its props changed." No. Without `memo` (or the compiler), a child re-renders because its **parent** re-rendered, whether or not its props changed. Props equality only matters once a component is memoised.

> [!TRAP]
> "Every re-render updates the native views." No. A re-render produces a new element tree; Fabric diffs shadow trees and mounts only real mutations. Wasted renders cost JS thread time, not native drawing. That is why the JS FPS drops while the UI FPS can stay at 60.

> [!TRAP]
> "Wrap everything in `memo`, `useMemo` and `useCallback`." Manual memoisation has a cost (comparisons, memory, code noise) and breaks the moment one prop is a new object. With the React Compiler on, it is mostly redundant. Fix structure first, then memoise where the profiler shows a hot path.

> [!TRAP]
> "`memo` stops context re-renders." No. A memoised component that reads a context re-renders whenever the context value changes. Split the context or use a store with selectors.

> [!TRAP]
> "I measured it in development and it took 40 ms." Development builds are much slower and render twice under Strict Mode. Use development to find which components render; measure durations in a release build on a mid-range Android device.

> [!WARNING]
> A context provider whose value is an inline object (`value={{ user, setUser }}`) creates a new value on every render of the provider and re-renders every consumer. Memoise the value, or let the compiler do it, and split fast-changing values into their own context.

> [!TRAP]
> "The compiler is on, so performance is solved." The compiler removes wasted renders caused by unstable references. It does not shrink a slow render, fix a context that changes too often, virtualise a list, or move an animation off the JS thread. It also silently skips components that break the Rules of React, so run its lint rules.

> [!WARNING]
> Driving an animation with `setState` in `requestAnimationFrame` or `onScroll` re-renders on every frame. Use `Animated` with `useNativeDriver: true` or Reanimated shared values, which update native views without a React render.

> [!TRAP]
> "Index keys are fine for lists." Index keys make React reuse the wrong component state when items are inserted or removed, and they force more updates. Use stable ids from your data.

## Interview questions

### Q1. What is the frame budget in React Native and which threads have to meet it?

The budget is 16.67 ms per frame at 60 Hz and 8.33 ms at 120 Hz. In React Native two threads matter independently. The JavaScript thread runs React rendering, effects, event handlers and business logic. The UI thread, which is the platform main thread, mounts native views, runs native animations and handles scrolling and touch.

They drop frames separately. If the JS thread is busy for 200 ms, roughly twelve JS frames are lost: taps are handled late and any animation driven from JS freezes, but a native scroll continues because it does not need JS. If the UI thread is busy, scrolling and native transitions stutter even when JS is idle. That is why the Perf Monitor shows two frame rates, and why the first diagnostic question is always "which thread dropped the frame?"

### Q2. When does a React component re-render?

When its own state changes to a new value, when its parent re-renders, when a context it reads gets a new value, or when an external store it subscribes to returns a new snapshot for its selector.

The one people get wrong is the parent case. By default a child re-renders every time its parent renders, regardless of props. `React.memo` changes that for one component: it skips the render if every prop is equal by `Object.is`. The React Compiler achieves the same effect automatically by caching JSX elements and values, so unchanged children are skipped. Setting state to the same value bails out early, and React batches several updates in one event into one render.

### Q3. Is a re-render expensive? Walk me through what happens after `setState`.

It depends on how much of the tree renders and what it does, but the cost is mostly on the JS thread.

After `setState`, React schedules a render. In the render phase it calls the affected components, which return new element trees, and reconciles them with the previous ones. In the commit phase the Fabric renderer clones the changed shadow nodes in the C++ shadow tree, sharing unchanged subtrees, and Yoga recomputes layout where needed. Then on the UI thread Fabric diffs the new tree against the mounted one and applies only the mutations: created, removed or updated views.

So a component that re-renders and returns identical output costs function calls, allocations and diffing on the JS thread, but produces no native mutations. A hundred such components on every keystroke is how you lose JS frames without any visible change on screen.

### Q4. How do you find which components re-render and why?

I start with "Highlight updates when components render" in React DevTools, inside React Native DevTools. Typing or scrolling with it on shows outlines on everything that renders, and it is obvious when a keystroke re-renders the entire screen.

Then I record the interaction in the React DevTools Profiler with "Record why each component rendered" enabled. Each commit shows a flamegraph and a ranked list, and for each component the reason: a hook changed, specific props changed, the parent rendered, or a context changed. That reason tells me the fix: parent rendered means structure or memoisation, a prop changed means an unstable reference, context changed means a context that is too broad.

For timing in context, I use the Performance panel, which since 0.83 shows the React Scheduler and Components tracks alongside JS samples and network, and since 0.89 a Frames track, so I can see which render caused which slow frame.

### Q5. What is the difference between the JS frame rate and the UI frame rate, and what does each tell you?

The JS frame rate measures how often the JS thread manages to finish its work within a frame. The UI frame rate measures the native main thread. Both are shown by the Perf Monitor.

Low JS FPS with high UI FPS means JavaScript is the bottleneck: too much rendering, heavy computation, too many events processed in JS, or synchronous work like parsing. Scroll still works, but taps and JS-driven animations lag. High JS FPS with low UI FPS points to native cost: mounting a big tree, heavy shadows or transparency, oversized images, or native modules doing work on the main thread. Both low usually means a screen transition that renders and mounts a large tree at once. The fix and the tools differ by thread, so I never skip this step.

### Q6. What does the React Compiler do for rendering performance, and what does it not do?

The compiler is a Babel plugin, stable at 1.0 since October 2025, that analyses components and hooks and inserts fine-grained caching of values and JSX elements. When inputs have not changed, it reuses the previous result, so children receive the same element and are skipped. In effect it applies `memo`, `useMemo` and `useCallback` everywhere they help, and it is more precise than people are by hand because it caches at the level of individual expressions.

It does not change how much work one render does if the inputs really changed. It does not stop context consumers re-rendering when the context value changes, does not narrow a store subscription, does not virtualise lists, and does not move animations or computation off the JS thread. It also skips any component that breaks the Rules of React, such as mutating props or reading a ref during render, so I run its lint rules in CI to make those visible. In Expo it is on in the default template since SDK 54; in a Community CLI app you add `babel-plugin-react-compiler` to the Babel config.

### Q7. What is wrong with this code?

```tsx
function Inbox() {
  const [draft, setDraft] = useState('');
  const threads = useThreads();
  return (
    <AppContext value={{ draft, setDraft }}>
      <Composer />
      <ThreadList threads={threads} />
    </AppContext>
  );
}
```

Three things. The draft text lives in `Inbox`, so every keystroke re-renders `Inbox` and, without memoisation, `ThreadList` with every row. The context value is a new object on every render, so every consumer of `AppContext` re-renders on every keystroke, and `memo` cannot stop that. And a fast-changing value like draft text is in a context at all, so anything reading `AppContext` for other reasons pays for typing.

I would move `draft` state into `Composer`, which is the only component that needs it. If other components need the draft, I would put it in a small store and have them select it. The compiler would stabilise the context object here, but it would not stop consumers re-rendering when `draft` changes, because the value really did change.

### Q8. How do you decide between `memo`, `useMemo`, `useCallback` and doing nothing?

With the compiler on, the default is doing nothing and letting it work. Without it, or where it cannot help, I use them for specific reasons.

`memo` on a component that is expensive to render, renders often because of its parent, and usually receives equal props: list rows are the classic case. `useCallback` and `useMemo` to keep references stable for a memoised child or for a dependency array, otherwise the `memo` is pointless. `useMemo` for a genuinely expensive computation, like filtering thousands of items, not for `a + b`. I do nothing when the component is cheap or almost always receives new props.

The order matters: first move state down and split contexts, because those remove renders entirely. Memoisation only skips renders that structure could have avoided.

### Q9. How does context cause performance problems and how do you fix them?

Every component that reads a context re-renders when the provider's value changes by reference. There is no selector: a component that only needs `user.name` re-renders when `user.lastSeen` updates. Memoised components re-render too, because context bypasses props.

Problems appear when a context holds a frequently changing value or a large object that is read widely. Fixes, in order: memoise the provider value so it only changes when its content does; split the context by update frequency and by audience, for example session, theme and presence separately; and for high-frequency shared state, use a store such as Zustand, Jotai or Redux with selectors, which subscribe each component to just the slice it uses through `useSyncExternalStore`. Context is great for dependency injection and rarely changing values, and weak as a general-purpose state container.

### Q10. A chat screen stutters while new messages stream in. How do you investigate?

I first check which thread drops frames with the Perf Monitor, in a development build with JS dev mode off because release builds have no Dev Menu, and confirm the stutter on a release build. Assuming the JS FPS drops, I record the Performance panel while messages arrive and look at the React tracks: how often commits happen and how long each takes.

Typical findings: each incoming message triggers a separate state update, so we render dozens of times a second; the whole list re-renders because the message array is rebuilt and rows are not stable; and each row formats timestamps and parses markdown in render. Fixes: batch incoming messages into one update per frame or per 100 ms, keep message objects immutable so unchanged rows keep their identity, use FlashList with stable keys and memoised rows, precompute formatted fields when messages enter the store, and keep the typing indicator in its own small subscription. If the UI FPS drops instead, I look at mounting cost of rows, image sizes and shadows with Instruments or an Android system trace.

### Q11. What does this render, and how many times does `Row` render when the button is pressed?

```tsx
const Row = memo(function Row({ item, onPress }: { item: Item; onPress: () => void }) {
  console.log('Row', item.id);
  return <Text onPress={onPress}>{item.title}</Text>;
});

function List({ items }: { items: Item[] }) {
  const [count, setCount] = useState(0);
  return (
    <View>
      <Button title={`Pressed ${count}`} onPress={() => setCount(c => c + 1)} />
      {items.map(item => (
        <Row key={item.id} item={item} onPress={() => console.log(item.id)} />
      ))}
    </View>
  );
}
```

Without the React Compiler, every `Row` renders again on each press and logs its id, even though `item` did not change. The `onPress` prop is a new arrow function on every render of `List`, so `memo`'s shallow comparison fails for every row. The `memo` is doing nothing but costing a comparison.

With the compiler on, the whole result of `items.map(...)` is cached against `items`, so pressing the button re-renders only `List` and the `Button`, and no `Row` logs. (If `items` itself becomes a new array, every arrow is new again and every `Row` renders.) Without the compiler, the fix is to pass a stable callback that takes the id, for example `onPress={handlePress}` with `useCallback` and have `Row` call `onPress(item.id)`.

### Q12. How do `useTransition` and `useDeferredValue` help rendering performance?

They do not make rendering faster; they change its priority. React renders urgent updates, like the text in an input, in a blocking lane, and transition updates in a lower-priority lane that can be interrupted. If a new keystroke arrives while a transition render is in progress, React throws away the stale work and starts over with the new value.

`useDeferredValue` is the simplest form: the input uses the live value, an expensive list uses the deferred value, so typing stays responsive while the list catches up. `useTransition` wraps a state update you control, such as switching tabs, and gives you `isPending` to show a subtle loading state. In the Performance panel you can see these as work in the Transition track.

The limit: they help when the expensive part is React rendering. A synchronous 300 ms computation inside one component still blocks the JS thread; that needs chunking, moving to native or a worklet runtime, or less work.

### Q13. Why are lists the most common performance problem, and what do you check first?

Because they multiply everything. A row that takes 2 ms to render is fine once and a problem when 20 rows mount in one frame during a fast fling. And lists are where people pass inline callbacks, unstable data and heavy formatting.

I check: is it virtualised at all (a `ScrollView` with `map` over 500 items is not); is it FlashList v2 or a well-tuned `FlatList`; are keys stable ids; is `renderItem` stable and the row memoised (or compiled); is each row's render cheap, with formatting moved out; does a row type use `getItemType` so FlashList recycles like with like; are images requested at display size and cached; and does any row subscribe to a store broadly. Then I profile a fling and look at blank cells and frame times. Details are in the lists topic.

### Q14. What is a cascading update and why is it bad?

A cascading update is a state update scheduled during or right after a commit, typically by an effect that sets state based on what was just rendered. React must render and commit again before the frame is done, so one user action costs two or more full render passes.

The classic example is deriving state in an effect: `useEffect(() => setFiltered(items.filter(...)), [items])`. The first render shows stale data, then the effect sets state and renders again. The fix is to compute the derived value during render, with `useMemo` if it is expensive. Another source is measuring layout in `useLayoutEffect` and setting state; sometimes that is necessary, but it should be rare. The React Scheduler track in the Performance panel labels cascading updates and, in development, links to the code that scheduled them.

### Q15. How do you keep animations smooth when the JS thread is busy?

Do not drive them from the JS thread. With `Animated`, set `useNativeDriver: true` so the animation is described once and then runs on the UI thread. Since 0.89 the Shared Animation Backend is on by default and layout props such as width, height and margin can also be animated with the native driver. For gesture-driven or complex animations, use Reanimated, whose shared values and worklets run on the UI runtime, together with Gesture Handler.

The anti-pattern is `setState` per frame from `onScroll` or `requestAnimationFrame`: every frame becomes a React render. For scroll-linked effects, use `Animated.event` with the native driver or Reanimated's scroll handlers. The details are in the animations topics.

### Q16. How would you measure rendering performance in production?

Development tools tell me why things render; production tells me what users feel. In production I use the Web Performance APIs, which work in release builds since 0.83: `performance.mark` and `measure` around navigation and screen readiness, and a `PerformanceObserver` for `longtask` and `event` entries, which report long JS tasks and slow input handling. I send those to our analytics or APM with the screen name, app version, device class and feature flags.

On top of that, native metrics: slow and frozen frames from an APM such as Sentry or Firebase Performance, Android vitals for slow rendering, and the Xcode Organizer's hitch rate. I set budgets per screen, for example "time from tap to first content under 300 ms at p90 on mid-range Android", and alert on regressions by release. The tooling is covered in the observability topic.

### Q17. How do you stop rendering performance regressing in a team of 30 engineers?

Make it visible, automatic and owned. Concretely:

- **Lint**: React Compiler and hooks ESLint rules in CI, so components that cannot be compiled are flagged in review.
- **Component performance tests**: a tool such as Callstack's Reassure runs key components in Jest, counts renders and measures render duration against the main branch, and comments on the pull request when a change adds renders. Render counts are stable enough for CI in a way that wall-clock time is not.
- **Device benchmarks**: nightly runs of critical flows (cold start, open chat, scroll feed) on real mid-range Android devices with frame metrics recorded.
- **Production budgets**: per-screen dashboards with alerts by release.
- **Ownership and education**: each feature team owns its screens' budgets, and the platform team owns shared components like lists and images, so one person's fix becomes everyone's default.

### Q18. Your app is fast on an iPhone 17 Pro and slow on a mid-range Android phone. Why, and what do you do?

The gap is larger in React Native than many expect. The JS thread is single-threaded and CPU-bound, and mid-range Android CPUs can be several times slower per core than recent iPhones, so a render that takes 6 ms on iOS takes 25 ms on Android and blows the budget. Android devices also have less memory, so GC runs more often, and image decoding and view creation are more expensive.

So I make a mid-range Android device the reference for all performance work and budgets, test release builds on it, and profile there first. The usual wins are the same, but they matter more: fewer renders per interaction, cheaper list rows, smaller images, less JS at startup, and native-driven animations. I would also check Android-specific costs like transparency over images and elevation shadows in large lists.

### Q19. When would you consider moving rendering work out of React entirely?

When the profiler shows that the work is inherently per frame or too large for the JS thread even after structural fixes. Examples: a chart with thousands of points that must pan smoothly, a custom drawing surface, a camera overlay, or a complex gesture-driven card stack.

Options in order of effort: Reanimated worklets for per-frame values on the UI thread; React Native Skia for custom drawing driven by shared values; and a native Fabric component when there is an existing native view or the work needs platform APIs. Each step moves cost off the JS thread but adds complexity, testing burden and native expertise needs, so I would make that call per feature, with numbers, not as a general rule.

## Problem solving

### Problem 1: Find and fix the wasted renders

A product search screen lags while typing. Every keystroke re-renders the filter bar, 200 product cards and the cart badge. Fix it.

```tsx
const AppContext = createContext<any>(null);

export function SearchScreen() {
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<string[]>([]);
  const products = useProducts();
  const filtered = products.filter(p => p.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <AppContext value={{ cart, setCart, query }}>
      <TextInput value={query} onChangeText={setQuery} />
      <FilterBar />
      <CartBadge />
      <ScrollView>
        {filtered.map((p, i) => (
          <ProductCard key={i} product={p} onAdd={() => setCart([...cart, p.id])} />
        ))}
      </ScrollView>
    </AppContext>
  );
}
```

#### Solution

Problems: the query lives at the top, so every keystroke renders everything; the context mixes cart and query, so every consumer re-renders on typing; the context value is a new object every render; the list is not virtualised; keys are indices; `onAdd` closes over `cart`, so it is new every render and also suffers from a stale-state bug when tapped quickly; and filtering runs on every render with an urgent priority.

```tsx
import { memo, useCallback, useDeferredValue, useMemo, useState, type MemoExoticComponent, type ReactNode } from 'react';
import { TextInput, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { create } from 'zustand';

type Product = { id: string; name: string; price: number };

// Cart is shared, changes on taps: a store with selectors.
type CartState = { ids: string[]; add: (id: string) => void };
export const useCart = create<CartState>()(set => ({
  ids: [],
  add: id => set(s => ({ ids: [...s.ids, id] })), // updater: never stale
}));

// memo stops the parent's keystroke renders; the selector limits store updates to the count.
export const CartBadge = memo(function CartBadge() {
  const count = useCart(s => s.ids.length);
  return <Badge value={count} />;
});

export function SearchScreen() {
  // Query state stays in the screen, but nothing else subscribes to it through context.
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const products = useProducts();

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return q ? products.filter(p => p.name.toLowerCase().includes(q)) : products;
  }, [products, deferredQuery]);

  return (
    <View style={{ flex: 1 }}>
      <TextInput value={query} onChangeText={setQuery} />
      <FilterBar />
      <CartBadge />
      <ProductResults products={filtered} />
    </View>
  );
}

// Without memo, every urgent keystroke render would re-render the list as well.
const ProductResults = memo(function ProductResults({ products }: { products: Product[] }) {
  const add = useCart(s => s.add); // functions in the store are stable
  const renderItem = useCallback(
    ({ item }: { item: Product }) => <ProductCard product={item} onAdd={add} />,
    [add],
  );
  return <FlashList data={products} renderItem={renderItem} keyExtractor={p => p.id} />;
});

declare function useProducts(): Product[];
declare function Badge(props: { value: number }): ReactNode;
// Both wrapped in memo where they are defined.
declare const FilterBar: MemoExoticComponent<() => ReactNode>;
declare const ProductCard: MemoExoticComponent<(props: { product: Product; onAdd: (id: string) => void }) => ReactNode>;
```

`ProductCard` calls `onAdd(product.id)`, so the callback is shared by all rows. With the compiler on, the `memo`, `useMemo` and `useCallback` are optional, but the store, the deferred value, virtualisation and stable keys are not: the compiler cannot add those.

### Problem 2: Coalesce high-frequency updates

A WebSocket delivers up to 50 price ticks per second for 300 symbols. Rendering each tick separately drops JS frames. Write a hook that applies ticks at most once per animation frame, and make each row re-render only when its own price changes.

#### Solution

```tsx
import { useEffect } from 'react';
import { Text } from 'react-native';
import { create } from 'zustand';

type Tick = { symbol: string; price: number };
type PriceState = { prices: Record<string, number>; apply: (ticks: Tick[]) => void };

export const usePrices = create<PriceState>()(set => ({
  prices: {},
  apply: ticks =>
    set(state => {
      // One new object per flush, not per tick. Unchanged symbols keep their value,
      // so selectors for those rows return the same number and do not re-render.
      const next = { ...state.prices };
      for (const t of ticks) next[t.symbol] = t.price;
      return { prices: next };
    }),
}));

function parseTick(raw: string): Tick | null {
  try {
    const t = JSON.parse(raw);
    return typeof t?.symbol === 'string' && typeof t?.price === 'number' ? { symbol: t.symbol, price: t.price } : null;
  } catch {
    return null;
  }
}

export function usePriceFeed(socket: WebSocket) {
  useEffect(() => {
    let buffer = new Map<string, Tick>(); // last tick per symbol wins
    let frame: number | null = null;

    const flush = () => {
      frame = null;
      const ticks = [...buffer.values()];
      buffer = new Map();
      if (ticks.length) usePrices.getState().apply(ticks); // one store update per frame
    };

    const onMessage = (event: WebSocketMessageEvent) => {
      const tick = parseTick(String(event.data));
      if (!tick) return; // skip a malformed message instead of throwing in the handler
      buffer.set(tick.symbol, tick);
      if (frame === null) frame = requestAnimationFrame(flush);
    };

    socket.addEventListener('message', onMessage);
    return () => {
      socket.removeEventListener('message', onMessage);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [socket]);
}

export function PriceCell({ symbol }: { symbol: string }) {
  // Selects a primitive: re-renders only when this symbol's price changes.
  const price = usePrices(s => s.prices[symbol]);
  return <Text>{price?.toFixed(2) ?? '...'}</Text>;
}
```

The result is at most one store update and one React commit per frame, regardless of tick rate, and only rows whose price changed re-render. If even that is too much (for example a 1,000-row visible grid), throttle to 4 to 10 updates per second: humans cannot read prices changing 60 times a second anyway, and that is a product decision worth raising.

### Problem 3: Diagnose from a trace description

You record the Performance panel while pushing a "Trip details" screen. The Frames track shows four frames of 40 to 60 ms. The React Scheduler track shows one Blocking render of 110 ms followed by a cascading update of 35 ms. The Components track shows `TripMap` at 70 ms and `useTripSummary` effect triggering the cascade. What do you change?

#### Solution

Reasoning: the frames are lost on the JS thread (the React render is 110 ms, far beyond budget), so this is not a native mounting problem first. Two separate costs:

1. **`TripMap` renders for 70 ms.** A map with many markers or route points is being built in JS on the first render, during the navigation transition. Options: render a lightweight placeholder for the first frame and mount the map after the transition (for example in the navigator's `transitionEnd` event or by rendering it inside `startTransition` so it does not block the push); reduce what the map renders (cluster markers, simplify the polyline); memoise marker data outside render.
2. **The cascading update from `useTripSummary`.** An effect computes a summary after render and sets state, forcing a second render. Compute the summary during render with `useMemo`, or have the data layer return it already computed.

After the change, record again: the goal is a push transition with no frame over 16.67 ms on the reference Android device, the map appearing shortly after, and no cascading update in the Scheduler track. I would also add `performance.mark` calls at navigation start and map ready so the improvement is tracked in production.

## Recap

- Budget: 16.67 ms per frame at 60 Hz, 8.33 ms at 120 Hz. The JS thread and the UI thread drop frames independently; check which one first (Perf Monitor).
- A component re-renders when its state changes, its parent renders, a context it reads changes, or its store selection changes. Parent rendering is the default cause; props alone do not trigger it.
- A re-render costs JS time; Fabric only mounts real mutations. Wasted renders show up as low JS FPS with no visible change.
- Find renders with Highlight updates and the React DevTools Profiler ("why did this render"); place them in time with the Performance panel's React tracks (0.83+) and Frames track (0.89).
- Fix by cause: colocate state, pass children, split contexts, select narrowly from stores, virtualise lists, move animation to the native driver or Reanimated, defer with `useDeferredValue` or `useTransition`.
- The React Compiler 1.0 removes most manual `memo`/`useMemo`/`useCallback`, but not context fan-out, broad subscriptions, slow single renders or JS-driven animation; it skips components that break the Rules of React.
- Measure durations in release builds on a mid-range Android device; use `performance.mark`, `measure` and `PerformanceObserver` (long tasks) in production.
- Prevent regressions with compiler lint rules, render-count tests in CI, device benchmarks and per-screen budgets.
