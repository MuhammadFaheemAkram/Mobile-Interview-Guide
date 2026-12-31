---
title: Custom Hooks & the Rules of Hooks
summary: Why hooks must be called in the same order on every render, how React stores them as a list on each fiber, and how to design, type, lint and test production custom hooks such as useDebouncedValue, usePrevious, useInterval and a cancellable useFetch in React Native.
level: core
tags: [react, hooks, custom-hooks, rules-of-hooks, eslint, testing, react-native]
checked: 2026-12-23
---

## Overview

A **hook** is a function whose name starts with `use` and that lets a function component use a React feature: state (`useState`), side effects (`useEffect`), context (`useContext`), refs, transitions, and so on. A **custom hook** is your own function that calls other hooks to package a piece of stateful logic: debouncing a value, subscribing to app state, polling an endpoint, tracking keyboard height.

Custom hooks are the main unit of logic reuse in modern React. They replaced the older patterns (mixins, higher-order components, render props) for most purposes because they compose like ordinary functions and do not add wrapper components to the tree.

Two rules govern every hook call:

1. **Only call hooks at the top level** of a component or custom hook: not inside conditions, loops, nested functions, event handlers, or after an early return.
2. **Only call hooks from React functions**: function components and custom hooks, never from plain utilities or class components.

The one documented exception is `use` (React 19), which may be called inside conditions and loops, though still only during render.

Interviewers use this topic to see whether you understand **why** the rules exist (the linked list of hook state), whether you can write a correct custom hook under time pressure (debounce, previous value, interval, fetch with cancellation), and whether you know the tooling: the ESLint plugin, `renderHook` for tests, and how the React Compiler relates to the rules. Live hook-writing exercises are collected in the React hooks coding problems topic; this topic explains the mechanism and the design principles behind them.

> [!NOTE]
> **Coming from Flutter or iOS:** a custom hook is closest to a Flutter mixin on `State` or a reusable `ChangeNotifier` that a widget owns, or to a SwiftUI property wrapper (`@State`, `@StateObject`) combined with lifecycle modifiers. The important difference: a custom hook shares **logic**, never **state**. Two components calling `useDebouncedValue` each get their own private state, exactly as two widgets each get their own `State` object.

## How it works under the hood

### Hooks are stored by position, not by name

A function component has no instance to hold its state. React keeps the state on the component's **fiber** (the internal node that represents the component in the tree). The fiber has a field, `memoizedState`, that points to a **linked list of hook objects**, one per hook call, in call order.

On the **first render** (mount), each hook call appends a new node to the list: `useState` stores its value and update queue, `useRef` stores the ref object, `useEffect` stores the effect and its dependencies, `useMemo` stores the value and its dependencies.

On **every later render** (update), React walks the same list from the start. The first hook call reads node 1, the second reads node 2, and so on. Nothing records which variable a node belonged to. The **call order is the identity**.

```mermaid
flowchart LR
  F["Fiber: SearchScreen"] --> H1["Hook 1: useState query"]
  H1 --> H2["Hook 2: useRef input"]
  H2 --> H3["Hook 3: useEffect focus"]
  H3 --> H4["Hook 4: useMemo results"]
```

### Why conditional hooks break

If a hook is skipped on one render, every later hook reads the node of the hook before it. A `useState` might receive the ref object, an effect might compare its dependencies with a memo's dependencies. React warns about many of these mismatches in development ("React has detected a change in the order of Hooks called by SearchScreen") and throws when the count differs ("Rendered more hooks than during the previous render"), but in the worst case you get silently wrong state.

```tsx
function Profile({ userId }: { userId?: string }) {
  if (!userId) return <SignInPrompt />;         // early return BEFORE hooks...
  const [tab, setTab] = useState('posts');      // ...so this hook is skipped on some renders
  // Rules of hooks violation: the hook list changes shape between renders.
  // Here all hooks come and go together, so React does not even throw: going back to
  // no userId silently drops the tab state.
  return <ProfileTabs tab={tab} onChange={setTab} />;
}
```

The fix is always the same: call all hooks first, then branch. Or split the component, so the hook lives in a child that is only rendered when needed.

### The dispatcher: why hooks only work during render

`useState` is not one function. React's hooks module forwards every hook call to the **current dispatcher**, an object React swaps depending on what it is doing: a mount dispatcher on first render, an update dispatcher on re-renders, and nothing (or a dispatcher that throws) outside rendering. Calling a hook in an event handler, a timer or a plain function finds no valid dispatcher and throws **"Invalid hook call"**.

The same error appears when the app bundles **two copies of React**: the component calls hooks from one copy while the renderer set the dispatcher on the other. In React Native monorepos this is a classic Metro problem: a workspace package resolves its own `react` from its local `node_modules`. The fix is to make Metro resolve a single `react` (dependency hoisting, or `resolver.extraNodeModules` / `nodeModulesPaths` configuration), and to declare `react` as a peer dependency in internal packages. The project setup topic covers monorepo resolution.

### Why `use` is allowed in conditions

`use(promise)` and `use(context)` do not need a stable slot in the list. Reading a context only needs the provider stack, which is independent of hook order, and reading a promise relies on the promise object itself (and on Suspense) rather than on stored hook state. So React can allow `use` after an early return or inside a loop. It still requires a render dispatcher, so it cannot be called in an event handler or outside a component or hook, and it cannot be wrapped in `try`/`catch` because suspending works by interrupting rendering.

### A custom hook is just a function

There is no special runtime support for custom hooks. When `SearchScreen` calls `useDebouncedValue(query, 300)`, which calls `useState` and `useEffect`, those inner hooks simply append to **SearchScreen's** list. The custom hook has no fiber or state of its own. That is why:

- Each component that calls a custom hook gets independent state.
- A custom hook can return anything: a value, a tuple, an object, functions.
- The `use` prefix is a **convention with consequences**: the lint rules and the React Compiler use it to know which functions must follow the rules of hooks and which to compile.

### Effects and cleanup inside custom hooks

Effects declared inside a custom hook belong to the calling component. They run after that component commits and clean up when it unmounts or when their dependencies change. A custom hook that subscribes to something (an `AppState` listener, a keyboard listener, a WebSocket) must return a cleanup from its effect, or every component that uses it leaks a subscription. The `useEffect` topic covers effect timing and Strict Mode's double invocation, which will expose missing cleanups in development.

### Reading external state correctly: `useSyncExternalStore`

Many React Native custom hooks wrap something outside React: `AppState`, `Dimensions`, `Appearance`, NetInfo, an MMKV key, a module-level store. The correct primitive is `useSyncExternalStore(subscribe, getSnapshot)`. It subscribes and unsubscribes for you, reads a consistent snapshot during concurrent rendering (no "tearing", where two components show different values from the same store in one commit), and re-renders only when the snapshot changes by `Object.is`.

## Code examples

### `useDebouncedValue`: a derived value that lags behind

```tsx
import { useEffect, useState } from 'react';

/**
 * Returns `value` only after it has stopped changing for `delayMs`.
 * Typical use: search-as-you-type without a request per keystroke.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    // A newer value (or unmount) cancels the pending update.
    return () => clearTimeout(id);
  }, [value, delayMs]);

  return debounced;
}

// Usage in a screen
// const [query, setQuery] = useState('');
// const debouncedQuery = useDebouncedValue(query, 300);
// const results = useSearch(debouncedQuery);   // e.g. a TanStack Query hook keyed by the query
```

### `useDebouncedCallback`: debounce an action, not a value

Sometimes you want to debounce a **call** (saving a draft, sending a typing indicator) rather than a value. This version always calls the latest callback, cancels on unmount, and exposes `run`, `flush` and `cancel`.

```tsx
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';

export function useDebouncedCallback<Args extends unknown[]>(
  callback: (...args: Args) => void,
  delayMs: number,
) {
  // Latest-ref pattern: keep the newest callback without re-creating the debounced function.
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;      // written after commit, never during render
  });

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingArgs = useRef<Args | null>(null);

  // Cancel any pending call when the component unmounts.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return useMemo(() => {
    const cancel = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      pendingArgs.current = null;
    };
    const flush = () => {
      if (timer.current && pendingArgs.current) {
        clearTimeout(timer.current);
        timer.current = null;
        const args = pendingArgs.current;
        pendingArgs.current = null;
        latest.current(...args);      // refs are read in callbacks, not in render
      }
    };
    const run = (...args: Args) => {
      pendingArgs.current = args;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, delayMs);
    };
    return { run, cancel, flush };
  }, [delayMs]);
}

// const saveDraft = useDebouncedCallback((text: string) => api.saveDraft(id, text), 800);
// <TextInput onChangeText={saveDraft.run} onBlur={saveDraft.flush} />
```

> [!NOTE]
> Why not `useEffectEvent` here? Effect events may only be called from inside effects (including callbacks that an effect sets up, such as a timer or a listener). The `run` function returned by this hook is called from event handlers like `onChangeText`, so an effect event would break its contract and the lint rules would flag it. The latest-ref pattern, writing the ref in a layout effect and reading it only in callbacks, is the correct tool for "always call the newest function from an event handler".

### `usePrevious`, written so the React Compiler accepts it

The widely copied version stores the value in a ref inside an effect and **reads `ref.current` during render**. That breaks the rule that refs are not read during render: the compiler's `refs` rule flags it and the result can be wrong under concurrent rendering. This version uses the documented "adjust state during render" pattern instead.

```tsx
import { useState } from 'react';

/**
 * Returns the previous **distinct** value (not the value at the previous render),
 * or undefined until the value first changes. Pass a primitive or a stable reference:
 * an object created in the calling component would never settle ("Too many re-renders").
 */
export function usePrevious<T>(value: T): T | undefined {
  const [current, setCurrent] = useState(value);
  const [previous, setPrevious] = useState<T | undefined>(undefined);

  if (!Object.is(value, current)) {
    // Setting state during render of the same component is allowed:
    // React re-runs this component immediately, before rendering children.
    setPrevious(current);
    setCurrent(value);
  }
  return previous;
}

// const prevStatus = usePrevious(order.status);
// const showCourierBanner = prevStatus === 'preparing' && order.status === 'on_the_way';
```

Be ready to explain the semantic difference: this returns the previous **different** value, which is almost always what you want ("what did the status change from?"). The ref version returns the value from the previous **render**, which equals the current value after any unrelated re-render.

### `useInterval` with the latest callback

The naive `useEffect(() => { const id = setInterval(callback, ms); ... }, [callback, ms])` restarts the interval whenever the parent passes a new callback, which is every render. `useEffectEvent` (stable in React 19.2) solves it.

```tsx
import { useEffect, useEffectEvent } from 'react';

/** Calls `callback` every `delayMs`. Pass null to pause. */
export function useInterval(callback: () => void, delayMs: number | null): void {
  // An effect event always sees the latest props and state, and is not a dependency.
  const onTick = useEffectEvent(callback);

  useEffect(() => {
    if (delayMs === null) return;            // paused
    const id = setInterval(() => onTick(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);                             // restarts only when the delay changes
}

// function Countdown({ seconds, onDone }: { seconds: number; onDone: () => void }) {
//   const [left, setLeft] = useState(seconds);
//   useInterval(() => {
//     if (left <= 1) { onDone(); }
//     setLeft((l) => Math.max(0, l - 1));
//   }, left > 0 ? 1000 : null);
//   return <Text>{left}</Text>;
// }
```

### `useFetch` with cancellation and no races

A generic data hook is a common interview exercise even though production apps should use TanStack Query (covered in the state management section). The points interviewers look for: abort on unmount and on argument change, ignore stale responses, model loading and error states with a discriminated union, and do not set state after unmount.

```tsx
import { useEffect, useState } from 'react';

type FetchState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error };

export function useFetch<T>(url: string | null, parse: (json: unknown) => T): FetchState<T> {
  const [state, setState] = useState<FetchState<T>>({ status: url ? 'loading' : 'idle' });

  useEffect(() => {
    if (!url) {
      setState({ status: 'idle' });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading' });

    (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = parse(await res.json());     // validate, e.g. with zod
        if (controller.signal.aborted) return;    // the body can finish after the abort
        setState({ status: 'success', data });
      } catch (e) {
        if (controller.signal.aborted) return;    // superseded or unmounted: ignore
        setState({ status: 'error', error: e instanceof Error ? e : new Error(String(e)) });
      }
    })();

    // Runs when url changes or the component unmounts: cancels the request. With the
    // aborted checks above, a stale response can never overwrite newer state.
    return () => controller.abort();
  }, [url, parse]);   // parse must be stable: a module-level function or memoized

  return state;
}
```

> [!TIP]
> The `parse` dependency is a trap in its own right: if callers pass an inline arrow, the effect re-runs on every render and refetches forever. Either document that `parse` must be stable, wrap it with `useEffectEvent` inside the hook, or accept a schema object defined at module level. Stating this trade-off is what turns an average answer into a senior one.

### Wrapping a native event source: app state

React Native 0.89 ships a built-in `useAppState()` hook. Writing it yourself is still a classic exercise, and the same shape applies to any native event source.

```tsx
import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

function subscribe(onChange: () => void): () => void {
  const subscription = AppState.addEventListener('change', onChange);
  return () => subscription.remove();
}

// Module-level functions: stable identities, so React never resubscribes needlessly.
function getSnapshot(): AppStateStatus {
  return (AppState.currentState ?? 'unknown') as AppStateStatus; // typed as a plain string
}

export function useAppStateStatus(): AppStateStatus {
  return useSyncExternalStore(subscribe, getSnapshot);
}

// Derived hook: compose instead of duplicating.
export function useIsForeground(): boolean {
  return useAppStateStatus() === 'active';
}
```

### Testing a custom hook

`renderHook` from React Native Testing Library renders a tiny test component that calls your hook. Since version 14 it is asynchronous, so `renderHook`, `rerender`, `unmount` and `act` are awaited. Combine it with Jest fake timers for time-based hooks.

```tsx
import { act, renderHook } from '@testing-library/react-native';
import { useDebouncedValue } from './useDebouncedValue';

describe('useDebouncedValue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('only publishes the last value after the delay', async () => {
    const { result, rerender } = await renderHook(
      ({ value }: { value: string }) => useDebouncedValue(value, 300),
      { initialProps: { value: 'a' } },
    );
    expect(result.current).toBe('a');

    await rerender({ value: 'ab' });
    await rerender({ value: 'abc' });
    await act(async () => {
      jest.advanceTimersByTime(299);
    });
    expect(result.current).toBe('a');          // still waiting

    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current).toBe('abc');        // intermediate 'ab' never published
  });

  it('cancels the pending update on unmount', async () => {
    const { rerender, unmount } = await renderHook(({ v }: { v: number }) => useDebouncedValue(v, 100), {
      initialProps: { v: 1 },
    });
    await rerender({ v: 2 });
    await unmount();
    // Drain React's own short timers; a leaked 100 ms timeout would still be pending.
    jest.advanceTimersByTime(50);
    expect(jest.getTimerCount()).toBe(0);
  });
});
```

### Linting the rules

```javascript
// eslint.config.js (flat config)
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';

export default defineConfig([
  // rules-of-hooks (error), exhaustive-deps (warn) and the React Compiler rules
  // such as purity, refs, immutability and set-state-in-render.
  reactHooks.configs.flat.recommended,
  {
    rules: {
      // Many teams promote this to an error: missing dependencies are bugs, not style.
      'react-hooks/exhaustive-deps': 'error',
    },
  },
]);
```

In an Expo project on SDK 55 or later, `eslint-config-expo` already includes these rules.

## Pitfalls and interview traps

> [!TRAP]
> "Custom hooks share state between components." They share **logic**. Each call site runs the hook's `useState` calls inside its own component, so each gets separate state. To share state, lift it up, put it in context or use a store; the hook can then be a thin reader of that shared source.

> [!TRAP]
> Calling a hook after an early return: `if (!user) return null; const [x] = useState(0);`. The hook count differs between renders. Move every hook above the first `return`, or split the component. The exception is `use`, which may appear after an early return.

> [!TRAP]
> Calling a hook inside an event handler: `onPress={() => { const nav = useNavigation(); nav.goBack(); }}`. Hooks run during render, not in callbacks. Call `useNavigation()` at the top of the component and use the returned object inside the handler.

> [!TRAP]
> Naming a plain function `useSomething` when it calls no hooks, or naming a hook without `use`. The first gets the rules of hooks applied for no reason and confuses readers; the second hides hook calls from the linter, so conditional calls of it are never caught. The `use` prefix is a contract.

> [!WARNING]
> "Invalid hook call" in a monorepo or after adding a local package usually means two copies of React in the bundle. Check with `npm ls react` (or your package manager's equivalent), configure Metro to resolve one copy, and make internal packages declare `react` and `react-native` as peer dependencies.

> [!TRAP]
> Returning a new object or function from a custom hook on every render: `return { open: () => setOpen(true), close: ... }`. Consumers that put the result in a dependency array or pass it to memoised children re-run or re-render every time. Return stable functions (`useCallback`, or rely on the React Compiler), and document which returned values are stable.

> [!WARNING]
> Silencing `exhaustive-deps` with `// eslint-disable-next-line`. Almost every disable hides a stale closure. Fix the cause: use an updater function, move the function inside the effect, make the dependency stable, or use `useEffectEvent` for the "read latest without reacting" part.

> [!TRAP]
> A "mounted ref" hook (`const isMounted = useRef(false); useEffect(() => { isMounted.current = true; return () => { isMounted.current = false; }; }, []);`) to avoid setting state after unmount. React 18 removed the warning it was written to silence, it does nothing against races (a still-mounted component accepts the stale response), and the common variant that sets `true` only in `useRef(true)` stays `false` after Strict Mode's simulated remount. Cancel the work instead: `AbortController`, a cleanup flag local to the effect, or a query library.

## Interview questions

### Q1. What are the rules of hooks, and why do they exist?

Two rules: call hooks only at the top level of a component or custom hook, never in conditions, loops, nested functions or after early returns; and call them only from function components or custom hooks.

They exist because React identifies each hook by its **position** in the call sequence. A function component has no instance, so React stores its hook state on the component's fiber as a linked list, one node per hook call, in order. On every re-render React walks that list in the same order and gives the first `useState` call the first node, and so on. If a hook is skipped or added conditionally, every subsequent hook reads the wrong node. The rules guarantee the call order is identical on every render, which is what makes a stateless function look stateful.

### Q2. Where does React actually store the state of a `useState` call?

On the fiber, the internal node representing that component instance in the tree. The fiber's `memoizedState` field points to the first hook object; each hook object holds its own memoised state (the value for `useState`, the ref for `useRef`, the effect and dependencies for `useEffect`, the value and dependencies for `useMemo`), a queue of pending updates for state hooks, and a pointer to the next hook.

During a render React keeps a cursor into this list and advances it on each hook call. That is also why state survives re-renders but not remounts: a remount creates a new fiber with an empty list, so a changed `key` or a different component type at the same position resets all state.

### Q3. Why can `use` be called conditionally when other hooks cannot?

Because it does not depend on a stable slot in the hook list. For a context, `use` reads the value from the provider stack, which does not care about call order. For a promise, it reads the promise's status and value, or suspends if it is pending; the identity comes from the promise object, not from stored hook state. So React can allow `use` inside `if` blocks, loops and after early returns.

It is still a render-time API: it needs React's render dispatcher, so it cannot be called from an event handler, an effect or a plain function, and it cannot be inside `try`/`catch`, because suspension works by interrupting the render, which a `try` block would intercept.

### Q4. What is wrong with this component?

```tsx
function OrderDetails({ orderId }: { orderId: string | null }) {
  if (orderId === null) {
    return <Text>Select an order</Text>;
  }
  const order = useOrder(orderId);
  const [expanded, setExpanded] = useState(false);
  return <OrderCard order={order} expanded={expanded} onToggle={() => setExpanded((e) => !e)} />;
}
```

It calls `useOrder` and `useState` after an early return. When `orderId` goes from `null` to an id, the component renders with more hooks than before; when it goes back, fewer. If some hooks ran before the `return`, React would throw "Rendered more hooks than during the previous render" or "Rendered fewer hooks than expected". Here none do, and React's check misses the change between no hooks and some hooks, which is worse: going back to `null` silently drops the hook state, and the effects inside `useOrder` are not cleaned up. The lint rule `rules-of-hooks` flags it at edit time.

Two fixes. Split the component: `OrderDetails` renders the placeholder or `<OrderDetailsLoaded orderId={orderId} />`, and the hooks live in the child, which is only mounted when there is an id. Or call the hooks first and let `useOrder` accept `null` and return an idle state. The split is usually cleaner because it also resets the expanded state when switching orders if you add `key={orderId}`.

### Q5. Do two components that call the same custom hook share state?

No. A custom hook is a plain function that calls other hooks. Those calls are appended to the hook list of whichever component is rendering, so each component gets its own `useState` nodes and its own effects. Two screens using `useDebouncedValue` debounce independently.

If you want shared state, the shared part must live outside both components: lifted to a common parent, in a context, in a store such as Zustand, or in a cache such as TanStack Query. The custom hook can then wrap the access to that shared source, which is the pattern most libraries expose (`useQuery`, `useStore(selector)`).

### Q6. What does "Invalid hook call" mean, and what causes it in React Native projects?

It means a hook was called when React had no active render dispatcher. React forwards every hook call to the current dispatcher, which it sets only while rendering a function component.

The three causes: calling a hook outside a component render (in an event handler, a class component, a utility, at module level); mismatched versions of `react` and React Native, whose bundled renderer expects one exact React version; or two copies of React in the bundle, so the component's hooks import one copy while the renderer set the dispatcher on the other. In React Native the third is common in monorepos and with locally linked packages, because Metro may resolve `react` from a package's own `node_modules`. I check with `npm ls react`, make internal packages declare `react` as a peer dependency, and configure Metro's resolution so one copy is used.

### Q7. How would you write `useDebouncedValue`, and what are its edge cases?

State holds the debounced value. An effect keyed on the value and the delay starts a timeout that sets the state, and its cleanup clears the timeout. When the value changes again before the delay, the cleanup cancels the previous timer, so only the last value is published. Unmounting also runs the cleanup, so no update happens after unmount.

Edge cases worth mentioning: the first render returns the initial value immediately, which is usually right (an empty search); changing the delay restarts the timer; for object values, a new object with the same contents on every render restarts the timer forever, so callers should pass primitives or stable references; and if you need to debounce a call rather than a value (saving a draft), a debounced callback with `cancel` and `flush` is the better tool, because it can also flush on blur or when the app goes to the background.

### Q8. Write `usePrevious`. Is the common ref-based version correct?

The common version is `const ref = useRef<T | undefined>(undefined); useEffect(() => { ref.current = value; }); return ref.current;`. It works in simple cases but has two problems. It reads `ref.current` during render, which the Rules of React forbid; the React Compiler's `refs` lint rule flags it, and under concurrent rendering a render that is thrown away can leave the ref and the UI disagreeing. And its semantics are "the value at the previous render", so after any unrelated re-render it returns the current value, which is rarely what callers want.

The compiler-safe version keeps the current and previous values in state and, during render, if the incoming value differs from the stored current one, sets both. Setting state of the same component during render is an allowed pattern: React immediately re-runs the component before rendering its children. That returns the previous **distinct** value, which is what "what did the status change from?" needs.

### Q9. Why does a naive `useInterval` restart all the time, and how do you fix it?

The naive version puts the callback in the effect's dependencies: `useEffect(() => { const id = setInterval(cb, ms); return () => clearInterval(id); }, [cb, ms])`. Callers almost always pass an inline arrow, which is a new function on every render, so every render clears and re-creates the interval. If the component re-renders more often than the interval period (it often does, because the tick itself sets state), the callback may never fire.

The fix is to separate "react to the delay" from "call the latest callback". In React 19.2 and later, wrap the callback with `useEffectEvent` and depend only on the delay. Before that, the standard pattern was a ref updated in a layout effect, `latest.current = callback`, and the interval calls `latest.current()`. Either way the interval restarts only when the delay changes, and passing `null` pauses it.

### Q10. What should a custom hook return: a tuple or an object?

A tuple when there are two or three values that callers commonly rename, like `useState`'s `[value, setValue]` or a `useToggle` returning `[on, toggle]`. Destructuring a tuple lets each call site choose meaningful names, which matters when a component calls the hook twice.

An object when there are more than three values, when some are optional for most callers, or when the result may grow: `const { data, error, isLoading, refetch } = useOrders()`. Adding a field to an object is non-breaking; adding one to a tuple is awkward. Either way, I make returned functions stable and say so in the hook's documentation, and I return discriminated unions for async state so callers cannot read `data` while `status` is `'loading'`.

### Q11. Why is `useSyncExternalStore` the right tool for wrapping `AppState`, `Dimensions` or a module-level store?

Because it does three things a hand-written `useState` plus `useEffect` subscription gets wrong. It reads the current snapshot during render, so the first render already has the correct value instead of a stale initial value followed by a correction. It guarantees consistency during concurrent rendering: if the store changes while React is rendering a transition, React detects the change and re-renders synchronously, so two components never show different values from the same store in one commit (tearing). And it handles subscription and unsubscription for you, re-rendering only when the snapshot changes by `Object.is`.

The contract: `subscribe` and `getSnapshot` should be stable (module-level functions or memoised), and `getSnapshot` must return the same value when nothing changed, never a new object per call. React Redux and Zustand are built on it, and it is the right primitive for any hook that wraps a native event source.

### Q12. How do you prevent a fetch hook from showing stale data when its argument changes quickly?

Every request belongs to one execution of the effect, and the effect's cleanup cancels it. I create an `AbortController` inside the effect, pass its signal to `fetch`, and abort it in the cleanup. When the argument changes, React runs the cleanup of the old effect before starting the new one, so the old request is aborted and its response, if it still arrives, is ignored because I check `signal.aborted` before setting state.

Without cancellation, a slow response for "re" can arrive after a fast response for "react" and overwrite it: a race. A simpler variant is a local `let ignore = false` set to `true` in the cleanup, which ignores stale responses but does not cancel the network work. In production I would use TanStack Query, which keys requests by their arguments and handles cancellation, deduplication and caching. The async patterns topic goes deeper on races.

### Q13. How do you test a custom hook?

With `renderHook` from React Native Testing Library, which renders a tiny component that calls the hook and exposes `result.current`, `rerender` with new props, and `unmount`. State changes and timers are wrapped in `act` so React processes updates before assertions; from version 14 of the library these calls are async and awaited.

For time-based hooks I use Jest fake timers and advance them deterministically. For hooks that use context (navigation, a query client, an API client), I pass a `wrapper` option that renders the providers with fakes. For hooks around native modules, I mock the module at the boundary, usually with the mocks that come with the library or the React Native Jest preset, now published as `@react-native/jest-preset` since 0.85. And I test behaviour, not implementation: "only the last value is published after 300 ms", "no timers remain after unmount", not "useEffect was called twice".

### Q14. What does `exhaustive-deps` check, and when is it acceptable to disable it?

It checks that every reactive value (props, state, values derived from them, and functions defined in the component) used inside `useEffect`, `useLayoutEffect`, `useMemo`, `useCallback` and similar hooks is listed in the dependency array, and warns about unnecessary dependencies. Missing dependencies cause stale closures: the effect or callback keeps using values from an old render.

It is almost never acceptable to disable it. Each common reason has a proper fix: "I only want to run once" usually means the logic belongs in an event handler or the value is not really reactive; "the function changes every render" means move it inside the effect or make it stable; "I need the latest value but should not re-run" is exactly what `useEffectEvent` is for. In code review I treat a disable comment as a request for justification, and many teams make the rule an error.

### Q15. How does the React Compiler relate to the rules of hooks and to custom hooks?

The compiler assumes the rules of hooks and the wider Rules of React. In its default `infer` mode it compiles functions named like hooks (with the `use` prefix) that call other hooks, and functions named like components that return JSX or call hooks. A custom hook is therefore compiled like a component: its returned objects and functions are memoised automatically, so the "return stable functions" advice comes for free.

If a hook breaks the rules, for example by calling a hook conditionally or reading a ref during render, the compiler skips it and the compiler-powered lint rules report the problem. So the naming convention is no longer just style: a function named `useSomething` that does not call hooks is not compiled, and a hook named without the prefix is invisible to both the linter and the compiler.

### Q16. What makes a well-designed custom hook in a large codebase?

It has one responsibility and a name that says it: `useKeyboardHeight`, `useDebouncedValue`, `useOrderTracking`. Its inputs are explicit parameters or an options object, not hidden module state. Its output is typed precisely, with discriminated unions for async states. Returned functions are stable and documented as such. Subscriptions and timers are always cleaned up, and Strict Mode double mounting does not break it.

It composes rather than duplicates: `useIsForeground` built on `useAppStateStatus`. It does not hide expensive side effects behind an innocent name (a `useUser` that silently starts polling every second). It is tested with `renderHook`, including unmount and argument-change cases. And it is not a hook if it does not need to be: pure logic stays a plain function so it can be used anywhere, including outside React in a store or a background task.

### Q17. What does this render after the button is pressed once?

```tsx
function useCounter() {
  const [count, setCount] = useState(0);
  return { count, increment: () => setCount(count + 1) };
}

export function Pair() {
  const a = useCounter();
  const b = useCounter();
  return (
    <View>
      <Text>{a.count} {b.count}</Text>
      <Button title="Both" onPress={() => { a.increment(); b.increment(); a.increment(); }} />
    </View>
  );
}
```

It renders `1 1`. The two calls to `useCounter` create two independent `useState` nodes in `Pair`'s hook list, so `a` and `b` are separate counters. Within the press handler, `a.increment` closes over `count` from the render, which is `0`, so calling it twice sets `a` to `0 + 1` twice, ending at `1`, not `2`. The three updates are batched into one re-render. Using the updater form, `setCount((c) => c + 1)`, would make `a` end at `2`, which is the point the interviewer wants to hear.

### Q18. Your team has hundreds of custom hooks with inconsistent quality. How do you raise the bar?

I would start with tooling, because it scales better than review comments. Enable `eslint-plugin-react-hooks` with the recommended config, make `rules-of-hooks` and `exhaustive-deps` errors, and add the compiler-powered rules; that removes a whole class of stale closure and impurity bugs automatically. Then I would write a short hook guideline: naming, options objects for more than two parameters, typed discriminated results, stable returned functions, mandatory cleanup, and "prefer a library" for data fetching, forms and animation.

Next, a small shared `hooks` package with well-tested primitives (`useDebouncedValue`, `useInterval`, `useAppStateStatus`, `useLatest`-style helpers) so teams stop re-implementing them with subtle bugs, and a requirement that new hooks ship with `renderHook` tests including unmount. Finally, I would run a one-off audit with a script listing hooks that disable lint rules or have no tests, and fix the highest-traffic ones first. The measurable outcome is fewer lint suppressions and fewer production issues traced to stale state.

## Problem solving

### Problem 1: Fix the broken keyboard hook

This hook leaks listeners and sometimes reports a height of 0 when the keyboard is visible. Find all the problems and rewrite it.

```tsx
import { useState } from 'react';
import { Keyboard } from 'react-native';

export function keyboardHeight() {
  const [height, setHeight] = useState(0);
  Keyboard.addListener('keyboardDidShow', (e) => setHeight(e.endCoordinates.height));
  Keyboard.addListener('keyboardDidHide', () => setHeight(0));
  return height;
}
```

#### Solution

Problems: the name has no `use` prefix, so the linter and the compiler do not treat it as a hook; listeners are added **during render**, so every render adds two more listeners and none are ever removed; subscribing in render is a side effect, which Strict Mode doubles; and the initial value is always 0 even if the keyboard is already open when the component mounts.

```tsx
import { useEffect, useState } from 'react';
import { Keyboard, Platform, type KeyboardEvent } from 'react-native';

export function useKeyboardHeight(): number {
  // Initialise from the current keyboard state, so a component mounted
  // while the keyboard is open starts correct.
  const [height, setHeight] = useState(() => Keyboard.metrics()?.height ?? 0);

  useEffect(() => {
    // "Will" events fire before the animation on iOS; Android only has "Did".
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onShow = (e: KeyboardEvent) => setHeight(e.endCoordinates.height);
    const onHide = () => setHeight(0);

    const showSub = Keyboard.addListener(showEvent, onShow);
    const hideSub = Keyboard.addListener(hideEvent, onHide);
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return height;
}
```

Then say the senior part: for animating layout with the keyboard, a JS state hook is too late and too slow, because the value arrives on the JS thread after the animation starts. `react-native-keyboard-controller` exposes the keyboard height as a Reanimated shared value updated frame by frame on the UI thread, which is the production choice. The forms and keyboard topic covers it.

### Problem 2: A `usePolling` hook

Write `usePolling(fetcher, intervalMs)` that calls an async `fetcher` immediately and then every `intervalMs` after the previous call **finishes** (never overlapping), pauses while the app is in the background, always uses the latest `fetcher`, cancels in-flight work on unmount, and returns `{ data, error, lastUpdated }`.

#### Solution

```tsx
import { useEffect, useEffectEvent, useState } from 'react';
import { AppState } from 'react-native';

type PollState<T> = { data: T | undefined; error: Error | undefined; lastUpdated: number | undefined };

export function usePolling<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
): PollState<T> {
  const [state, setState] = useState<PollState<T>>({ data: undefined, error: undefined, lastUpdated: undefined });
  const [appState, setAppState] = useState(AppState.currentState);

  // Track foreground and background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', setAppState);
    return () => sub.remove();
  }, []);

  // Read the latest fetcher without restarting the loop when it changes.
  const runFetch = useEffectEvent((signal: AbortSignal) => fetcher(signal));

  const active = appState === 'active';

  useEffect(() => {
    if (!active) return;                         // paused in background
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const data = await runFetch(controller.signal);
        if (controller.signal.aborted) return;
        setState({ data, error: undefined, lastUpdated: Date.now() });
      } catch (e) {
        if (controller.signal.aborted) return;
        setState((prev) => ({ ...prev, error: e instanceof Error ? e : new Error(String(e)) }));
      }
      // Schedule the next call only after this one finished: no overlap.
      if (!controller.signal.aborted) timer = setTimeout(tick, intervalMs);
    };

    tick();                                      // immediate first call

    return () => {
      controller.abort();                        // cancel in-flight request
      if (timer) clearTimeout(timer);            // and the scheduled next tick
    };
  }, [active, intervalMs]);

  return state;
}
```

Points to call out: chained `setTimeout` instead of `setInterval` prevents overlapping calls when the network is slower than the interval; the effect restarts only on foreground changes and interval changes; `useEffectEvent` keeps the loop independent of the caller's inline `fetcher`; previous data is kept when an error occurs so the UI can show stale data with an error banner; and in production, TanStack Query's `refetchInterval` with its React Native `focusManager` integration does all of this, so the hand-written version is for interviews and for small apps.

### Problem 3: Make the hook stable for consumers

Consumers complain that `useCart()` makes their effects re-run on every render. Explain why and fix it without the React Compiler.

```tsx
export function useCart() {
  const store = useCartStore();
  return {
    items: store.items,
    add: (sku: string) => store.dispatch({ type: 'add', sku }),
    remove: (sku: string) => store.dispatch({ type: 'remove', sku }),
  };
}

// consumer:
// const { add } = useCart();
// useEffect(() => { if (deepLinkSku) add(deepLinkSku); }, [deepLinkSku, add]);
```

#### Solution

`add` and `remove` are new functions on every render, and the returned object is new too. Any consumer that lists them as dependencies, or passes them to memoised children, re-runs or re-renders every time. Here the effect adds the deep-linked item again on every render, which is a real bug (duplicate items), not just wasted work.

```tsx
import { useCallback, useMemo } from 'react';

export function useCart() {
  const store = useCartStore();
  const { dispatch, items } = store;          // assume dispatch is stable, like useReducer's

  const add = useCallback((sku: string) => dispatch({ type: 'add', sku }), [dispatch]);
  const remove = useCallback((sku: string) => dispatch({ type: 'remove', sku }), [dispatch]);

  // The object changes only when items change; add and remove never change.
  return useMemo(() => ({ items, add, remove }), [items, add, remove]);
}

declare function useCartStore(): {
  items: { sku: string; qty: number }[];
  dispatch: (a: { type: 'add' | 'remove'; sku: string }) => void;
};
```

Two further improvements: split into `useCartItems()` and `useCartActions()` so components that only add items never re-render on cart changes; and fix the consumer's effect, because "add an item when a deep link arrives" is an event, better handled where the deep link is received than in an effect that depends on render timing. With the React Compiler enabled, the memoisation above is inserted automatically, but the design points still apply.

## Recap

- Hooks are stored on the component's fiber as a linked list, identified by call order; the rules of hooks keep that order identical on every render.
- Call hooks at the top level of components and custom hooks only; `use` is the exception and may be conditional, but only during render.
- "Invalid hook call" means no render dispatcher: a hook outside render, mismatched `react` and renderer versions, or two copies of React (common in Metro monorepos).
- A custom hook shares logic, not state; each caller gets independent state and effects.
- Classic hooks to write fluently: `useDebouncedValue`, a debounced callback, a compiler-safe `usePrevious`, `useInterval` with `useEffectEvent`, `useFetch` with `AbortController`.
- Wrap external sources (`AppState`, stores, MMKV) with `useSyncExternalStore`; React Native 0.89 ships `useAppState()`.
- Return stable functions and typed, discriminated results; document what is stable.
- Test with `renderHook`, `act` and fake timers; cover unmount and argument changes.
- Enforce with `eslint-plugin-react-hooks` (`rules-of-hooks`, `exhaustive-deps`, compiler rules); the `use` prefix is what the linter and the React Compiler rely on.
