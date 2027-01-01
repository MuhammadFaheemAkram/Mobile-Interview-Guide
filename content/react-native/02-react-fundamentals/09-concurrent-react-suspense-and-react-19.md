---
title: Concurrent React, Suspense & React 19
summary: How interruptible rendering and priorities work, transitions with useTransition and useDeferredValue, Suspense for code and data with use, React 19 Actions with useActionState and useOptimistic, Activity and useEffectEvent from React 19.2, and exactly which of these work in React Native and which are DOM-only.
level: senior
tags: [react, concurrent, transitions, suspense, react-19, actions, activity, react-native]
checked: 2026-12-23
---

## Overview

Before React 18, rendering was **synchronous and all-or-nothing**: once React started rendering an update, it finished the whole tree before the JavaScript thread could do anything else. A slow render of a big list blocked every keystroke and tap behind it.

**Concurrent React** (React 18 onwards) makes rendering **interruptible** and **prioritised**. React can start rendering an update, pause to handle something more urgent, throw the unfinished work away if it is outdated, and commit only complete, consistent trees. Concurrency here does not mean multithreading: everything still runs on the single JS thread. It means React can **interleave** several pieces of rendering work and decide what to finish first.

On top of that engine sit the features interviewers ask about:

- **Transitions** (`useTransition`, `startTransition`) mark an update as non-urgent, so urgent input stays responsive.
- **`useDeferredValue`** lets part of the UI lag behind a fast-changing value.
- **Suspense** lets a component wait for code or data and show a fallback in the meantime; **`use`** (React 19) reads a promise or context during render.
- **Actions** (React 19) are transitions that can be **async**, with `useActionState` and `useOptimistic` for pending, result and optimistic states.
- **`<Activity>`** (React 19.2) hides part of the tree while keeping its state, and pre-renders hidden content at low priority.
- **`useEffectEvent`** (React 19.2) separates "read the latest value" from "react to a change" inside effects.

For React Native the key fact is that all of this requires the **New Architecture**. The legacy renderer only supported synchronous (legacy root) rendering. Fabric renders with a concurrent root, and since React Native 0.82 the New Architecture is the only architecture, so every current app can use these features. React Native 0.88 and 0.89 ship React 19.3. Some React 19 features are **DOM-only**: form actions on `<form>`, `useFormStatus`, document metadata and resource preloading, and the 19.3 `<ViewTransition>`; Fragment refs, also new in 19.3, are documented only for the DOM. Knowing which is which is itself a common senior question.

> [!NOTE]
> **Coming from Flutter or iOS:** Flutter has no direct equivalent of interruptible rendering: a `build` pass runs to completion within a frame, and you move work off the UI isolate to stay responsive. SwiftUI likewise evaluates `body` synchronously on the main actor. React's model is different: the render work itself can be paused and resumed between components on the JS thread, and a transition is closer to "render this in the background at low QoS, and only swap it in when complete". Suspense is roughly what a `FutureBuilder` does, but declared once at a boundary above many components instead of inside each widget.

## How it works under the hood

### Urgent and non-urgent updates

Every state update gets a **priority** (React calls them lanes; the reconciliation topic covers lanes in detail). Updates from discrete user input, a tap or a keystroke, are urgent and render synchronously. Updates wrapped in `startTransition` get a transition lane, which is lower.

During a transition render React works through the fiber tree in small units and can **yield** between them so urgent work can run: on the web about every 5 milliseconds, in React Native when another task, such as a touch event, is waiting. If an urgent update arrives, React pauses the transition, renders and commits the urgent update, then restarts or resumes the transition with the latest state. If a newer transition supersedes an older one, the older unfinished work is discarded.

```mermaid
sequenceDiagram
  participant U as User
  participant R as React on JS thread
  participant F as Fabric
  U->>R: tap Feed tab, startTransition
  R->>R: render heavy Feed, check for waiting tasks
  U->>R: types in search box, urgent
  R->>R: pause transition
  R->>F: commit search text
  R->>R: resume or restart Feed render
  R->>F: commit Feed when complete
```

Only the **render** phase is interruptible. The **commit** phase (applying the result, running layout effects) is always synchronous, so the user never sees a half-rendered tree.

### Why Fabric makes this possible in React Native

Concurrent rendering needs a renderer that can prepare a new UI tree without touching what is on screen. Fabric's shadow tree is **immutable**: React's render produces a new revision of the C++ shadow tree, and only a committed revision is laid out and mounted to native views. A transition render that gets discarded never reaches native views. The old bridge renderer applied mutations as they were produced, so it could not support this. Under the New Architecture, React's scheduler also runs on React Native's own runtime scheduler and event loop (covered in the bridgeless and event loop topic), which is how yielding, microtasks and rendering steps line up with the platform.

### `useTransition` and `startTransition`

```tsx
const [isPending, startTransition] = useTransition();
```

- `startTransition(fn)` runs `fn` **synchronously**, and every state update scheduled during it is marked as a transition.
- `isPending` becomes `true` immediately (in an urgent render) and stays `true` until the transition commits.
- The standalone `startTransition` imported from `react` does the same without `isPending`, and works outside components (in a store or a navigation listener).
- A transition cannot control a text input: the input's own value must update urgently, or typing feels broken. Transition the **expensive consequence**, not the input.

Since React 19, the function can be **async**. That is what React calls an **Action**: `isPending` stays `true` for the whole async function, including awaits. One limitation in React 19: state updates that happen **after** an `await` are not automatically part of the transition, because JavaScript has no standard way yet to carry the async context across the `await`. Wrap those updates in another `startTransition` call.

React 19.3 also changed transitions to render independently, so a slow transition no longer blocks an unrelated one.

### `useDeferredValue`

```tsx
const deferredQuery = useDeferredValue(query);
```

On an urgent update, React first re-renders with the **old** deferred value (cheap: memoised children skip), commits, and then schedules a background render with the new value. If `query` changes again before that background render finishes, React abandons it and starts again with the latest value. `deferredQuery !== query` tells you the UI is showing stale results.

It is the tool when you do not control the update (the value comes from props or a library) and want a slow part of the UI to lag behind. It only helps if the slow part is memoised (with `memo` or the React Compiler); otherwise the "cheap" first render is just as slow. Since React 19, a second argument provides an initial value for the first render: `useDeferredValue(value, initialValue)`.

### Suspense

A component **suspends** when it cannot render yet: it reads a pending promise with `use`, a lazy component's code has not loaded, or a Suspense-enabled library (TanStack Query's `useSuspenseQuery`, Apollo's `useSuspenseQuery`, Relay) has no data yet. React then looks for the nearest `<Suspense>` boundary above it and shows that boundary's `fallback`. When the promise resolves, React retries rendering the suspended subtree.

What happens depends on whether the content was already on screen and on the update's priority:

```mermaid
flowchart TD
  A["Component suspends"] --> B{"Boundary already showing content?"}
  B -->|"no, first mount"| C["Show fallback now"]
  B -->|"yes"| D{"Update is a transition?"}
  D -->|"yes"| E["Keep old content visible, isPending true"]
  D -->|"no, urgent"| F["Hide content, show fallback, keep state"]
  C --> G["Promise resolves, retry render, reveal content"]
  E --> G
  F --> G
```

Details that come up in interviews:

- **Transitions avoid unwanted fallbacks.** If navigating to a new filter suspends inside a transition, React keeps showing the current list rather than flashing a spinner. That is why data-driven navigation and tab switches should be transitions.
- **Hidden, not unmounted.** When already visible content suspends on an urgent update, React hides it and shows the fallback, but keeps its state. In Fabric the hidden host views are given `display: 'none'`, so they leave layout but are not destroyed. React cleans up the **layout effects** in the hidden content and runs them again on reveal, so code that measures views does not run against hidden views. (`<Activity>` goes further and cleans up all effects.)
- **React 19 commits fallbacks sooner.** When a component suspends, React 19 commits the nearest fallback immediately, then "pre-warms" the suspended siblings in the background, instead of first rendering all siblings before showing the fallback, as React 18 did.
- **Reveal throttling.** Nested boundaries that resolve at nearly the same time are revealed together after a short throttle (a few hundred milliseconds) to avoid a cascade of pop-ins.
- **Errors go to error boundaries.** A rejected promise read with `use` throws to the nearest error boundary, so you pair `<Suspense>` with an error boundary (covered in the component patterns topic).

### `use` with promises

`use(promise)` returns the resolved value, or suspends if the promise is pending, or throws the rejection to an error boundary. The rule that trips everyone up: **the promise must be stable across renders**. If you create it during render, each retry creates a new pending promise and the component suspends forever. Don't count on a warning: React prints one only if such a promise is already resolved; with a real request you just keep seeing the fallback. Promises should come from a cache: a Suspense-enabled library, a framework loader, a module-level cache keyed by arguments, or a parent that created the promise once and passed it down.

### React 19 Actions: `useActionState` and `useOptimistic`

```tsx
const [state, dispatch, isPending] = useActionState(action, initialState);
```

- `action(previousState, payload)` can be async; its return value becomes the new `state`.
- Calls to `dispatch` are **queued and run one after another**, each receiving the previous result. Two quick taps do not race.
- On the web, `dispatch` can be passed to `<form action>`. In React Native there is no `<form>`, so you call `dispatch` yourself **inside a transition** (`startTransition(() => dispatch(payload))`); React warns if you dispatch outside one.

```tsx
const [optimisticItems, addOptimistic] = useOptimistic(items, (current, newItem: Item) => [...current, newItem]);
```

- During an Action, `addOptimistic(value)` shows an immediate optimistic state computed from the real state.
- When the Action settles, the optimistic layer is dropped and the UI shows the real state, whatever it now is. If the server call failed and you did not update the real state, the optimistic item simply disappears: rollback for free.
- Optimistic updates must happen inside a transition or Action, and React warns otherwise.

### `<Activity>`

`<Activity mode="visible" | "hidden">` (React 19.2, in React Native since 0.83) is an alternative to conditional rendering:

- **hidden**: children are visually hidden (display none in Fabric), their **effects are cleaned up**, their **state is kept**, and updates to them are deferred until React has nothing more urgent to do.
- **visible**: children are shown, effects are mounted again, updates proceed normally.

This gives two capabilities: keep a screen's state (scroll position, typed text, selection) while it is not shown, and **pre-render** content the user is likely to see next at low priority. The cost is memory: hidden trees and their native views stay alive.

### `useEffectEvent`

Stable in React 19.2. It creates a function that always sees the latest props and state, but is not reactive: it is not a dependency, and changing what it reads does not re-run the effect. Call it only from inside effects (including callbacks an effect sets up). The `useEffect` topic covers it in depth; the custom hooks topic uses it for `useInterval`.

### What works in React Native

| Feature | Version | React Native |
| --- | --- | --- |
| `useTransition`, `startTransition` | React 18, async since 19 | Yes (New Architecture) |
| `useDeferredValue` (with `initialValue`) | 18, `initialValue` in 19 | Yes |
| `<Suspense>` for `lazy` and data | 18 | Yes |
| `use(promise)`, `use(context)` | 19 | Yes |
| `useActionState` | 19 | Yes, dispatch inside `startTransition` |
| `useOptimistic` | 19 | Yes |
| `ref` as a prop, ref cleanup functions, `<Context>` as provider | 19 | Yes |
| `<Activity>`, `useEffectEvent` | 19.2 | Yes, since RN 0.83 |
| `cacheSignal` | 19.2 | Server Components only |
| `<form action>`, `useFormStatus`, `requestFormReset` | 19 | No, `react-dom` only |
| `<title>`, `<meta>`, stylesheet precedence, `preload`/`preinit` | 19 | No, DOM only |
| `<ViewTransition>`, `addTransitionType` | 19.3 stable | No, DOM only for now; React Native support is in progress |
| Fragment refs | 19.3 stable | Documented for the DOM only; Fabric has part of the API (`observeUsing`, `getClientRects`), so do not rely on it |
| Server Components, `react-dom/static` prerendering | 19 | Not part of a standard React Native app |

## Code examples

### Tab switch with `useTransition`

```tsx
import { useState, useTransition, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

type Tab = 'overview' | 'activity' | 'analytics';

export function AccountScreen() {
  const [tab, setTab] = useState<Tab>('overview');
  const [isPending, startTransition] = useTransition();

  function selectTab(next: Tab) {
    // The tab content is expensive to render; keep the tab bar responsive.
    startTransition(() => setTab(next));
  }

  return (
    <View style={styles.container}>
      <View style={styles.tabBar}>
        {(['overview', 'activity', 'analytics'] as const).map((t) => (
          <Pressable key={t} onPress={() => selectTab(t)} accessibilityRole="tab" accessibilityState={{ selected: t === tab }}>
            <Text style={[styles.tab, t === tab && styles.selected]}>{t}</Text>
          </Pressable>
        ))}
        {isPending ? <ActivityIndicator style={styles.spinner} /> : null}
      </View>
      {/* While the transition renders, the old tab stays visible and interactive. */}
      <View style={[styles.content, isPending && styles.dimmed]}>
        {tab === 'overview' && <OverviewTab />}
        {tab === 'activity' && <ActivityTab />}
        {tab === 'analytics' && <AnalyticsTab />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  tabBar: { flexDirection: 'row', gap: 16, padding: 16, alignItems: 'center' },
  tab: { fontSize: 16, opacity: 0.6 },
  selected: { opacity: 1, fontWeight: '700' },
  spinner: { marginLeft: 'auto' },
  content: { flex: 1 },
  dimmed: { opacity: 0.6 },
});

declare function OverviewTab(): ReactNode;
declare function ActivityTab(): ReactNode;
declare function AnalyticsTab(): ReactNode;
```

### Search with `useDeferredValue`

```tsx
import { memo, useDeferredValue, useState } from 'react';
import { FlatList, Text, TextInput, View } from 'react-native';

type Product = { id: string; name: string };

// Must be memoized (or compiled) so the urgent render with the old query is cheap.
const Results = memo(function Results({ query, products }: { query: string; products: Product[] }) {
  const q = query.toLowerCase();
  const filtered = products.filter((p) => p.name.toLowerCase().includes(q));   // slow for 20,000 items
  return <FlatList data={filtered} keyExtractor={(p) => p.id} renderItem={({ item }) => <Text>{item.name}</Text>} />;
});

export function ProductSearch({ products }: { products: Product[] }) {
  const [query, setQuery] = useState('');           // urgent: the input stays snappy
  const deferredQuery = useDeferredValue(query);    // lags behind under load
  const isStale = query !== deferredQuery;

  return (
    <View style={{ flex: 1 }}>
      <TextInput value={query} onChangeText={setQuery} placeholder="Search products" autoCorrect={false} />
      <View style={{ flex: 1, opacity: isStale ? 0.5 : 1 }}>
        <Results query={deferredQuery} products={products} />
      </View>
    </View>
  );
}
```

### Suspense for data with a Suspense-enabled query

```tsx
import { Suspense, type ReactNode } from 'react';
import { ActivityIndicator, Text } from 'react-native';
import { QueryErrorResetBoundary, useSuspenseQuery } from '@tanstack/react-query';
import { ErrorBoundary } from 'react-error-boundary';

function OrderSummary({ orderId }: { orderId: string }) {
  // Suspends until data exists; data is never undefined here.
  const { data: order } = useSuspenseQuery({
    queryKey: ['order', orderId],
    queryFn: async () => {
      const res = await fetch(`https://api.example.com/orders/${orderId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);   // fetch does not reject on 404 or 500
      return (await res.json()) as Order;
    },
  });
  return <Text>{order.title}: {order.total}</Text>;
}

export function OrderScreen({ orderId }: { orderId: string }) {
  return (
    // Error boundary outside, Suspense inside: a rejected load shows the error UI.
    // Without the query reset, "Retry" would rethrow the cached error and never refetch.
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <ErrorBoundary onReset={reset} fallbackRender={({ resetErrorBoundary }) => <RetryView onRetry={resetErrorBoundary} />}>
          <Suspense fallback={<ActivityIndicator style={{ marginTop: 32 }} />}>
            <OrderSummary orderId={orderId} />
          </Suspense>
        </ErrorBoundary>
      )}
    </QueryErrorResetBoundary>
  );
}

type Order = { id: string; title: string; total: string };
declare function RetryView(props: { onRetry: () => void }): ReactNode;
```

### `use` with a promise created once, outside render

```tsx
import { Suspense, use } from 'react';
import { Text } from 'react-native';

type Profile = { name: string; city: string };

// A tiny cache keyed by id, so the same promise is returned on every render and retry.
const profileCache = new Map<string, Promise<Profile>>();
function fetchProfile(id: string): Promise<Profile> {
  let p = profileCache.get(id);
  if (!p) {
    p = fetch(`https://api.example.com/profiles/${id}`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<Profile>;
    });
    profileCache.set(id, p);
  }
  return p;
}

function ProfileCard({ profilePromise }: { profilePromise: Promise<Profile> }) {
  const profile = use(profilePromise);           // suspends while pending
  return <Text>{profile.name} from {profile.city}</Text>;
}

export function ProfileScreen({ id }: { id: string }) {
  return (
    <Suspense fallback={<Text>Loading profile...</Text>}>
      <ProfileCard profilePromise={fetchProfile(id)} />
    </Suspense>
  );
}
```

A hand-written cache like this never evicts or invalidates, and it keeps a rejected promise forever, so a retry fails again without a request; in production, use a library or framework that owns the cache.

### An Action with `useActionState` and `useOptimistic`

```tsx
import { startTransition, useActionState, useOptimistic, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';

type Comment = { id: string; text: string; pending?: boolean };
type State = { comments: Comment[]; error: string | null };

async function postComment(postId: string, text: string): Promise<Comment> {
  const res = await fetch(`https://api.example.com/posts/${postId}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`Could not post (HTTP ${res.status})`);
  return (await res.json()) as Comment;
}

export function Comments({ postId, initial }: { postId: string; initial: Comment[] }) {
  const [draft, setDraft] = useState('');

  // Dispatches are queued: two quick sends run one after another, never in parallel.
  const [state, dispatch, isPending] = useActionState<State, string>(
    async (prev, text) => {
      try {
        const saved = await postComment(postId, text);
        return { comments: [...prev.comments, saved], error: null };
      } catch (e) {
        return { ...prev, error: e instanceof Error ? e.message : 'Unknown error' };
      }
    },
    { comments: initial, error: null },
  );

  // Optimistic layer over the real comments; dropped when the action settles.
  const [visible, addOptimistic] = useOptimistic(state.comments, (current, text: string) => [
    ...current,
    { id: `temp-${current.length}`, text, pending: true },
  ]);

  function send() {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    // No <form action> in React Native: start the Action ourselves.
    startTransition(() => {
      addOptimistic(text);
      dispatch(text);
    });
  }

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={visible}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => <Text style={{ opacity: item.pending ? 0.5 : 1 }}>{item.text}</Text>}
      />
      {state.error ? <Text accessibilityRole="alert">{state.error}</Text> : null}
      <TextInput value={draft} onChangeText={setDraft} placeholder="Add a comment" />
      <Pressable onPress={send} disabled={draft.trim().length === 0} accessibilityRole="button">
        <Text>{isPending ? 'Sending...' : 'Send'}</Text>
      </Pressable>
    </View>
  );
}
```

If `postComment` fails, the action returns the previous comments plus an error. The optimistic comment disappears when the Action settles because the real list does not contain it, and the error message explains why: rollback without any manual bookkeeping. The typed text is lost, though, because `send` cleared the draft: a real screen puts it back or offers a retry, and sends a client-generated id so that a retry after a timeout cannot post twice.

### `<Activity>` to keep and pre-render tabs

```tsx
import { Activity, useState, type ReactNode } from 'react';
import { View } from 'react-native';

type TabKey = 'home' | 'search' | 'profile';

export function TabsHost() {
  const [active, setActive] = useState<TabKey>('home');
  return (
    <View style={{ flex: 1 }}>
      {/* Hidden tabs keep their state (scroll position, typed query),
          their effects are cleaned up, and their updates run at low priority. */}
      <Activity mode={active === 'home' ? 'visible' : 'hidden'}>
        <HomeTab />
      </Activity>
      <Activity mode={active === 'search' ? 'visible' : 'hidden'}>
        <SearchTab />
      </Activity>
      <Activity mode={active === 'profile' ? 'visible' : 'hidden'}>
        <ProfileTab />
      </Activity>
      <TabBar active={active} onChange={setActive} />
    </View>
  );
}

declare function HomeTab(): ReactNode;
declare function SearchTab(): ReactNode;
declare function ProfileTab(): ReactNode;
declare function TabBar(props: { active: TabKey; onChange: (t: TabKey) => void }): ReactNode;
```

In real apps a navigation library usually manages tab screens. React Navigation keeps visited screens mounted, and `react-native-screens` can "freeze" inactive screens (its `enableFreeze`, built on Suspense through `react-freeze`) so they do not re-render while hidden. `<Activity>` is the React-level primitive for the same idea, and it also cleans up effects, which stops hidden screens from polling or holding subscriptions.

## Pitfalls and interview traps

> [!TRAP]
> "Concurrent React runs rendering on multiple threads." No. Everything still runs on the single JS thread. Concurrency means React can pause a render between components, handle urgent work, and resume or discard the paused work. To use more threads you need worklets, native modules or other runtimes, covered in the concurrency section.

> [!TRAP]
> Wrapping a controlled `TextInput`'s own state update in `startTransition`. The input value must update urgently, or characters lag and, on Android, can get lost. Keep the input state urgent and transition (or defer) the expensive work that depends on it.

> [!TRAP]
> "`startTransition` delays the function." It runs the function **synchronously**. Only the state updates scheduled inside it are marked as low priority. A `setTimeout` or debounce delays; a transition prioritises.

> [!WARNING]
> State updates after an `await` inside an async transition are not part of the transition in React 19. `startTransition(async () => { const data = await load(); setItems(data); })` sets `items` with normal priority. Wrap the late update: `startTransition(() => setItems(data))`.

> [!TRAP]
> Creating a promise during render and passing it to `use`: `use(fetch(url).then(r => r.json()))`. Every retry creates a new pending promise, so the component suspends forever. Cache the promise outside render, receive it from a parent that created it once, or use a Suspense-enabled library.

> [!TRAP]
> Wrapping `use` in `try`/`catch` to handle errors. Suspension and errors propagate by interrupting rendering, and `use` inside `try` is not allowed. Handle rejected promises with an error boundary, or catch in the promise chain (`promise.catch(() => fallbackValue)`) before passing it to `use`.

> [!WARNING]
> `useDeferredValue` without memoisation does nothing useful. The point is that the first render with the old value is cheap because memoised children skip. If the slow component is not memoised (by `memo` or the React Compiler), both renders are slow.

> [!TRAP]
> Assuming every React 19 feature works in React Native. `<form action>`, `useFormStatus`, document metadata tags, resource preloading and `<ViewTransition>` work only in the DOM, and Fragment refs are documented only for it. In React Native you call action dispatchers yourself inside `startTransition` and animate with Reanimated or the Animated API.

> [!WARNING]
> `<Activity mode="hidden">` keeps native views and state alive. Hiding ten heavy screens keeps ten screens of memory, image buffers included. Use it for a few likely destinations, and measure memory on low-end Android devices.

## Interview questions

### Q1. What does "concurrent rendering" mean in React, and what does it not mean?

It means React's render phase is interruptible and prioritised. React can start rendering an update, yield to the host between components when other work is waiting, handle an urgent update such as a tap or a keystroke, and then resume the paused work or throw it away if newer state made it obsolete. The commit phase stays synchronous, so users only ever see complete, consistent trees.

It does not mean multithreading. All rendering still happens on the single JS thread. It also does not make a slow component faster: a component that takes 200 milliseconds to render still takes 200 milliseconds. What changes is that those 200 milliseconds can be split and scheduled behind urgent input, so the app stays responsive. In React Native this requires the New Architecture, because Fabric can prepare a new immutable shadow tree without touching the mounted views.

### Q2. What is the difference between `useTransition` and `useDeferredValue`?

Both mark work as non-urgent; they differ in where you apply them. `useTransition` wraps the **state update**: you control the `setState` call and say "this update can wait", and you get `isPending` to show progress. `useDeferredValue` wraps a **value**: you do not control the update (the value comes from props, a store or a library), and you want a slow part of the UI to render with a lagging copy of it.

With `useDeferredValue`, React first renders with the old value, which is cheap if the slow subtree is memoised, then renders the new value in the background, abandoning it if the value changes again. A practical rule: tab switches and filter changes you trigger yourself, use a transition; search results driven by a text field, keep the input urgent and defer the query passed to the results.

### Q3. Does `startTransition` delay its callback?

No. It calls the callback synchronously, right away. Every state update scheduled while the callback runs is tagged with a transition priority, and React renders those updates in an interruptible way. If you need a delay, use a timer or a debounce; if you need responsiveness while something expensive renders, use a transition. The two combine well: debounce the network request, transition the rendering of the results.

### Q4. What happens when a component suspends?

It means the component cannot render yet because a promise it needs is pending: it called `use` on an unresolved promise, it is a `lazy` component whose module is not ready, or a Suspense-enabled library has no data. React stops rendering that subtree and looks for the nearest `<Suspense>` boundary above it.

On first mount, React shows the boundary's fallback; in React 19 it commits the fallback immediately and then pre-renders the suspended siblings in the background. When the promise resolves, React retries the render. If the boundary was already showing content, the behaviour depends on priority: in a transition, React keeps the old content visible and `isPending` is true; in an urgent update, it hides the existing content, keeping its state, and shows the fallback. A rejected promise goes to the nearest error boundary.

### Q5. Why does navigating to a new category flash a spinner, and how do you stop it?

Because the update that changes the category is urgent, so when the new list suspends while its data loads, React must replace the already visible content with the Suspense fallback. Users see the list disappear and a spinner appear, even for a fast request.

Wrapping the category change in `startTransition` (or using a navigation or data library that does so) tells React this update can wait: it keeps the current list on screen until the new one is ready, and `isPending` lets me show a subtle indicator, such as dimming the list or a small spinner in the header. For first loads, a well-placed boundary with a skeleton is right; for subsequent changes, transitions avoid the jarring flash.

### Q6. What is wrong with this code?

```tsx
function Weather({ city }: { city: string }) {
  const forecast = use(fetch(`https://api.example.com/weather/${city}`).then((r) => r.json()));
  return <Text>{forecast.summary}</Text>;
}
```

It creates a new promise on every render. The first render suspends on promise A; when React retries after A resolves, it renders `Weather` again, which creates promise B, which is pending, so it suspends again, forever. Nothing is logged for a real request like this; React only warns about an uncached promise if it is already resolved.

The promise must be stable: create it outside render, for example in a cache keyed by city, in a framework loader, or in a parent that creates it once and passes it down; or use a Suspense-enabled library such as TanStack Query's `useSuspenseQuery`, which manages the cache, deduplication and errors. There is also no error handling: a failed request would throw to the nearest error boundary, so there should be one.

### Q7. How do React 19 Actions differ from plain transitions?

An Action is a transition whose function is **async**. In React 18, `startTransition` only accepted a synchronous function, so `isPending` could not cover a network request. In React 19, `startTransition(async () => { await save(); setSaved(true); })` keeps `isPending` true for the entire async function.

Around that, React 19 added hooks for the common needs of mutations: `useActionState` for the result of an action with sequential queuing, and `useOptimistic` for optimistic UI that rolls back automatically. On the web, actions also integrate with `<form action>` and `useFormStatus`, which do not exist in React Native. One caveat in React 19: updates after an `await` are not automatically part of the transition, so they need their own `startTransition`.

### Q8. How do you use `useActionState` in React Native without forms?

`useActionState(action, initialState)` returns the current state, a `dispatch` function and `isPending`. The action receives the previous state and the payload and returns the next state, synchronously or asynchronously. On the web you pass `dispatch` to a `<form action>`; in React Native you call it yourself from a press handler, and you must call it inside a transition, `startTransition(() => dispatch(payload))`, otherwise React warns that it was dispatched outside an action context.

The behaviour worth highlighting: dispatches are queued and run sequentially, each receiving the result of the previous one. So two quick taps on "Add to cart" produce two ordered requests and a consistent final state, rather than two racing requests. If you need parallel independent mutations, `useActionState` is the wrong tool; a mutation library like TanStack Query's `useMutation` fits better.

### Q9. How does `useOptimistic` roll back on failure?

`useOptimistic(state, updateFn)` returns an optimistic version of `state` and a function to add an optimistic change. While an Action or transition is running, React shows `updateFn(state, optimisticValue)`. When the Action settles, React drops the optimistic layer and renders the real `state` again.

So rollback is implicit: if the server call fails and the action does not change the real state (or returns the previous state with an error), the optimistic item disappears when the Action ends. If it succeeds, the action updates the real state, which now contains the confirmed item, and the optimistic copy is replaced by it. The only discipline needed is to make sure the real state is updated within the same Action, and to show an error explaining why an item vanished.

### Q10. What does `<Activity>` do, and when would you use it in a React Native app?

`<Activity mode="hidden">` hides its children without unmounting them: the host views are hidden (display none in Fabric), effects are cleaned up, state is kept, and any updates to the hidden tree are processed at the lowest priority. Switching to `mode="visible"` shows the children and re-runs their effects. It shipped in React 19.2 and has been available in React Native since 0.83.

Uses: keeping a tab's scroll position and typed text while another tab is shown; pre-rendering the screen the user will most likely open next, so it appears instantly; keeping a heavy drawer or sheet ready. Compared with leaving a screen mounted, effects are cleaned up, so hidden screens stop polling and release subscriptions. The cost is memory, so I limit it to a few likely destinations and measure on low-end Android devices. Navigation libraries already manage much of this for screens, so `<Activity>` matters most for custom containers.

### Q11. Which React 19 features are DOM-only?

The `react-dom` integrations: `<form action>` and `formAction`, `useFormStatus` and `requestFormReset`; document metadata (`<title>`, `<meta>`, `<link>` hoisting); stylesheet precedence and async script handling; resource preloading APIs such as `preload` and `preinit`; the static prerendering APIs; and in React 19.3, `<ViewTransition>` with `addTransitionType`, which the React team says works only in the DOM for now. Fragment refs, also from 19.3, are documented only in DOM terms, so I would not use them in React Native yet. Server Components and `cacheSignal` are not part of a standard React Native app.

Everything in the `react` package core works in React Native on the New Architecture: transitions and async Actions, `useDeferredValue`, Suspense, `use`, `useActionState`, `useOptimistic`, `ref` as a prop and ref cleanup, `<Context>` as a provider, `<Activity>` and `useEffectEvent`.

### Q12. What does the screen show while this transition is pending, and what after?

```tsx
function Feed() {
  const [filter, setFilter] = useState('all');
  const [isPending, startTransition] = useTransition();
  return (
    <View>
      <Button title="Following" onPress={() => startTransition(() => setFilter('following'))} />
      {isPending && <Text>Updating...</Text>}
      <Suspense fallback={<Text>Loading feed...</Text>}>
        <Posts filter={filter} />
      </Suspense>
    </View>
  );
}
```

Assume `Posts` suspends while loading each filter, and "all" is already loaded. After the press, the screen shows the existing "all" posts plus "Updating...". The new render with `filter = 'following'` suspends, but because it is a transition and the boundary is already showing content, React keeps the old content instead of showing "Loading feed...". When the data arrives, React commits the "following" posts and `isPending` turns false, removing "Updating...".

If the press called `setFilter('following')` directly, without the transition, the screen would replace the posts with "Loading feed..." until the data arrived.

### Q13. In what order do these comments end up, and how many requests run in parallel?

```tsx
const [state, dispatch] = useActionState(async (prev: string[], text: string) => {
  await delay(text === 'first' ? 500 : 100);
  return [...prev, text];
}, []);

// in a press handler:
startTransition(() => {
  dispatch('first');
  dispatch('second');
});
```

The final state is `['first', 'second']`, and only one action runs at a time. `useActionState` queues dispatches: the second call waits until the first finishes and receives its result as `prev`. So even though "second" would finish faster on its own, it starts after "first" completes, about 600 milliseconds in total, and the order is guaranteed. With two independent `fetch` calls in a plain handler, "second" would finish first and, depending on how state is merged, could be overwritten by the slower "first": the race `useActionState` is designed to prevent.

### Q14. Why do transitions need the New Architecture in React Native?

Concurrent rendering requires that React can render a new version of the tree without affecting what is on screen, discard it if it becomes outdated, and commit it atomically. The legacy renderer sent view mutations across the bridge as they were produced, so there was no way to prepare a tree off screen; React Native ran React in legacy synchronous mode.

Fabric keeps an immutable shadow tree in C++. React's render produces a new tree revision; only when React commits is the revision laid out with Yoga and mounted to native views. Uncommitted revisions are simply dropped. Fabric also supports synchronous layout reads and integrates React's scheduler with React Native's event loop. Since 0.82 the New Architecture is the only option, so in current apps these features are always available; in an interview about an older codebase, "transitions did nothing on the old architecture" is a useful fact.

### Q15. How does Suspense handle content that was already visible but suspends again on an urgent update?

React cannot show a half-updated tree, and the update is urgent, so it shows the nearest boundary's fallback. But it does not unmount the existing content: it hides it, keeping component state, and in Fabric the hidden host views get `display: 'none'`. React cleans up the layout effects inside the hidden subtree and runs them again when the content is revealed, because measurements of hidden views would be meaningless; passive effects stay connected.

The general lesson is that a component can be disconnected and reconnected without unmounting: Suspense does it for layout effects, `<Activity mode="hidden">` does it for all effects, and Strict Mode simulates it in development. Effects with correct cleanup survive all three. It is also why I prefer transitions for updates that may suspend: they avoid hiding visible content in the first place.

### Q16. How would you introduce Suspense-based data fetching into an existing React Native app that uses `isLoading` flags everywhere?

Incrementally, screen by screen. First, I would make sure the data layer supports it: TanStack Query, Apollo and Relay all have Suspense hooks, so I would not write a custom promise cache. Then I would pick a new or rewritten screen, add an error boundary and a Suspense boundary at the screen level with a skeleton fallback, switch its queries to the suspense variants, and remove the `isLoading` branches, which simplifies components because data is never undefined.

The decisions to make as a team: where boundaries go (per screen at minimum, per independent section where sections load at different speeds); making navigation and filter changes transitions so visible content is not replaced by fallbacks; avoiding request waterfalls, because sequential components that each suspend load one after another, so I prefetch in route loaders or start queries in the parent; and testing, because tests need to await the resolved content. I would measure time to content and perceived jank before and after on a mid-range Android device.

### Q17. What does `useEffectEvent` solve, and how is it different from putting the function in a ref?

It solves the conflict between "this effect should re-run when X changes" and "this effect needs to read the latest Y, but must not re-run when Y changes". Without it, you either list Y as a dependency (and the effect reconnects too often) or suppress the lint rule (and risk stale values). `useEffectEvent(fn)` returns a function that always sees the latest props and state, is not a dependency, and is understood by the lint rules.

The older pattern was a ref updated after each render, with the effect calling `ref.current()`. It works, but it is manual, easy to get wrong (updating the ref during render breaks the Rules of React), and the linter cannot reason about it. The restriction on `useEffectEvent` is that it is for effects only: call it from inside effects or callbacks they set up, never during render, and do not pass it to other components. For "always call the latest callback from an event handler", the ref pattern is still the right tool.

### Q18. Your app's search screen feels laggy on low-end Android when typing. Walk me through using concurrent features to fix it, and their limits.

First I reproduce the lag in a release build, then record it with the Performance panel of React Native DevTools, which needs a development build, to confirm it is JS-thread rendering, not network or UI thread work. If each keystroke re-renders a list of thousands of results synchronously, the input waits for that render.

The fix: keep the `TextInput` state urgent; pass `useDeferredValue(query)` to the results component; make sure the results are memoised (`memo` or the React Compiler) so the urgent render skips them; show staleness by comparing `query` and the deferred value. Typing now commits immediately, and the results catch up when React has time, abandoning intermediate renders.

The limits: concurrent rendering only schedules work, it does not shrink it. If filtering itself takes 300 milliseconds of synchronous JavaScript inside one component, React cannot interrupt the middle of that function. Then I also fix the work: virtualise the list with FlatList or FlashList, filter on an index or in SQLite, debounce network search, or move heavy computation off the JS thread. Concurrent features plus less work is the complete answer.

### Q19. Your team wants to adopt React 19 Actions across the app. What guidance do you give?

Use them where they simplify: single-screen mutations with a pending state and optimistic UI, such as liking, commenting, toggling a setting, submitting a small form. `useActionState` gives ordered, queued mutations and the latest result; `useOptimistic` gives rollback for free. In React Native, always start them with `startTransition`, and wrap updates after an `await` in another `startTransition`.

Where they do not replace existing tools: server cache invalidation, retries, offline queues and cross-screen consistency are still the job of a data layer like TanStack Query (mutations with `onMutate` rollbacks and invalidation) or an outbox for offline-first apps. Mixing both is fine: an Action can call a query library's mutation. I would write one reference implementation, add lint rules and a short decision table to our guidelines, and make sure tests cover the queued and optimistic paths, including failures.

## Problem solving

### Problem 1: Make the filter change smooth

This screen replaces the whole list with a spinner every time the user changes the sort order, and the sort buttons feel sticky on older phones. Fix both without changing the data hook, which already supports Suspense.

```tsx
export function Transactions() {
  const [sort, setSort] = useState<'date' | 'amount'>('date');
  return (
    <View style={{ flex: 1 }}>
      <SortButtons value={sort} onChange={setSort} />
      <Suspense fallback={<ActivityIndicator />}>
        <TransactionList sort={sort} />
      </Suspense>
    </View>
  );
}
```

#### Solution

```tsx
import { Suspense, useState, useTransition, type ReactNode } from 'react';
import { ActivityIndicator, View } from 'react-native';

type Sort = 'date' | 'amount';

export function Transactions() {
  const [selected, setSelected] = useState<Sort>('date');   // urgent: drives the button highlight
  const [sort, setSort] = useState<Sort>('date');           // transition: drives the list
  const [isPending, startTransition] = useTransition();

  function onChange(next: Sort) {
    setSelected(next);                          // the tapped button highlights immediately
    startTransition(() => setSort(next));       // the expensive list update can wait
  }

  return (
    <View style={{ flex: 1 }}>
      <SortButtons value={selected} onChange={onChange} busy={isPending} />
      <View style={{ flex: 1, opacity: isPending ? 0.6 : 1 }}>
        <Suspense fallback={<ActivityIndicator />}>
          <TransactionList sort={sort} />
        </Suspense>
      </View>
    </View>
  );
}

declare function SortButtons(props: { value: Sort; onChange: (s: Sort) => void; busy: boolean }): ReactNode;
declare function TransactionList(props: { sort: Sort }): ReactNode;
```

Two states, two priorities: the button highlight is urgent, so it responds on the next frame, while the list's sort is a transition. When `TransactionList` suspends for the new sort, React keeps the old list visible (dimmed via `isPending`) instead of showing the fallback, and the long list's re-render becomes interruptible, so further taps stay responsive. The fallback still appears on the very first load, which is correct. Splitting "what the control shows" from "what the expensive view renders" is the same idea as keeping a text input urgent and deferring its results.

### Problem 2: Optimistic toggle with rollback

Write a `FollowButton` that toggles "Follow" and "Following" instantly, calls `api.setFollow(userId, value)`, prevents two requests from racing, and reverts with a message if the request fails. Use React 19 APIs only.

#### Solution

```tsx
import { startTransition, useActionState, useOptimistic } from 'react';
import { Pressable, Text, View } from 'react-native';

type FollowState = { following: boolean; error: string | null };

export function FollowButton({ userId, initiallyFollowing }: { userId: string; initiallyFollowing: boolean }) {
  // Queued: each toggle waits for the previous request, so the server sees them in order.
  const [state, dispatch] = useActionState<FollowState, boolean>(
    async (prev, next) => {
      try {
        await api.setFollow(userId, next);
        return { following: next, error: null };
      } catch {
        return { following: prev.following, error: 'Could not update. Please try again.' };
      }
    },
    { following: initiallyFollowing, error: null },
  );

  const [optimisticFollowing, setOptimisticFollowing] = useOptimistic(
    state.following,
    (_current, next: boolean) => next,
  );

  function onPress() {
    const next = !optimisticFollowing;
    startTransition(() => {
      setOptimisticFollowing(next);   // instant UI
      dispatch(next);                 // real request, queued
    });
  }

  return (
    <View>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: optimisticFollowing }}>
        <Text>{optimisticFollowing ? 'Following' : 'Follow'}</Text>
      </Pressable>
      {state.error ? <Text accessibilityRole="alert">{state.error}</Text> : null}
    </View>
  );
}

declare const api: { setFollow(userId: string, value: boolean): Promise<void> };
```

Why it works: the optimistic value shows immediately; the action queue serialises requests so "follow, unfollow, follow" reaches the server in order; on failure the action returns the previous real value, so when the Action settles the optimistic layer disappears and the button shows the true state, with an error. Rapid taps compute `next` from the optimistic value, which is what the user sees. One refinement: a timeout does not mean that the server refused, so on a timeout re-read the follow state from the server instead of reverting to the old value.

### Problem 3: Predict the render sequence

`Profile` and `Posts` each suspend until their data loads; profile data takes 200 ms and posts take 1 second. What does the user see over time, and how would you change the boundaries if the product wants the profile header as soon as possible?

```tsx
<Suspense fallback={<FullScreenSpinner />}>
  <Profile />
  <Posts />
</Suspense>
```

#### Solution

With one boundary around both, the user sees the full-screen spinner until **both** have loaded, about 1 second, then everything at once. In React 19, React commits the fallback as soon as the first child suspends, then pre-renders the siblings in the background, so both requests start early (as long as the data layer starts fetching when the component first renders, not only after the previous sibling resolves).

To show the header first, give the posts their own nested boundary:

```tsx
<Suspense fallback={<FullScreenSpinner />}>
  <Profile />
  <Suspense fallback={<PostsSkeleton />}>
    <Posts />
  </Suspense>
</Suspense>
```

Now: spinner until about 300 ms (the profile is ready after 200 ms, but React leaves 300 ms between showing one fallback and the next), then the profile header with a posts skeleton, then posts at about 1 second. Boundaries are a design decision about loading sequence: group what should appear together, and nest what may appear later. To avoid a waterfall when `Posts` only starts fetching after `Profile` renders, prefetch both at the route level (a loader, or starting both queries in the parent).

## Recap

- Concurrent rendering makes the render phase interruptible and prioritised on the single JS thread; commits stay synchronous. In React Native it requires Fabric, which is always on since 0.82.
- `startTransition` runs its function immediately and marks the updates inside as non-urgent; `isPending` reports progress. Never transition a controlled input's own value.
- `useDeferredValue` renders a lagging copy of a value; it only helps if the slow subtree is memoised. React 19 added `initialValue`.
- Suspense shows the nearest fallback when a component waits for code or data; in transitions React keeps old content instead. Re-suspended content is hidden, not unmounted, and its layout effects are cleaned up. React 19 commits fallbacks immediately and pre-renders siblings.
- `use(promise)` needs a stable, cached promise; errors go to error boundaries, and `use` cannot sit in `try`/`catch`.
- Actions are async transitions; updates after `await` need their own `startTransition` in React 19. `useActionState` queues dispatches; `useOptimistic` rolls back automatically. In React Native, dispatch inside `startTransition`.
- `<Activity>` (19.2, RN 0.83+) hides a subtree, keeps state, cleans up effects and pre-renders at low priority; it costs memory.
- DOM-only: form actions, `useFormStatus`, metadata and resource APIs, `<ViewTransition>` with `addTransitionType` (19.3). Fragment refs (19.3) are documented only for the DOM.
- Concurrent features schedule work; they do not shrink it. Pair them with virtualisation, memoisation and moving heavy work off the JS thread.
