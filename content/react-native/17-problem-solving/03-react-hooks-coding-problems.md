---
title: React Hooks Coding Problems
summary: Seventeen write-a-hook and build-a-component problems with full TypeScript solutions, tests and traps, from useDebounce and useInterval to a race-safe useFetch, an undoable reducer, an infinite list hook, a selector store on useSyncExternalStore and useOptimistic.
level: senior
tags: [react, hooks, typescript, custom-hooks, testing, problem-solving, react-19, live-coding]
checked: 2026-12-23
---

## Overview

"Write a hook that..." is the most common React coding question after "build this screen". It is short enough for 20 to 30 minutes, and it exposes everything an interviewer cares about in a small space: whether you understand that every render is a snapshot, whether you clean up what you start, whether you can keep a function stable without freezing stale values, whether you handle races, and whether your API is pleasant to use and type-safe.

This topic is a problem bank. Each problem has the brief as an interviewer would say it, the points they score, a complete TypeScript solution for React 19 and React Native 0.89, a test where the behaviour is subtle, and the traps people fall into. The problems get harder as you go: the first five are classics every candidate should be able to write from memory, the middle ones are the "senior screen" problems (forms, undo, pagination, persistence), and the last ones test React 19 features and component design.

Theory is kept short here because it lives elsewhere: the rules of hooks and how hooks are stored are covered in the Custom Hooks and Rules of Hooks topic, effects in the useEffect and the Component Lifecycle topic, and memoisation in the Memoization and the React Compiler topic. This page is about writing the code under pressure.

> [!NOTE]
> **Coming from Flutter or iOS:** a custom hook is the closest thing React has to a reusable `StatefulWidget` mixin or a small SwiftUI `@Observable` model that a view owns. It is a plain function whose name starts with `use` and that calls other hooks; the state lives on the component that calls it, one copy per caller. There is no `dispose` method: whatever you start in an effect, you stop in that effect's cleanup function, much like pairing `initState` with `dispose` or `.task` with its automatic cancellation.

## How it works under the hood

Five mechanisms explain almost every bug and every good solution on this page.

**Hooks are slots in call order.** React stores each component's hook state in a linked list on its fiber. On every render, the first `useState` call reads slot one, the second reads slot two, and so on. That is why hooks cannot be called conditionally or in loops: a skipped call shifts every later slot. A custom hook simply contributes its slots to the caller's list.

**Each render is a snapshot.** Props, state and every function created during a render capture the values of that render. A callback passed to `setInterval` in the first render sees the first render's state forever. This is the "stale closure", and most hook problems are about avoiding it without making the hook re-subscribe on every render.

**Effects run after commit, child first.** `useLayoutEffect` callbacks run synchronously after React mutates the native tree and before the frame is shown; `useEffect` callbacks run after that. Within each phase, children run before parents. Before an effect re-runs, and when the component unmounts, React calls its cleanup. In development, Strict Mode mounts, unmounts and mounts again once, to prove your cleanup works.

**Refs are a mutable box outside the render cycle.** `useRef` gives you the same object on every render, and writing `ref.current` does not trigger a render. Refs are for values the UI does not display: timer ids, the latest callback, an in-flight flag, an `AbortController`. Reading or writing a ref during render makes output depend on something React does not track, and the React Compiler's lint rules flag it.

**Effect Events read the latest values without re-subscribing.** `useEffectEvent` (stable since React 19.2) returns a function you call from inside an effect. It always sees the latest props and state, and it is deliberately not a dependency. It replaces the old "store the callback in a ref and update it in a layout effect" pattern for callbacks that are only called from effects.

```mermaid
flowchart LR
  A["Render: call hooks in order"] --> B["Commit: mutate native tree"]
  B --> C["Layout effects, child first"]
  C --> D["Frame shown"]
  D --> E["Passive effects, child first"]
  E --> F["State change schedules next render"]
  F --> A
```

> [!NOTE]
> **Coming from Flutter or iOS:** the render function is like `build` or a SwiftUI `body`: it must be pure and can run many times. An effect is the place for side effects, the equivalent of `initState`/`didUpdateWidget`/`dispose` collapsed into one function keyed by dependencies. A ref is like a non-`@Published` stored property: it keeps a value without invalidating the view.

### A template for every hook answer

Interviewers like seeing the same disciplined shape every time:

1. **Say the API first.** "It takes a value and a delay and returns the debounced value." Write the signature with types before the body.
2. **Decide what is state and what is a ref.** Anything shown in the UI is state; everything else (timers, flags, latest callbacks) is a ref.
3. **Write the effect with its cleanup in the same breath.** If it subscribes, it unsubscribes; if it starts a timer, it clears it; if it fetches, it aborts.
4. **Check the three lifecycle events.** What happens when inputs change, when the component unmounts mid-operation, and when Strict Mode mounts it twice?
5. **Test the subtle path.** A race, a timer, or an unmount, using fake timers and `renderHook`.

### Testing setup used on this page

The tests use Jest with `@react-native/jest-preset` and React Native Testing Library 14, which targets React 19. In version 14, `render`, `renderHook`, `rerender`, `unmount`, `fireEvent` and `act` all return promises and must be awaited. On version 13 they are synchronous; drop the `await` and the code is otherwise the same.

```typescript
// jest.config.js equivalent, shown as TypeScript for clarity
const config = {
  preset: '@react-native/jest-preset',
  // Fake timers are switched on per test with jest.useFakeTimers()
};
export default config;
```

## Code examples

The pattern below appears in several solutions: keep the latest callback without making it a dependency. It is shown once here in both forms so the problems can refer to it.

```tsx
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';

// React 19.2 and later: an Effect Event. Call it only from inside effects.
export function useOnInterval(callback: () => void, delayMs: number) {
  const onTick = useEffectEvent(callback);
  useEffect(() => {
    const id = setInterval(() => onTick(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]); // onTick is intentionally not a dependency
}

// Before React 19.2, or when the function is called from event handlers too:
// a "latest ref" updated after every commit.
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value; // runs before passive effects and user events can read it
  });
  return ref;
}
```

> [!TIP]
> Use `useEffectEvent` when the function is only called from effects (timers, subscriptions). Use a latest ref when the hook returns a stable function that callers invoke from event handlers, such as a debounced callback, because Effect Events must not be called during render or passed to other components.

## Pitfalls and interview traps

> [!TRAP]
> **Putting a callback in the dependency array of an interval or subscription.** Callers usually pass inline arrows, so the dependency changes every render and the interval restarts every render, which on a 1-second timer means it may never fire. Keep the callback out of the dependencies with `useEffectEvent` or a latest ref.

> [!TRAP]
> **Objects and arrays as dependencies.** `useFetch(url, { headers })` with an inline object refetches on every render and can loop forever if the fetch sets state. Either take primitives, ask callers to memoise, or compare with a serialised key.

> [!TRAP]
> **Setting state after the work it belongs to was superseded.** An old request that resolves late overwrites newer data. Abort it in cleanup and also check `signal.aborted` (or a request id) before every `setState` after an `await`.

> [!TRAP]
> **Storing derived values in state and syncing them with an effect.** Validation errors, "is loading" flags and filtered lists can usually be computed during render from the real state. Syncing them with effects causes an extra render with inconsistent values in between.

> [!TRAP]
> **Forgetting Strict Mode.** In development your effect runs, cleans up and runs again. A hook that opens a socket without closing it, or that counts "mounts" in a module variable, will show doubled behaviour. Interviewers often ask "what happens in Strict Mode?" to see whether your cleanup is symmetrical.

> [!WARNING]
> Never call a hook inside a condition, loop, callback or after an early `return`. If a hook should only "run" sometimes, call it unconditionally and pass a flag (`useInterval(cb, paused ? null : 1000)`), or move the condition inside its effect.

## Interview questions

### Q1. How do you approach a "write a custom hook" question?

I start with the API, because a hook is a design question as much as a coding one. I say the signature out loud with types, for example "`useDebouncedValue<T>(value: T, delayMs: number): T`", and confirm edge cases with the interviewer: what happens when the delay changes, whether the first value is returned immediately, whether there is a cancel or flush. Then I decide what is state and what is a ref, write the effect together with its cleanup, and walk through three events: inputs change, the component unmounts mid-operation, and Strict Mode double-mounts it. I finish with one test of the subtle path, usually with fake timers. That order shows the interviewer I think about lifetime and correctness first and syntax second.

### Q2. Why do stale closures happen in hooks, and how do you fix them?

Every render creates new functions that capture that render's props and state. If an effect subscribes once with an empty dependency array, the callback it registered keeps the first render's values forever. There are four fixes, and choosing the right one is the point of the question. If the stale value is state you are updating, use the functional updater `setCount(c => c + 1)`, which needs no captured value at all. If the subscription should restart when the value changes, list it as a dependency. If you need the latest value inside an effect without restarting it, use `useEffectEvent`. If a stable function you return must read the latest props when called from an event handler, keep them in a ref updated in a layout effect. The wrong fix is disabling the exhaustive-deps lint rule.

### Q3. When should a custom hook use state, and when a ref?

State is for values the component renders: if changing it should change what is on screen, it is state. Refs are for values that support the logic but are not displayed: timer ids, `AbortController`s, an "in flight" flag that guards against double calls, the latest version of a callback, a cache. The test I use is "would the user see a difference if this changed and nothing re-rendered?" If yes, state; if no, a ref. Using state for an in-flight flag is a common bug, because two calls in the same tick both read the old `false` value before the re-render; a ref is updated synchronously and catches the second call.

### Q4. How do you keep a function returned from a hook stable, and does the React Compiler change that?

A returned function is stable if it has the same identity across renders, which matters when callers pass it to memoised children or put it in effect dependencies. I build it with `useCallback` or `useMemo` over only the values that truly change its behaviour, and read everything else from refs. A debounced callback, for example, is created once per delay value and reads the latest user callback from a ref, so its timer survives re-renders. The React Compiler, which reached 1.0 in October 2025, memoises components and hooks automatically, so manual `useCallback` matters less in compiled code. It does not remove the need for refs in this case, because the compiler preserves semantics: if the user callback changes every render, the compiler's memoised version changes too, and a debounced function rebuilt on every render would lose its pending timer. Stability by design still beats stability by memoisation.

### Q5. What is the difference between `useEffect`, `useLayoutEffect` and `useEffectEvent` when writing hooks?

`useEffect` normally runs after the frame is shown and is the default for subscriptions, timers and fetching. `useLayoutEffect` runs synchronously after React mutates the native tree but before the frame is shown, so it is for measuring layout or writing a ref that must be current before a passive effect or an event reads it. In React Native's New Architecture, layout effects run synchronously and can read layout without a visible flicker, which is one reason the old async bridge workarounds disappeared. `useEffectEvent` is not an effect at all: it creates a function that always sees the latest render's values and that you call from inside an effect, so you can read a prop like `onTick` without making the effect re-subscribe when it changes.

### Q6. How do you handle races and cancellation in a data-fetching hook?

Two layers. First, abort: create an `AbortController` in the effect, pass its signal to `fetch`, and call `abort()` in the cleanup, so a superseded or unmounted request stops using the network. Second, guard state writes: after every `await`, check `signal.aborted` (or compare a request id held in a ref) before calling `setState`, because a response can already be on its way when you abort. I also prefer to key the result by the request it belongs to, storing `{ key, data }` and deriving "loading" as "the stored key is not the current key". That makes stale results harmless even if one slips through, and it removes the need to set a loading flag synchronously inside the effect.

### Q7. Why derive state instead of syncing it with an effect?

Because an effect runs after the render, so syncing creates one render where the derived value is wrong, and then a second render to fix it. Validation errors computed from form values, a filtered list computed from items and a query, or a loading flag computed from "the result's key does not match the current key" can all be computed during render, cheaply, with `useMemo` if they are expensive. React's own guidance, "you might not need an effect", says the same: effects are for synchronising with external systems, not for computing values from other values. The newer compiler-powered lint rules in `eslint-plugin-react-hooks` also warn about calling `setState` synchronously inside an effect body.

### Q8. What does Strict Mode do to a custom hook, and how do you make the hook resilient?

In development, Strict Mode renders components twice to catch impure render logic, and mounts a component, unmounts it and mounts it again to catch missing cleanups (in React Native from the first component that mounts after the app's first render). A hook is resilient when its effect is symmetrical: everything it starts, its cleanup stops, and starting again after a stop works. Concretely, timers are cleared, subscriptions removed, sockets closed and requests aborted, and module-level counters or singletons are not mutated during render. A useful test is to imagine the user navigating away and back instantly: that is exactly what Strict Mode simulates, and production will do it for real with `<Activity>` hiding and showing a subtree in React 19.2.

### Q9. What does this print on the first mount, without Strict Mode?

```tsx
function Child() {
  useEffect(() => {
    console.log('child effect');
    return () => console.log('child cleanup');
  });
  useLayoutEffect(() => {
    console.log('child layout');
  });
  console.log('child render');
  return null;
}

function Parent() {
  useEffect(() => {
    console.log('parent effect');
  });
  console.log('parent render');
  return <Child />;
}
```

It prints `parent render`, `child render`, `child layout`, `child effect`, `parent effect`. Rendering goes top-down, so the parent's function runs first. Commit-phase work goes bottom-up within each phase: all layout effects run before any passive effect, and children's effects run before their parent's. `child cleanup` does not print on the first mount; it prints before the child effect runs again or when the child unmounts. In Strict Mode during development you would also see each render line twice, and then `child cleanup`, `child layout`, `child effect` and `parent effect` during the simulated remount.

### Q10. What is wrong with this hook?

```tsx
function useUser(id: string) {
  const [user, setUser] = useState<User | null>(null);
  const options = { headers: { Accept: 'application/json' } };
  useEffect(() => {
    fetch(`${API_URL}/users/${id}`, options)
      .then((r) => r.json())
      .then(setUser);
  }, [id, options]);
  return user;
}
```

Three things. First, `options` is a new object every render, so the effect runs after every render; each fetch sets state, which renders, which creates a new `options`, which fetches again: an infinite loop. Move the constant outside the component or into the effect. Second, there is no cancellation: if `id` changes quickly, an older response can arrive last and show the wrong user. Add an `AbortController`, abort in cleanup and ignore aborted results. Third, there is no error or loading state, and HTTP errors are treated as success because `fetch` only rejects on network failure; check `response.ok`. In production I would also validate the JSON instead of trusting its shape, and probably use TanStack Query, which handles caching and deduplication.

### Q11. Why use `useSyncExternalStore` instead of `useState` plus a subscription effect?

Because of tearing and timing. With a subscription in `useEffect`, the component renders with a value read during render, then subscribes after commit, so a change in between is missed unless you re-read; and under concurrent rendering, two components can render with different snapshots of the same store in one commit. `useSyncExternalStore(subscribe, getSnapshot)` lets React read the snapshot during render, check it again before commit, and re-render synchronously if it changed, so every component sees a consistent value. The contract is strict: `getSnapshot` must return the same value (by `Object.is`) when nothing changed, otherwise React re-renders until it throws "Maximum update depth exceeded". Zustand and Redux's `useSelector` are built on it; Jotai's default `useAtomValue` is not, it uses its own reducer and subscription.

### Q12. How do you test a custom hook?

With `renderHook` from React Native Testing Library, which renders a tiny component that calls the hook and exposes `result.current`. In version 14 it is async: `const { result, rerender, unmount } = await renderHook(...)`. For timers I use `jest.useFakeTimers()` and advance time inside `await act(async () => { jest.advanceTimersByTime(300); })` so state updates flush. For async work I inject the dependency, such as a `fetchPage` function, and return deferred promises I resolve by hand, which lets me reproduce a race deterministically. I test behaviour, not implementation: what the hook returns after a sequence of inputs, not which refs it used. And I always include an unmount test to prove the cleanup runs.

### Q13. Should a custom hook return an array or an object?

Return a tuple when there are two values that callers will rename, the way `useState` does: `const [value, setValue] = usePersistentState(...)`. Return an object when there are three or more values or when callers only need some of them: `const { items, loadMore, refresh, status } = useInfiniteList(...)`. Objects are easier to extend without breaking callers, which matters for shared hooks used by several teams. With tuples, add `as const` so TypeScript infers a tuple instead of an array of a union.

### Q14. How do you type generic hooks well?

Let inference do the work: parameters that carry the type (`initialValue: T`, `fetchPage: (cursor) => Promise<Page<T>>`) mean callers never write the generic explicitly. Model status as a discriminated union so impossible combinations cannot be represented, for example `{ status: 'error'; error: Error }` instead of separate `isError` and `error` fields. For field names use `keyof V` and indexed access `V[K]`, so `setField('email', 42)` fails to compile. Return `as const` tuples. Avoid `any` in public signatures; use `unknown` for untrusted data such as JSON and narrow it with a parser.

### Q15. When would you not write a custom hook?

When the behaviour is a solved problem with sharp edges. Server state (caching, deduplication, refetch on focus, retries, pagination, offline persistence) is TanStack Query or RTK Query territory; a home-grown `useFetch` is fine in an interview and a liability in a large app. Forms at scale are `react-hook-form` with a schema validator. Global state is a store library. I also avoid hooks that only wrap one other hook with no added behaviour, because they add indirection without abstraction. The interview answer I give is "I can write it, and here is how, but in production I would reach for X because it already handles Y and Z".

### Q16. How do `useOptimistic` and `useActionState` change the patterns on this page?

They move some state machines into React. `useActionState(action, initialState)` wraps an async function and gives you the latest result and an `isPending` flag, and it queues submissions so they run in order; that replaces a hand-written "submit, set pending, set error" hook for simple forms. `useOptimistic(state, updateFn)` gives you a temporary value to show while an action is in flight; when the action finishes, React drops the optimistic value and shows the real state again, so rollback on failure happens automatically. Both only work with updates inside a transition or action. They do not replace cancellation, debouncing or pagination hooks, and they are most valuable when combined with a server state library that owns the confirmed data.

### Q17. How would you design a shared hooks package for several apps and teams?

I would keep it small and boring. Each hook has one job, a typed API that returns objects for extensibility, no hidden global state, and injected dependencies (a `fetch`, a storage adapter, a clock) so apps can configure and test it. It is tested with `renderHook` and fake timers, documented with examples of the traps it prevents, and versioned with semantic versioning and a changelog, because a behaviour change in `useDebouncedCallback` can break dozens of screens. I would lint consumers with `eslint-plugin-react-hooks` so custom hooks get dependency checking too (the `additionalHooks` option covers hooks that take dependency arrays). Most importantly I would say no to hooks that duplicate a library the organisation already uses, because two ways to fetch data is worse than one.

### Q18. A candidate's `useDebouncedCallback` recreates its debounced function whenever the user callback changes. Why is that a bug, and how do you fix it?

Callers almost always pass an inline arrow, so the callback is new on every render. If the debounced function depends on it, every keystroke renders, recreates the debounced function, and the new function has a fresh, empty timer, so the pending call from the previous instance either fires anyway (if not cancelled) or is lost (if cleanup cancels it). Either way the debounce stops debouncing. The fix is to separate identity from behaviour: create the debounced function once per delay, keep the timer in a ref or closure that survives renders, and read the latest callback from a ref updated in a layout effect. Then identity is stable and behaviour is current.

## Problem solving

The problems assume these imports unless a solution shows its own:

```tsx
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
```

### Problem 1: useDebouncedValue and useDebouncedCallback

"Write a hook that debounces a search query by 300 ms. Then write a version that debounces a function instead of a value, with `cancel` and `flush`."

**What the interviewer looks for:** the timer is cleared in cleanup; changing the delay restarts correctly; the callback version keeps a stable identity and reads the latest callback; pending calls are cancelled on unmount.

#### Solution

```tsx
// Debounce a value: returns `value` once it has stopped changing for delayMs.
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    // A new value (or delay) clears the previous timer before starting a new one.
    return () => clearTimeout(id);
  }, [value, delayMs]);

  return debounced;
}

type Debounced<A extends unknown[]> = ((...args: A) => void) & {
  cancel: () => void;
  flush: () => void;
};

// Debounce a function: stable identity per delay, always calls the latest fn.
export function useDebouncedCallback<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number,
): Debounced<A> {
  const fnRef = useRef(fn);
  useLayoutEffect(() => {
    fnRef.current = fn;
  });

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingArgs = useRef<A | null>(null);

  const debounced = useMemo(() => {
    const cancel = () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      pendingArgs.current = null;
    };
    const flush = () => {
      const args = pendingArgs.current;
      cancel();
      if (args !== null) fnRef.current(...args);
    };
    const call = (...args: A) => {
      pendingArgs.current = args;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(flush, delayMs);
    };
    return Object.assign(call, { cancel, flush });
  }, [delayMs]);

  // Cancel on unmount and when the delay changes (a new function replaces this one).
  useEffect(() => debounced.cancel, [debounced]);

  return debounced;
}
```

Test with fake timers:

```tsx
import { act, renderHook } from '@testing-library/react-native';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('only the last value within the window is emitted', async () => {
  const { result, rerender } = await renderHook(
    ({ q }: { q: string }) => useDebouncedValue(q, 300),
    { initialProps: { q: 'a' } },
  );
  await rerender({ q: 'ab' });
  await act(async () => {
    jest.advanceTimersByTime(299);
  });
  expect(result.current).toBe('a');
  await rerender({ q: 'abc' });
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
  expect(result.current).toBe('abc');
});

test('unmount cancels a pending call', async () => {
  const spy = jest.fn();
  const { result, unmount } = await renderHook(() => useDebouncedCallback(spy, 300));
  result.current('x');
  await unmount();
  jest.advanceTimersByTime(1000);
  expect(spy).not.toHaveBeenCalled();
});
```

> [!TRAP]
> `useMemo(() => debounce(fn, 300), [fn])` looks right and is wrong: with an inline `fn`, it builds a new debounced function every render and the debounce never takes effect. Identity must depend only on the delay.

### Problem 2: useThrottledCallback with leading and trailing calls

"Scroll events fire 60 times a second. Write a hook that calls a handler at most once every 200 ms, immediately on the first event, and once more with the last arguments at the end of the window."

**What the interviewer looks for:** a clear difference between debounce (wait for quiet) and throttle (limit rate); the trailing call uses the latest arguments; no trailing call if there was only one event; cleanup on unmount.

#### Solution

```tsx
export function useThrottledCallback<A extends unknown[]>(
  fn: (...args: A) => void,
  intervalMs: number,
) {
  const fnRef = useRef(fn);
  useLayoutEffect(() => {
    fnRef.current = fn;
  });

  const lastRunAt = useRef(0);
  const trailingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trailingArgs = useRef<A | null>(null);

  const throttled = useMemo(() => {
    const run = (args: A) => {
      lastRunAt.current = Date.now();
      trailingArgs.current = null;
      fnRef.current(...args);
    };
    const call = (...args: A) => {
      const sinceLast = Date.now() - lastRunAt.current;
      const elapsed = sinceLast < 0 ? intervalMs : sinceLast; // negative: the device clock moved back
      if (elapsed >= intervalMs && trailingTimer.current === null) {
        run(args); // leading edge
        return;
      }
      trailingArgs.current = args; // remember only the latest arguments
      if (trailingTimer.current === null) {
        trailingTimer.current = setTimeout(() => {
          trailingTimer.current = null;
          if (trailingArgs.current !== null) run(trailingArgs.current); // trailing edge
        }, Math.max(0, intervalMs - elapsed));
      }
    };
    const cancel = () => {
      if (trailingTimer.current !== null) clearTimeout(trailingTimer.current);
      trailingTimer.current = null;
      trailingArgs.current = null;
    };
    return Object.assign(call, { cancel });
  }, [intervalMs]);

  useEffect(() => throttled.cancel, [throttled]);
  return throttled;
}
```

> [!TIP]
> For scroll-driven work that only changes visuals (a header that shrinks), skip JS throttling entirely and use a Reanimated scroll handler on the UI thread, covered in the Reanimated and Worklets topic. Throttling on the JS thread is for side effects such as analytics or saving a scroll position.

### Problem 3: usePrevious

"Write `usePrevious(value)` that returns the value from the previous render. Then tell me what is wrong with the classic implementation and give an alternative."

**What the interviewer looks for:** knowledge of the classic ref version, why it reads a ref during render, and the difference between "previous render" and "previous different value".

#### Solution

```tsx
// Classic version: the value from the previous commit.
export function usePreviousRender<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value; // updated after commit, so during render it still holds the old one
  });
  return ref.current; // reading a ref during render: works, but React cannot track it
}

// Recommended version: the previous *different* value, held in state.
// Pass a primitive or a memoised value: an inline object differs on every render and loops.
export function usePreviousValue<T>(value: T): T | undefined {
  const [current, setCurrent] = useState(value);
  const [previous, setPrevious] = useState<T | undefined>(undefined);

  if (!Object.is(value, current)) {
    // Adjusting state during render is allowed for the component's own state:
    // React discards this render's output and re-renders immediately.
    setPrevious(current);
    setCurrent(value);
  }
  return previous;
}
```

Why the second is preferred: the classic version reads `ref.current` during render, which makes output depend on something React does not track. If the component re-renders for an unrelated reason (a parent update), the classic version returns the same value as the current one, so "previous" silently means "previous render", not "previous value". The React Compiler's lint rules flag reading refs during render. The state version is pure, works with concurrent rendering, and answers the question most callers actually mean: "what was it before it changed?"

> [!TRAP]
> If you choose the ref version, say its limitation out loud. Interviewers ask "what does it return after an unrelated re-render?" to see whether you know it returns the current value.

### Problem 4: useInterval that can pause and change speed

"Write `useInterval(callback, delayMs | null)`. Passing `null` pauses it. Changing the callback must not reset the timer; changing the delay must."

**What the interviewer looks for:** the callback is not a dependency; `null` pauses without breaking the rules of hooks; cleanup clears the interval.

#### Solution

```tsx
export function useInterval(callback: () => void, delayMs: number | null) {
  // Always calls the latest callback, never restarts the interval when it changes.
  const onTick = useEffectEvent(callback);

  useEffect(() => {
    if (delayMs === null) return; // paused: nothing to start, nothing to clean up
    const id = setInterval(() => onTick(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}

// Usage: a counter that can be paused. The functional updater avoids a stale count.
export function useTicker(running: boolean) {
  const [ticks, setTicks] = useState(0);
  useInterval(() => setTicks((t) => t + 1), running ? 1000 : null);
  return ticks;
}
```

On React 19.0 or 19.1, replace `useEffectEvent` with the `useLatest` ref from the code examples and call `latest.current()` inside the interval.

> [!WARNING]
> An interval is not a clock. JS timers are delayed when the JS thread is busy and are paused while the app is in the background on both platforms. For anything that shows elapsed or remaining time, compute it from `Date.now()` and a stored start or deadline on each tick, as the countdown exercise in the React Native Live Coding Exercises topic does.

### Problem 5: useFetch with cancellation and race safety

"Write `useFetch<T>(url)` that returns loading, data and error, cancels in-flight requests when the URL changes or the component unmounts, never shows stale data from an older URL, and has a `refetch`."

**What the interviewer looks for:** `AbortController` in cleanup; a guard before `setState`; `response.ok` checked; typed status; no synchronous loading flag that flickers; a validator for untrusted JSON.

#### Solution

```tsx
export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

type Outcome<T> = { ok: true; data: T } | { ok: false; error: Error };

export type FetchState<T> =
  | { status: 'idle' }
  | { status: 'loading'; previousData: T | undefined }
  | { status: 'success'; data: T }
  | { status: 'error'; error: Error; previousData: T | undefined };

const toError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

export function useFetch<T>(
  url: string | null,
  parse: (json: unknown) => T, // validate untrusted data, e.g. a zod schema's parse
  fetcher: typeof fetch = fetch,
): FetchState<T> & { refetch: () => void } {
  // The result remembers which request it belongs to.
  const [result, setResult] = useState<{ key: string; outcome: Outcome<T> } | null>(null);
  const [last, setLast] = useState<{ url: string; data: T } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const parseLatest = useEffectEvent(parse);

  const key = url === null ? null : `${attempt}:${url}`;

  useEffect(() => {
    if (url === null || key === null) return;
    const controller = new AbortController();

    (async () => {
      try {
        const response = await fetcher(url, { signal: controller.signal });
        if (!response.ok) throw new HttpError(response.status);
        const data = parseLatest(await response.json());
        if (controller.signal.aborted) return; // superseded while parsing
        setResult({ key, outcome: { ok: true, data } });
        setLast({ url, data });
      } catch (e) {
        if (controller.signal.aborted) return; // AbortError or late failure: ignore
        setResult({ key, outcome: { ok: false, error: toError(e) } });
      }
    })();

    return () => controller.abort();
  }, [url, key, fetcher]);

  const refetch = useCallback(() => setAttempt((a) => a + 1), []);

  // Derived, not stored: loading means "no result for the current request yet".
  let state: FetchState<T>;
  const previousData = last !== null && last.url === url ? last.data : undefined; // never another URL's data
  if (key === null) state = { status: 'idle' };
  else if (result === null || result.key !== key) state = { status: 'loading', previousData };
  else if (result.outcome.ok) state = { status: 'success', data: result.outcome.data };
  else state = { status: 'error', error: result.outcome.error, previousData };

  return { ...state, refetch };
}
```

A race test with a hand-controlled fetcher:

```tsx
import { act, renderHook } from '@testing-library/react-native';

function deferredFetch() {
  const pending = new Map<string, (body: unknown) => void>();
  // Ignores the abort signal on purpose: a response may already be on its way.
  const fetcher = ((url: string) =>
    new Promise<Response>((resolve) => {
      pending.set(url, (body) =>
        resolve({ ok: true, status: 200, json: async () => body } as Response),
      );
    })) as typeof fetch;
  return { fetcher, respond: (url: string, body: unknown) => pending.get(url)?.(body) };
}

test('a slow old response never replaces a newer one', async () => {
  const { fetcher, respond } = deferredFetch();
  const parse = (json: unknown) => json as { name: string };
  const { result, rerender } = await renderHook(
    ({ url }: { url: string }) => useFetch(url, parse, fetcher),
    { initialProps: { url: '/users/1' } },
  );
  await rerender({ url: '/users/2' });
  await act(async () => respond('/users/2', { name: 'Two' }));
  await act(async () => respond('/users/1', { name: 'One' })); // arrives late
  expect(result.current).toMatchObject({ status: 'success', data: { name: 'Two' } });
});
```

> [!SENIOR]
> Say what this hook does not do and why that matters: no cache shared between screens, no request deduplication, no refetch on app focus or reconnect, no retries with backoff. Those are exactly what TanStack Query provides, covered in the TanStack Query and Server State topic. Writing `useFetch` proves you understand the mechanics; recommending the library proves you understand the cost of owning them.

### Problem 6: useForm with validation, touched fields and async submit

"Build a small form hook for a sign-up screen: values, per-field errors shown after the field is touched or after a submit attempt, a submit that cannot run twice, and a submit error."

**What the interviewer looks for:** errors derived from values, not stored; strongly typed field names; double-submit guarded with a ref; inputs wired with `onChangeText` and `onBlur`.

#### Solution

```tsx
type Errors<V> = Partial<Record<keyof V, string>>;

interface UseFormOptions<V> {
  initialValues: V;
  validate: (values: V) => Errors<V>;
  onSubmit: (values: V) => Promise<void>;
}

export function useForm<V extends Record<string, string | boolean>>({
  initialValues,
  validate,
  onSubmit,
}: UseFormOptions<V>) {
  const [values, setValues] = useState(initialValues);
  const [touched, setTouched] = useState<Partial<Record<keyof V, boolean>>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inFlight = useRef(false);

  // Derived on every render: never out of sync with the values.
  const errors = useMemo(() => validate(values), [validate, values]);
  const isValid = Object.values(errors).every((message) => !message);

  const setField = useCallback(<K extends keyof V>(name: K, value: V[K]) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    setSubmitError(null);
  }, []);

  const errorFor = (name: keyof V) =>
    touched[name] || submitAttempted ? errors[name] : undefined;

  // Convenience for text fields: spread onto a TextInput.
  const textField = <K extends keyof V>(name: K) => ({
    value: String(values[name]),
    onChangeText: (text: string) => setField(name, text as V[K]),
    onBlur: () => setTouched((prev) => ({ ...prev, [name]: true })),
  });

  const handleSubmit = async () => {
    setSubmitAttempted(true);
    if (!isValid || inFlight.current) return; // a ref catches two taps in one frame
    inFlight.current = true;
    setIsSubmitting(true);
    setSubmitError(null); // a retry must not keep showing the old error
    try {
      await onSubmit(values);
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      inFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return { values, errors, errorFor, isValid, isSubmitting, submitError, setField, textField, handleSubmit };
}
```

Using it in a screen:

```tsx
import { Pressable, Text, TextInput, View } from 'react-native';

type SignUp = { email: string; password: string; acceptTerms: boolean };

const validateSignUp = (v: SignUp) => {
  const errors: Partial<Record<keyof SignUp, string>> = {};
  if (!/^\S+@\S+\.\S+$/.test(v.email.trim())) errors.email = 'Enter a valid email address';
  if (v.password.length < 8) errors.password = 'Use at least 8 characters';
  if (!v.acceptTerms) errors.acceptTerms = 'Please accept the terms';
  return errors;
};

export function SignUpForm({ register }: { register: (v: SignUp) => Promise<void> }) {
  const form = useForm<SignUp>({
    initialValues: { email: '', password: '', acceptTerms: false },
    validate: validateSignUp, // module-level, so the memo above is effective
    onSubmit: register,
  });

  return (
    <View>
      <TextInput {...form.textField('email')} inputMode="email" autoCapitalize="none" autoComplete="email" />
      {form.errorFor('email') ? <Text role="alert">{form.errorFor('email')}</Text> : null}
      <TextInput {...form.textField('password')} secureTextEntry autoComplete="new-password" />
      {form.errorFor('password') ? <Text role="alert">{form.errorFor('password')}</Text> : null}
      <Pressable
        role="checkbox"
        aria-checked={form.values.acceptTerms}
        onPress={() => form.setField('acceptTerms', !form.values.acceptTerms)}
      >
        <Text>I accept the terms</Text>
      </Pressable>
      <Pressable role="button" disabled={form.isSubmitting} onPress={form.handleSubmit}>
        <Text>{form.isSubmitting ? 'Creating account' : 'Create account'}</Text>
      </Pressable>
      {form.submitError ? <Text role="alert">{form.submitError}</Text> : null}
    </View>
  );
}
```

> [!TRAP]
> Guarding double submit with `if (isSubmitting) return` is not enough: two taps in the same frame both see `false` because state only changes on the next render. The ref is updated synchronously. Disabling the button helps the user; the ref protects the server.

### Problem 7: useUndoableReducer

"Wrap any reducer so it supports undo and redo, with a history limit. A drawing app will use it."

**What the interviewer looks for:** a higher-order reducer (pure function) rather than effects; history as past, present and future; redo cleared on a new action; no-op actions not recorded; meta actions that cannot collide with the app's own action types.

#### Solution

```tsx
type History<S> = { past: S[]; present: S; future: S[] };

const UNDO = '@@undoable/undo';
const REDO = '@@undoable/redo';
const CLEAR = '@@undoable/clear';
type MetaAction = { type: typeof UNDO } | { type: typeof REDO } | { type: typeof CLEAR };

function isMeta(action: { type: string }): action is MetaAction {
  return action.type === UNDO || action.type === REDO || action.type === CLEAR;
}

export function undoable<S, A extends { type: string }>(
  reducer: (state: S, action: A) => S,
  limit = 50,
) {
  return (history: History<S>, action: A | MetaAction): History<S> => {
    if (isMeta(action)) {
      switch (action.type) {
        case UNDO: {
          if (history.past.length === 0) return history;
          const previous = history.past[history.past.length - 1];
          return {
            past: history.past.slice(0, -1),
            present: previous,
            future: [history.present, ...history.future],
          };
        }
        case REDO: {
          if (history.future.length === 0) return history;
          const [next, ...rest] = history.future;
          return { past: [...history.past, history.present], present: next, future: rest };
        }
        case CLEAR:
          return { past: [], present: history.present, future: [] };
      }
    }
    const next = reducer(history.present, action);
    if (Object.is(next, history.present)) return history; // no-op: do not record it
    const past = [...history.past, history.present];
    return {
      past: past.slice(Math.max(0, past.length - limit)), // slice(-limit) would keep everything for limit 0
      present: next,
      future: [], // a new branch of history discards redo
    };
  };
}

export function useUndoableReducer<S, A extends { type: string }>(
  reducer: (state: S, action: A) => S,
  initialState: S,
  limit = 50,
) {
  const wrapped = useMemo(() => undoable(reducer, limit), [reducer, limit]);
  const [history, dispatch] = useReducer(wrapped, { past: [], present: initialState, future: [] });

  return {
    state: history.present,
    dispatch: dispatch as (action: A) => void,
    undo: useCallback(() => dispatch({ type: UNDO }), []),
    redo: useCallback(() => dispatch({ type: REDO }), []),
    clearHistory: useCallback(() => dispatch({ type: CLEAR }), []),
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}
```

A test of the pure reducer, which needs no rendering at all:

```typescript
type Counter = { value: number };
type CounterAction = { type: 'add'; by: number } | { type: 'noop' };
const counter = (s: Counter, a: CounterAction): Counter =>
  a.type === 'add' ? { value: s.value + a.by } : s;

test('undo, redo and redo cleared by a new action', () => {
  const r = undoable(counter, 2);
  let h = { past: [], present: { value: 0 }, future: [] } as History<Counter>;
  h = r(h, { type: 'add', by: 1 });
  h = r(h, { type: 'add', by: 1 });
  h = r(h, { type: 'add', by: 1 }); // limit 2: the oldest snapshot is dropped
  expect(h.past.map((s) => s.value)).toEqual([1, 2]);
  h = r(h, { type: UNDO });
  expect(h.present.value).toBe(2);
  h = r(h, { type: 'add', by: 10 });
  expect(h.future).toEqual([]);
  expect(r(h, { type: 'noop' })).toBe(h); // no-op not recorded
});
```

> [!SENIOR]
> Snapshots are cheap only because the reducer is immutable: unchanged branches are shared between history entries. For large documents, mention storing commands (patches with an inverse) instead of snapshots, and coalescing: merge consecutive "type character" actions within 500 ms into one history entry so undo removes a word, not a letter.

### Problem 8: useInfiniteList with cursor pagination

"Write a hook for a cursor-paginated list: first load, load more near the end, pull to refresh, errors with retry. Never load the same page twice, never show duplicates, and a refresh must win over a load-more that is still running."

**What the interviewer looks for:** a reducer with explicit statuses; an in-flight guard in a ref; a generation counter (or abort) so stale pages are dropped after refresh; de-duplication by id; abort on unmount.

#### Solution

```tsx
export type Page<T> = { items: T[]; nextCursor: string | null };
type Status = 'loadingFirst' | 'loadingMore' | 'refreshing' | 'idle' | 'error';

type ListState<T> = {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  status: Status;
  error: Error | null;
};

type ListAction<T> =
  | { type: 'start'; status: 'loadingFirst' | 'loadingMore' | 'refreshing' }
  | { type: 'page'; page: Page<T>; replace: boolean; getId: (item: T) => string }
  | { type: 'fail'; error: Error };

function listReducer<T>(state: ListState<T>, action: ListAction<T>): ListState<T> {
  switch (action.type) {
    case 'start':
      return state.status === action.status ? state : { ...state, status: action.status, error: null };
    case 'page': {
      const base = action.replace ? [] : state.items;
      const seen = new Set(base.map(action.getId));
      const fresh = action.page.items.filter((item) => !seen.has(action.getId(item)));
      return {
        items: [...base, ...fresh],
        nextCursor: action.page.nextCursor,
        hasMore: action.page.nextCursor !== null,
        status: 'idle',
        error: null,
      };
    }
    case 'fail':
      return { ...state, status: 'error', error: action.error };
  }
}

export function useInfiniteList<T>(
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<Page<T>>,
  getId: (item: T) => string,
) {
  const [state, dispatch] = useReducer(listReducer<T>, {
    items: [],
    nextCursor: null,
    hasMore: true,
    status: 'loadingFirst',
    error: null,
  });

  const generation = useRef(0); // bumps on refresh; older responses are ignored
  const controller = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const cursorRef = useRef<string | null>(null);
  const hasMoreRef = useRef(true);
  const lastKind = useRef<'loadingFirst' | 'loadingMore' | 'refreshing'>('loadingFirst'); // what retry repeats
  const fetchLatest = useRef(fetchPage);
  useLayoutEffect(() => {
    fetchLatest.current = fetchPage;
  });

  const run = useCallback(
    async (kind: 'loadingFirst' | 'loadingMore' | 'refreshing') => {
      const replace = kind !== 'loadingMore';
      if (replace) {
        controller.current?.abort(); // a refresh wins over anything running
        generation.current += 1;
      } else if (inFlight.current || !hasMoreRef.current) {
        return; // never two load-mores at once, never past the end
      }
      const myGeneration = generation.current;
      const myController = new AbortController();
      controller.current = myController;
      inFlight.current = true;
      lastKind.current = kind;
      dispatch({ type: 'start', status: kind });
      try {
        const page = await fetchLatest.current(replace ? null : cursorRef.current, myController.signal);
        if (myGeneration !== generation.current || myController.signal.aborted) return;
        cursorRef.current = page.nextCursor; // set now, not after the render: loadMore may be called before it
        hasMoreRef.current = page.nextCursor !== null;
        dispatch({ type: 'page', page, replace, getId });
      } catch (e) {
        if (myGeneration !== generation.current || myController.signal.aborted) return;
        dispatch({ type: 'fail', error: e instanceof Error ? e : new Error(String(e)) });
      } finally {
        if (myGeneration === generation.current) inFlight.current = false;
      }
    },
    [getId],
  );

  useEffect(() => {
    void run('loadingFirst');
    return () => controller.current?.abort(); // unmount: stop the network work
  }, [run]);

  return {
    ...state,
    loadMore: useCallback(() => void run('loadingMore'), [run]),
    refresh: useCallback(() => void run('refreshing'), [run]),
    retry: useCallback(() => void run(lastKind.current), [run]), // a failed refresh is refreshed again
  };
}
```

How a screen uses it with `FlatList`:

```tsx
const list = useInfiniteList(api.fetchPosts, postId); // postId defined at module level
return (
  <FlatList
    data={list.items}
    keyExtractor={postId}
    renderItem={renderPost}
    onEndReached={() => {
      // The error footer changes the content height, which fires this again: leave retrying to the button.
      if (list.status !== 'error') list.loadMore();
    }}
    onEndReachedThreshold={0.5}
    refreshing={list.status === 'refreshing'}
    onRefresh={list.refresh}
    ListFooterComponent={list.status === 'error' ? <RetryRow onPress={list.retry} /> : undefined}
  />
);
```

> [!TRAP]
> `onEndReached` fires again whenever the content height changes near the end (a new page, even a footer spinner) and when the user scrolls away and back. Guarding with `status === 'loadingMore'` from state is not enough because two calls can happen before the re-render. The `inFlight` ref is the real guard.

> [!NOTE]
> `getId` must be stable (defined at module level or memoised) because `run` depends on it. If it changed every render, the mount effect would re-run and restart the first load each time.

### Problem 9: usePersistentState backed by async storage

"Write `usePersistentState(key, initialValue)` like `useState`, but persisted to AsyncStorage. The screen must know when the stored value has been loaded, and a change the user makes before loading finishes must not be overwritten."

**What the interviewer looks for:** a hydration flag; no write of the initial value before hydration (which would erase the stored one); a user change during hydration wins; writes serialised; a version for migrations; storage injected for tests.

#### Solution

```tsx
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type SetStateAction } from 'react';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

type Envelope<T> = { v: number; data: T };

export function usePersistentState<T>(
  key: string,
  initialValue: T,
  options: { version?: number; store?: KeyValueStore; onError?: (e: unknown) => void } = {},
) {
  const { version = 1, store = AsyncStorage, onError } = options;
  const [state, setState] = useState({ key, value: initialValue, hydrated: false });
  // A new key starts again from its own initial value, never from the old key's value.
  if (state.key !== key) setState({ key, value: initialValue, hydrated: false });
  const dirty = useRef(false); // true once the user has changed the value
  const writeChain = useRef<Promise<void>>(Promise.resolve());
  // An inline onError must not re-run hydration, so read it as an Effect Event.
  const reportError = useEffectEvent((e: unknown) => onError?.(e));

  // Hydrate once per key.
  useEffect(() => {
    let cancelled = false;
    dirty.current = false; // changes made under a previous key do not count
    store
      .getItem(key)
      .then((raw) => {
        if (cancelled) return;
        if (dirty.current || raw === null) {
          setState((prev) => ({ ...prev, hydrated: true })); // the user's change wins
          return;
        }
        const envelope = JSON.parse(raw) as Envelope<T>;
        // A different version means the shape changed: fall back to the initial value.
        setState((prev) => ({
          ...prev,
          value: envelope.v === version ? envelope.data : prev.value,
          hydrated: true,
        }));
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        reportError(e);
        setState((prev) => ({ ...prev, hydrated: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [key, store, version]);

  // Persist user changes only, in order.
  useEffect(() => {
    if (!dirty.current) return;
    const payload = JSON.stringify({ v: version, data: state.value } satisfies Envelope<T>);
    writeChain.current = writeChain.current
      .then(() => store.setItem(key, payload))
      .catch((e: unknown) => reportError(e));
  }, [state, key, store, version]);

  const setValue = useCallback((action: SetStateAction<T>) => {
    dirty.current = true;
    setState((prev) => ({
      ...prev,
      value: action instanceof Function ? action(prev.value) : action,
    }));
  }, []);

  return [state.value, setValue, state.hydrated] as const;
}
```

> [!TRAP]
> The classic bug is a write effect that runs on mount: it saves `initialValue` before `getItem` resolves, and the user's saved settings are gone. The `dirty` flag prevents it: only values the user changed are ever written.

> [!TIP]
> If the value is read on startup and must be synchronous (theme, feature flags), use MMKV instead, whose reads are synchronous through JSI, and initialise state directly from it with no hydration flag. Storage choices are covered in the Storage, AsyncStorage, MMKV and Secure Storage topic.

### Problem 10: A tiny store with selectors on useSyncExternalStore

"Without a library, build a global store with `getState`, `setState` and `subscribe`, and a `useStore(store, selector)` hook that only re-renders a component when its selected slice changes."

**What the interviewer looks for:** `useSyncExternalStore` instead of `useEffect` subscriptions; a memoised snapshot so `getSnapshot` is stable; an equality function for derived objects; a stable `subscribe`.

#### Solution

```tsx
import { useMemo, useSyncExternalStore } from 'react';

export function createStore<S>(initialState: S) {
  let state = initialState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    setState(update: S | ((prev: S) => S)) {
      const next = update instanceof Function ? update(state) : update;
      if (Object.is(next, state)) return;
      state = next;
      listeners.forEach((listener) => listener());
    },
    // Defined once per store, so its identity is stable for useSyncExternalStore.
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
type Store<S> = ReturnType<typeof createStore<S>>;

// For plain objects and arrays; a Map or a Set has no keys to compare here.
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const keysA = Object.keys(a) as (keyof T)[];
  return keysA.length === Object.keys(b).length && keysA.every((k) => k in b && Object.is(a[k], b[k]));
}

export function useStore<S, R>(
  store: Store<S>,
  selector: (state: S) => R,
  isEqual: (a: R, b: R) => boolean = Object.is,
): R {
  // Memoise the selection so getSnapshot returns the same value when nothing relevant changed.
  const getSelection = useMemo(() => {
    let memo: { state: S; selection: R } | null = null;
    return () => {
      const state = store.getState();
      if (memo !== null && Object.is(memo.state, state)) return memo.selection;
      const selection = selector(state);
      if (memo !== null && isEqual(memo.selection, selection)) {
        memo = { state, selection: memo.selection }; // keep the old reference
        return memo.selection;
      }
      memo = { state, selection };
      return selection;
    };
  }, [store, selector, isEqual]);

  return useSyncExternalStore(store.subscribe, getSelection, getSelection);
}
```

Usage:

```tsx
import { Text } from 'react-native';

type CartState = { items: { id: string; qty: number }[]; currency: string };
export const cartStore = createStore<CartState>({ items: [], currency: 'GBP' });

const selectCount = (s: CartState) => s.items.reduce((n, i) => n + i.qty, 0);

export function CartBadge() {
  const count = useStore(cartStore, selectCount); // re-renders only when the count changes
  return <Text>{count}</Text>;
}
```

> [!TRAP]
> A selector that builds a new object, such as `s => ({ count: s.items.length, currency: s.currency })`, returns a new reference every time. In a naive hook whose `getSnapshot` is just `() => selector(store.getState())`, the snapshot never matches: React warns "The result of getSnapshot should be cached" and re-renders until it throws. The memo above stops that loop, but the component still re-renders on every store change. Pass `shallowEqual` to avoid it, which is what Zustand's `useShallow` does for you.

### Problem 11: A like button with useOptimistic

"Build a like button. Tapping it should update instantly, call the API, and roll back if the API fails. Rapid taps must not leave the count wrong."

**What the interviewer looks for:** React 19's `useOptimistic` inside a transition; the confirmed state owned by the parent or a server cache; automatic rollback; an error message; rapid taps handled.

#### Solution

```tsx
import { useOptimistic, useRef, useState, useTransition } from 'react';
import { Pressable, Text } from 'react-native';

type LikeState = { liked: boolean; count: number };

export function LikeButton({
  initial,
  setLiked, // API call: resolves with the server's confirmed state
}: {
  initial: LikeState;
  setLiked: (liked: boolean) => Promise<LikeState>;
}) {
  const [confirmed, setConfirmed] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const lastTap = useRef(0);
  const lastApplied = useRef(0); // the newest tap whose response is in `confirmed`

  // While a transition is pending, show the optimistic value; afterwards, React
  // drops it and shows `confirmed` again, which is the rollback on failure.
  const [shown, applyOptimistic] = useOptimistic(confirmed, (current: LikeState, liked: boolean) => ({
    liked,
    count: current.count + (liked === current.liked ? 0 : liked ? 1 : -1),
  }));

  const onPress = () => {
    const next = !shown.liked; // base the intent on what the user sees
    const tap = ++lastTap.current;
    setError(null);
    startTransition(async () => {
      applyOptimistic(next);
      try {
        const server = await setLiked(next);
        if (tap < lastApplied.current) return; // a late answer to an older tap
        lastApplied.current = tap;
        startTransition(() => setConfirmed(server)); // updates after an await need a transition
      } catch {
        setError('Could not update. Try again.');
      }
    });
  };

  return (
    <Pressable role="button" aria-selected={shown.liked} aria-busy={isPending} onPress={onPress}>
      <Text>
        {shown.liked ? 'Liked' : 'Like'} {shown.count}
      </Text>
      {error ? <Text role="alert">{error}</Text> : null}
    </Pressable>
  );
}
```

How rapid taps behave: each tap starts a transition and applies its optimistic update on top of the current optimistic value, so the number the user sees follows every tap. Server responses update `confirmed`. When all pending transitions finish, React shows `confirmed`, which reflects the answer to the newest tap that succeeded, because late answers to older taps are ignored. The requests can still reach the server out of order. If the last tap must win there too, send one at a time and only the latest intended state, as Problem 13 shows. A timeout is not a clear failure: the like may have been saved, so refetch before telling the user it failed.

> [!NOTE]
> **Coming from Flutter or iOS:** this replaces the hand-written "save previous value, update, call API, restore on catch" pattern you would write in a Bloc or a SwiftUI view model. The difference is that React owns the temporary value, so there is no restore code to forget.

### Problem 12: A compound Accordion with controlled and uncontrolled modes

"Build an `Accordion` with `Accordion.Item`, `Accordion.Header` and `Accordion.Panel`. It should work uncontrolled (it manages which item is open) or controlled (the parent passes `openId` and `onChange`)."

**What the interviewer looks for:** context to share state between parts; a `useControllableState` hook; errors when parts are used outside their parent; accessibility state; React 19's `<Context>` provider syntax.

#### Solution

```tsx
import { createContext, use, useCallback, useState, type Context, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

// Controlled if `value` is defined, uncontrolled otherwise. The mode must not switch.
export function useControllableState<T>(opts: {
  value?: T;
  defaultValue: T;
  onChange?: (next: T) => void;
}) {
  const [internal, setInternal] = useState(opts.defaultValue);
  const isControlled = opts.value !== undefined;
  const value = isControlled ? (opts.value as T) : internal;
  const { onChange } = opts;
  const setValue = useCallback(
    (next: T) => {
      if (!isControlled) setInternal(next);
      onChange?.(next);
    },
    [isControlled, onChange],
  );
  return [value, setValue] as const;
}

type AccordionCtx = { openId: string | null; toggle: (id: string) => void };
const AccordionContext = createContext<AccordionCtx | null>(null);
const ItemContext = createContext<string | null>(null);

function useRequired<T>(ctx: Context<T | null>, name: string): T {
  const value = use(ctx); // React 19: `use` reads context, even conditionally
  if (value === null) throw new Error(`${name} must be used inside its Accordion parent`);
  return value;
}

function AccordionRoot(props: {
  children: ReactNode;
  openId?: string | null;
  defaultOpenId?: string | null;
  onChange?: (id: string | null) => void;
}) {
  const [openId, setOpenId] = useControllableState<string | null>({
    value: props.openId,
    defaultValue: props.defaultOpenId ?? null,
    onChange: props.onChange,
  });
  const toggle = (id: string) => setOpenId(openId === id ? null : id);
  // React 19: the context object itself is the provider.
  return <AccordionContext value={{ openId, toggle }}>{props.children}</AccordionContext>;
}

function Item({ id, children }: { id: string; children: ReactNode }) {
  return <ItemContext value={id}>{children}</ItemContext>;
}

function Header({ children }: { children: ReactNode }) {
  const { openId, toggle } = useRequired(AccordionContext, 'Accordion.Header');
  const id = useRequired(ItemContext, 'Accordion.Header');
  return (
    <Pressable role="button" aria-expanded={openId === id} onPress={() => toggle(id)}>
      <Text>{children}</Text>
    </Pressable>
  );
}

function Panel({ children }: { children: ReactNode }) {
  const { openId } = useRequired(AccordionContext, 'Accordion.Panel');
  const id = useRequired(ItemContext, 'Accordion.Panel');
  return openId === id ? <View>{children}</View> : null;
}

export const Accordion = Object.assign(AccordionRoot, { Item, Header, Panel });
```

> [!TRAP]
> In the controlled case, `openId` can legitimately be `null` (all closed), so "controlled" must be detected with `!== undefined`, not truthiness. A parent that passes `undefined` on one render and a string on the next switches modes and loses state; libraries warn about it in development, and you should mention it.

> [!SENIOR]
> The context value `{ openId, toggle }` is a new object every render, so every consumer re-renders when the root renders. For an accordion that is fine. For a large compound component, memoise the value (or let the React Compiler do it) and split rarely-changing parts into a separate context, as discussed in the Context topic.

### Problem 13: Autosave with coalescing (a serial queue hook)

"A notes screen saves the text as the user types. At most one save may be in flight. If the user types during a save, only the latest text should be saved next. Show 'Saving', 'Saved' or 'Failed'."

**What the interviewer looks for:** a single-flight loop, latest-wins coalescing, no lost final edit, status for the UI, a flush on leaving the screen.

#### Solution

```tsx
type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed';

export function useCoalescingSaver<T>(save: (value: T) => Promise<void>) {
  const [status, setStatus] = useState<SaveStatus>('idle');
  const saveRef = useRef(save);
  useLayoutEffect(() => {
    saveRef.current = save;
  });
  const pending = useRef<{ value: T } | null>(null); // the newest unsaved value
  const running = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const drain = useCallback(async () => {
    await null; // let enqueue store this run's promise first
    while (pending.current !== null) {
      const { value } = pending.current;
      pending.current = null; // later edits refill this slot while we await
      if (mounted.current) setStatus('saving');
      try {
        await saveRef.current(value);
        if (mounted.current && pending.current === null) setStatus('saved');
      } catch {
        if (pending.current === null) pending.current = { value }; // keep it for a retry
        if (mounted.current) setStatus('failed');
        break;
      }
    }
    // Same tick as the last check of `pending`, so an edit cannot slip in between and get stuck.
    running.current = null;
  }, []);

  // Enqueue: replace whatever is waiting; start the loop if it is not running.
  const enqueue = useCallback(
    (value: T) => {
      pending.current = { value };
      running.current ??= drain();
      return running.current;
    },
    [drain],
  );

  // Resolves when everything enqueued so far is saved, or when a save fails.
  const flush = useCallback(() => running.current ?? Promise.resolve(), []);
  const retry = useCallback(() => {
    if (pending.current !== null) void enqueue(pending.current.value);
  }, [enqueue]);

  return { status, enqueue, flush, retry };
}
```

Wire it to typing with the debounced callback from Problem 1 (`useDebouncedCallback(enqueue, 800)`), and call `flush()` on the debounced callback when the screen blurs or the app goes to the background, so the final edit is not lost.

> [!TRAP]
> A loop that saves "the value at the time the save started" and then sets "Saved" can report success while a newer edit is unsaved. The `pending.current === null` check before setting `saved` keeps the status honest.

### Problem 14: Refetch when the app returns to the foreground

"Write `useOnForeground(callback)` that runs when the app comes back to the foreground, and use it to refresh a balance screen. Do not run it on first mount."

**What the interviewer looks for:** `AppState` subscription with cleanup; only a real return from `background`, not a short `inactive` such as Control Centre; the latest callback without re-subscribing.

#### Solution

```tsx
import { AppState } from 'react-native';

export function useOnForeground(callback: () => void) {
  const onForeground = useEffectEvent(callback);

  useEffect(() => {
    let wasInBackground = AppState.currentState === 'background';
    const subscription = AppState.addEventListener('change', (next) => {
      // iOS passes through 'inactive' on the way, so remember that 'background' was seen.
      if (next === 'background') wasInBackground = true;
      if (next === 'active' && wasInBackground) {
        wasInBackground = false;
        onForeground();
      }
    });
    return () => subscription.remove();
  }, []);
}

// Usage
export function useBalance(fetchBalance: () => Promise<number>) {
  const [balance, setBalance] = useState<number | null>(null);
  const started = useRef(0);
  const shown = useRef(0);
  const load = useCallback(() => {
    const request = ++started.current;
    fetchBalance().then(
      (value) => {
        if (request < shown.current) return; // a slow older response must not replace a newer one
        shown.current = request;
        setBalance(value);
      },
      () => {
        /* keep the old balance and show a banner in real code */
      },
    );
  }, [fetchBalance]);
  useEffect(load, [load]); // first load
  useOnForeground(load); // later refreshes
  return balance;
}
```

React Native 0.89 adds a `useAppState()` hook that returns the current state and re-renders on change. It is convenient for rendering ("blur sensitive content when inactive"), but for a one-shot action on a transition, an event subscription like this avoids extra renders and makes the "from background" condition explicit.

> [!TIP]
> If you use TanStack Query, wire `focusManager.setFocused` to `AppState` once at the root and every stale query on screen refetches on focus, so screens do not each need this hook.

### Problem 15: Fix the hooks (code review)

"Each snippet has one bug. Name the symptom and fix it."

```tsx
// A: a seconds counter
function useSeconds() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setS(s + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return s;
}

// B: keyboard visibility
function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    Keyboard.addListener('keyboardDidHide', () => setVisible(false));
  }, []);
  return visible;
}

// C: a filtered list
function useFiltered(items: Item[], query: string) {
  const [filtered, setFiltered] = useState(items);
  useEffect(() => {
    setFiltered(items.filter((i) => i.name.includes(query)));
  }, [items, query]);
  return filtered;
}

// D: conditional subscription
function usePosition(enabled: boolean) {
  if (!enabled) return null;
  const [pos, setPos] = useState<Position | null>(null);
  useEffect(() => watchPosition(setPos), []);
  return pos;
}
```

#### Solution

**A. Stale closure.** The interval captured `s` from the first render, so it sets 1 every second and the counter sticks at 1. Use the functional updater `setS((v) => v + 1)`. Better still for a clock, compute seconds from a start time so it does not drift.

**B. Missing cleanup.** The listeners are never removed. In Strict Mode there are two of each from the start, and after the screen is left, `setVisible` runs on an unmounted component and the listeners leak. Keep the subscriptions and remove them:

```tsx
useEffect(() => {
  const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
  const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
  return () => {
    show.remove();
    hide.remove();
  };
}, []);
```

**C. Derived state in an effect.** Each change renders once with the old filtered list, then again with the new one, and the first render is inconsistent with the query. Compute during render: `return useMemo(() => items.filter((i) => i.name.includes(query)), [items, query]);`

**D. Conditional hook.** When `enabled` changes, the number of hooks changes. In a component with other hooks, React throws "Rendered more hooks than during the previous render" when it turns on and "Rendered fewer hooks than expected" when it turns off. Call hooks unconditionally and move the condition into the effect:

```tsx
function usePosition(enabled: boolean) {
  const [pos, setPos] = useState<Position | null>(null);
  useEffect(() => {
    if (!enabled) return;
    return watchPosition(setPos); // assumes watchPosition returns an unsubscribe function
  }, [enabled]);
  return enabled ? pos : null;
}
```

### Problem 16: Stop a list row from re-rendering

"This list re-renders every row when one row's favourite toggles. Fix it, and tell me what the React Compiler would change."

```tsx
function ProductList({ products }: { products: Product[] }) {
  const [favourites, setFavourites] = useState<Set<string>>(new Set());
  return (
    <FlatList
      data={products}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => (
        <ProductRow
          product={item}
          isFavourite={favourites.has(item.id)}
          onToggle={() =>
            setFavourites((prev) => {
              const next = new Set(prev);
              if (next.has(item.id)) next.delete(item.id);
              else next.add(item.id);
              return next;
            })
          }
        />
      )}
    />
  );
}
```

**What the interviewer looks for:** `memo` on the row; a stable callback that takes the id; primitive props; `extraData` for FlatList; an honest view of the compiler.

#### Solution

```tsx
import { memo, useCallback, useState } from 'react';
import { FlatList, Pressable, Text, type ListRenderItem } from 'react-native';

type Product = { id: string; name: string };

const ProductRow = memo(function ProductRow({
  product,
  isFavourite,
  onToggle,
}: {
  product: Product;
  isFavourite: boolean;
  onToggle: (id: string) => void; // takes the id, so one function serves every row
}) {
  return (
    <Pressable role="button" aria-selected={isFavourite} onPress={() => onToggle(product.id)}>
      <Text>
        {product.name} {isFavourite ? '(favourite)' : ''}
      </Text>
    </Pressable>
  );
});

const keyExtractor = (p: Product) => p.id;

export function ProductList({ products }: { products: Product[] }) {
  const [favourites, setFavourites] = useState<ReadonlySet<string>>(new Set());

  const toggle = useCallback((id: string) => {
    setFavourites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []); // stable for the lifetime of the list

  const renderItem = useCallback<ListRenderItem<Product>>(
    ({ item }) => (
      <ProductRow product={item} isFavourite={favourites.has(item.id)} onToggle={toggle} />
    ),
    [favourites, toggle],
  );

  return (
    <FlatList
      data={products}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      extraData={favourites} // tells FlatList that rows depend on more than `data`
    />
  );
}
```

Now when one favourite toggles, `renderItem` is recreated, FlatList re-runs it for the mounted rows, and `memo` skips every row whose `product`, `isFavourite` and `onToggle` are unchanged: only the toggled row re-renders.

With the React Compiler enabled, the inline `renderItem` in the original would be memoised automatically, but `onToggle={() => ...item.id...}` still captures `item`, so it would be a different function per row and per `favourites` change; the compiler cannot turn a per-row closure into a shared one. The change that matters, passing the id instead of closing over it, is a design decision the compiler does not make for you.

### Problem 17: useLayout for measuring a view

"Write a hook that gives me a view's width and height so I can size a chart to its container."

**What the interviewer looks for:** `onLayout` instead of `Dimensions`; avoiding a render loop when the size does not change; awareness of synchronous layout reads in the New Architecture.

#### Solution

```tsx
import { View, type LayoutChangeEvent } from 'react-native';

export function useLayout() {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    // Bail out when nothing changed, so a re-render cannot trigger another layout event loop.
    setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
  }, []);
  return { size, onLayout };
}

// Usage: render nothing size-dependent until the first layout arrives.
// LineChart stands for any chart component that takes explicit dimensions.
export function ChartCard({ points }: { points: number[] }) {
  const { size, onLayout } = useLayout();
  return (
    <View style={{ flex: 1 }} onLayout={onLayout}>
      {size ? <LineChart width={size.width} height={size.height} points={points} /> : null}
    </View>
  );
}
```

`onLayout` fires after layout and costs one extra render. When the measurement must be available before the first paint, for example to position a tooltip, read it in `useLayoutEffect` from a ref: in the New Architecture layout is computed synchronously in C++, so `ref.current.measure(...)` or, since React Native 0.82, `ref.current.getBoundingClientRect()` returns the value before the frame is shown, with no flicker. Native refs are covered in the Refs and Imperative APIs topic.

## Recap

- State the hook's API with types first, then decide what is state (rendered) and what is a ref (timers, flags, latest callbacks, controllers).
- Write each effect together with its cleanup, and check three events: inputs change, unmount mid-operation, Strict Mode double mount.
- Keep callbacks out of dependency arrays with `useEffectEvent` (React 19.2+) or a latest ref; give returned functions identity that depends only on what changes their behaviour.
- Derive values during render (errors, loading by request key, filtered lists) instead of syncing them with effects.
- For async hooks: abort in cleanup, check `signal.aborted` or a generation before every `setState`, and guard in-flight work with a ref, not state.
- Use `useSyncExternalStore` for external stores, with a memoised `getSnapshot` and an equality function for derived selections.
- React 19 helps: `useOptimistic` for instant UI with automatic rollback, `useActionState` for simple submits, `<Context>` as a provider and `use` for reading context.
- Test hooks with `renderHook` and fake timers; in React Native Testing Library 14, `renderHook`, `rerender`, `unmount`, `fireEvent` and `act` are async.
- In production, prefer TanStack Query, `react-hook-form` and a store library over home-grown equivalents, and say so in the interview.
