---
title: useEffect & the Component Lifecycle
summary: What effects are for, exactly when setup and cleanup run relative to render, commit and the native mount, how dependencies are compared, effect ordering puzzles, Strict Mode double effects, useLayoutEffect, races in data fetching, and when you do not need an effect at all.
level: core
tags: [react, react-native, useeffect, uselayouteffect, lifecycle, cleanup, strict-mode, useeffectevent]
checked: 2026-12-23
---

## Overview

In development the log of a chat app said `join 12` two times, so a pull request adds a ref to stop the double join. Now the line appears once, and the change is approved.

```tsx
const joined = useRef(false);

useEffect(() => {
  if (joined.current) return;
  joined.current = true;
  chat.join(roomId);
}, [roomId]);
```

In production, a "Next unread" button changes `roomId` from 12 to 19 on the same screen. The effect runs again, meets the guard and returns. The title says room 19, and the messages still come from room 12. The double join was React asking a question: how do you leave a room? The code had no answer, and the guard only hid that.

Rendering must be pure, so side effects such as subscriptions, sockets and timers go into **effects**. `useEffect(setup, dependencies)` tells React: "after you commit this render, run `setup`; before you run it again, or when the component unmounts, run the cleanup it returned".

The official mental model is **synchronisation**: which external thing must match which values, and how do I start and stop that? Interviewers still phrase questions as lifecycle, and check that you can:

- Predict the order of renders, layout effects, effects and cleanups for parents and children.
- Explain how dependencies are compared, and why objects and functions in them cause loops.
- Write correct cleanups, and explain why Strict Mode runs effects twice in development.
- Fix data-fetching races and stale closures, and know when `useEffectEvent` (React 19.2) helps.
- Recognise when an effect is the wrong tool, and when `useLayoutEffect` is the right one.

> [!NOTE]
> **Coming from Flutter or iOS:** an effect with empty dependencies behaves like `initState` plus `dispose`, or `onAppear` plus `onDisappear`. With dependencies it is closer to SwiftUI's `.task(id:)`, which cancels and restarts when the id changes. Mounted does not mean visible: in React Navigation, a screen with another one pushed over it stays mounted.

## How it works under the hood

### Where effects live

Each `useEffect` call creates a hook record on the fiber with the setup function, the dependency array, and the cleanup returned last time. During render React only **records** the effect and compares its dependencies with the previous ones. If they changed (or there is no array), it marks the effect with a "needs to run" flag. Nothing runs during render. All the work happens after the commit.

### Dependencies

| Form | Setup runs | Cleanup runs |
| --- | --- | --- |
| `useEffect(fn)` | After every commit of this component | Before every re-run, and on unmount |
| `useEffect(fn, [])` | After the first commit only | On unmount |
| `useEffect(fn, [a, b])` | After the first commit, and after any commit where `a` or `b` changed | Before each re-run, and on unmount |

Dependencies are compared one by one with `Object.is`. Primitives compare by value; objects, arrays and functions compare by reference. An object literal or an inline function created during render is a new reference every render, so an effect that depends on it runs after every commit.

Every reactive value read inside the effect, meaning props, state, and anything computed from them in the component body, must be in the array. The `react-hooks/exhaustive-deps` lint rule enforces this. The array is not a list of "when to run" triggers you choose; it is a declaration of what the effect reads. If you want it to run less often, change the code so it reads less, not the array.

### When effects run

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant F as Fabric
  participant UI as UI thread
  JS->>JS: render, call components
  JS->>F: commit, new shadow tree
  JS->>JS: layout effect cleanups then setups, synchronous
  F->>UI: mount native changes
  UI->>UI: user sees the update
  JS->>JS: passive effect cleanups then setups, useEffect
```

1. **Render**: components run, effects are recorded.
2. **Commit, mutation**: host changes are applied (in React Native, a new shadow tree goes to Fabric), layout effect cleanups for changed effects run, refs are detached.
3. **Commit, layout**: refs are attached, `useLayoutEffect` setups run **synchronously**. If one schedules a state update, React renders and commits again synchronously before the frame is shown.
4. **Native mount**: Fabric applies the changes to native views on the UI thread.
5. **Passive effects**: `useEffect` cleanups and setups run later, so they do not delay the frame.

Two details matter:

- **Passive effects usually run after the UI updates**, in a separate task scheduled by React. But since React 18, if the update came from a **discrete input** such as a press, React flushes the passive effects synchronously at the end of the commit, so their results are consistent with the event. Do not write code that depends on either timing.
- **Before starting any new render, React flushes pending passive effects** from the previous commit, so effects never run "out of order" relative to later renders.

### Order across components

Rules you can rely on:

1. **Render goes top-down**: parent first, then children.
2. **Effects go bottom-up**: a child's effects run before its parent's, because the child's subtree is complete first. Siblings run in order.
3. **All layout effects before any passive effects** in a commit.
4. **Within a phase, all cleanups run before any setups**: for an update, every changed effect's cleanup runs (children first) and only then the new setups (children first).
5. **Within one component, effects run in declaration order.**
6. Cleanups always see the **values from the render that created them**, because the cleanup is a closure from that render.

For unmounting a whole subtree, React runs every cleanup in it, but the order between parent and child cleanups is not part of React's documented contract. Do not write a child cleanup that depends on the parent's cleanup having run, or the reverse.

### Strict Mode runs effects twice

With `<StrictMode>` in development, React mounts each component, then immediately simulates an unmount and a remount: it runs every effect's setup, then its cleanup, then its setup again. (Layout effects first, then passive effects, as in a normal commit.) In React 19 it also calls ref callbacks twice on mount. In React Native this repeat skips the components of the app's very first render, because React Native puts its own wrapper above your `<StrictMode>`; everything that mounts later gets it.

This is a test of your cleanup. If setup followed by cleanup followed by setup leaves the system in the same state as one setup, the effect is correct. Typical failures it reveals: a subscription without unsubscribe (two listeners, double events), a connection opened twice, analytics logged twice, a native module initialised twice. The right fix is a correct cleanup, not a ref guard that skips the second run. The production reason for this check is real: features such as `<Activity mode="hidden">`, fast refresh, and future React features unmount and remount effects while keeping state.

Some effects are legitimately "once per app", for example initialising an SDK. Those belong at module level or in app start-up code outside components, not in an effect.

### useLayoutEffect

`useLayoutEffect` has the same signature as `useEffect` but runs synchronously in the commit, before the native mount is shown. Use it when you must **measure layout and update before the user sees the frame**: positioning a tooltip next to an anchor, sizing a popover, scrolling a list to an item before first paint.

In React Native's New Architecture this works properly for the first time: layout is computed synchronously by Fabric in C++, so reading it in a layout effect (with `measure`, `measureInWindow` or the DOM-like `getBoundingClientRect` available on native refs since 0.82) returns the current values, and a state update scheduled in the layout effect is rendered and committed synchronously, so the intermediate state is never shown. In the legacy architecture layout was asynchronous and tooltips flickered.

The cost: layout effects block the frame. Heavy work in them causes dropped frames. Default to `useEffect`; reach for `useLayoutEffect` only when you see a visual flicker that layout timing explains. Measuring and refs are covered in the refs and imperative APIs topic.

### useInsertionEffect

`useInsertionEffect` runs before layout effects, during the mutation phase, and cannot read refs or schedule updates. It exists for CSS-in-JS libraries that must inject styles before anything reads layout. In React Native almost no app code needs it; some styling libraries may use it internally. Knowing it exists and why is enough.

### Data fetching in effects and races

Fetching in an effect has two classic problems:

- **Races**: if `userId` changes from 1 to 2 quickly, the response for 1 can arrive after the response for 2 and overwrite it.
- **No caching, no deduplication, no retry**: every mount refetches, two components fetching the same data make two requests.

The race fix is cleanup: either an `ignore` flag that the cleanup sets, or an `AbortController` that the cleanup aborts (React Native's `fetch` supports `signal`). The second problem is why production apps use a server-state library such as TanStack Query (covered in its own topic) or a router with data loaders. Effects remain fine for small cases and for understanding what those libraries do.

### useEffectEvent (React 19.2)

Sometimes an effect needs to **read** a value without **reacting** to it. A chat connection should reconnect when `roomId` changes, but not when `theme` changes, even though the "connected" toast uses the current theme. Listing `theme` as a dependency reconnects on every theme change; leaving it out reads a stale theme and breaks the lint rule.

`useEffectEvent` (stable in React 19.2, available in React Native since 0.83) creates a function that always sees the latest props and state but is not reactive, so it is not a dependency:

```tsx
const onConnected = useEffectEvent(() => {
  showToast('Connected', theme); // always the current theme
});

useEffect(() => {
  const connection = createConnection(roomId);
  connection.on('connected', () => onConnected());
  connection.connect();
  return () => connection.disconnect();
}, [roomId]); // theme is not a dependency, and the linter agrees
```

Rules: call an effect event only from inside effects (or other effect events), never during render; do not pass it to other components or hooks as a callback; do not list it in dependencies. It replaces the older "latest ref" pattern (`const latest = useRef(fn); latest.current = fn;`) for this case.

### You might not need an effect

The most valuable senior skill here is removing effects. An effect is for synchronising with an **external system**. If no external system is involved, there is usually a simpler, faster and more correct alternative:

| Effect you might write | Better alternative |
| --- | --- |
| Set state from props or other state (`setFullName(first + last)`) | Compute during render; `useMemo` if expensive |
| Reset state when a prop changes | Give the component a `key` |
| Respond to a user action (submit, buy, send analytics for a tap) | Do it in the event handler |
| Chain of effects, each setting state that triggers the next | Compute the next state in one event handler or reducer |
| Notify a parent of a state change (`onChange(value)` in an effect) | Call `onChange` in the same handler that sets the state, or lift the state up |
| Subscribe to an external store and copy it into state | `useSyncExternalStore` |
| Fetch data | A server-state library or route loader; if you must, an effect with race handling |
| Run once per app (SDK init) | Module-level code or app start-up, outside components |

Every effect that sets state costs an extra render, and for one frame the UI can show inconsistent data.

### Lifecycle mapping

| Moment | Class component | Function component | Flutter | SwiftUI or UIKit |
| --- | --- | --- | --- | --- |
| Before first render | `constructor` | `useState(() => init)`, `useRef` lazy init | `initState` (before first `build`) | `init` |
| After first commit | `componentDidMount` | `useEffect(fn, [])` or `useLayoutEffect(fn, [])` | post-frame callback after `initState` | `onAppear`, `.task`, `viewDidAppear` |
| After an update | `componentDidUpdate` | `useEffect(fn, [deps])` | `didUpdateWidget` | `onChange(of:)`, `.task(id:)` |
| Before unmount | `componentWillUnmount` | cleanup returned by the effect | `dispose` | `onDisappear`, task cancellation |
| Catch render errors | `componentDidCatch`, `getDerivedStateFromError` | No hook: use a class error boundary | `ErrorWidget.builder` | none built in |

Do not translate mechanically. A hook effect with dependencies combines "did mount", "did update" and "will unmount" for one concern; a class component spread one concern across three methods and mixed several concerns in each.

## Code examples

### Subscribing to native events with cleanup

```tsx
import { useEffect, useEffectEvent, useState } from 'react';
import { AppState, Keyboard } from 'react-native';

export function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // Each addListener returns a subscription with remove().
    const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []); // reads nothing reactive: run once per mount

  return visible;
}

export function useRefreshOnForeground(refresh: () => void) {
  // refresh may be a new function every render; read the latest without re-subscribing.
  const onForeground = useEffectEvent(refresh);

  useEffect(() => {
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener('change', (next) => {
      if (previous?.match(/inactive|background/) && next === 'active') onForeground();
      previous = next;
    });
    return () => subscription.remove();
  }, []);
}
```

React Native 0.89 also adds a built-in `useAppState()` hook that returns the current app state, which removes the subscription code when you only need the value.

### Reading an external store without an effect

```tsx
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

function subscribe(onChange: () => void) {
  const subscription = AppState.addEventListener('change', onChange);
  return () => subscription.remove();
}

// No useState plus useEffect copy: React reads the store directly and stays consistent
// even during concurrent renders.
export function useAppStateValue() {
  return useSyncExternalStore(subscribe, () => AppState.currentState);
}
```

### Data fetching with race handling

```tsx
type State =
  | { status: 'loading' }
  | { status: 'error'; error: Error }
  | { status: 'success'; user: User };

export function useUser(userId: string): State {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });

    fetch(`https://api.example.com/users/${userId}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<User>;
      })
      .then((user) => {
        // React Native's fetch does not abort a body that is already being read: check again.
        if (!controller.signal.aborted) setState({ status: 'success', user });
      })
      .catch((error: unknown) => {
        // An aborted request is the expected result of cleanup, not an error to show.
        if (controller.signal.aborted) return;
        setState({ status: 'error', error: error instanceof Error ? error : new Error(String(error)) });
      });

    // Runs when userId changes or the component unmounts: the stale request is cancelled.
    // Together with the check above, a slow response for the old id never overwrites the new one.
    return () => controller.abort();
  }, [userId]);

  return state;
}
```

### Measuring before paint with useLayoutEffect

```tsx
import { useLayoutEffect, useRef, useState } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import type { ViewInstance } from 'react-native';

// Render it in an overlay that fills the root view: the rects are relative to the root,
// while top and left are relative to the tooltip's parent.
export function Tooltip({ anchor, text }: { anchor: ViewInstance | null; text: string }) {
  const tipRef = useRef<ViewInstance>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const { width: screenWidth } = useWindowDimensions();

  useLayoutEffect(() => {
    if (!anchor || !tipRef.current) return;
    // Synchronous in the New Architecture: both rects reflect the committed layout.
    const a = anchor.getBoundingClientRect();
    const t = tipRef.current.getBoundingClientRect();
    const left = Math.min(Math.max(8, a.x + a.width / 2 - t.width / 2), screenWidth - t.width - 8);
    const above = a.y - t.height - 8;
    // This update is committed synchronously: the tooltip never appears at the wrong spot.
    setPosition({ top: above > 0 ? above : a.y + a.height + 8, left });
  }, [anchor, text, screenWidth]);

  return (
    <View
      ref={tipRef}
      style={{ position: 'absolute', top: position?.top ?? 0, left: position?.left ?? 0, opacity: position ? 1 : 0 }}
      pointerEvents="none"
    >
      <Text>{text}</Text>
    </View>
  );
}
```

### A correct interval

```tsx
// To restart from a new value, render the owner with key={seconds}: no reset effect needed.
export function useCountdown(seconds: number, onDone: () => void) {
  const [left, setLeft] = useState(seconds);
  const done = useEffectEvent(onDone);

  useEffect(() => {
    if (left <= 0) {
      done();
      return;
    }
    const id = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [left]);

  return left;
}
```

Each tick schedules the next one from the latest `left`, so there is no stale closure, and the cleanup clears the pending timeout when the component unmounts or `left` changes. `onDone` goes through `useEffectEvent`, so a new callback from the parent does not restart the countdown.

## Pitfalls and interview traps

> [!TRAP]
> "`useEffect(fn, [])` is `componentDidMount`." Close, but in Strict Mode development it runs setup, cleanup, setup. And for "run once per app" logic it is wrong in production too, because the component can unmount and mount again (navigation) or have its effects re-run (`<Activity>`). Write effects whose setup and cleanup are symmetrical, and put true one-time initialisation outside components.

> [!TRAP]
> Objects or functions created during render as dependencies. `const options = { userId }` or `const load = () => ...` in the component body is a new reference every render, so the effect re-runs after every commit, and if it sets state, it loops forever. Move the object or function inside the effect, depend on primitives, or memoise it.

> [!WARNING]
> Missing cleanup. A listener, timer, socket or native subscription without cleanup leaks after unmount and, in Strict Mode, duplicates immediately. Every `addListener`, `setInterval`, `subscribe` or `connect` in an effect needs a matching `remove`, `clearInterval`, `unsubscribe` or `disconnect`.

> [!TRAP]
> Lying to the linter: removing a dependency to stop an effect from re-running. The effect then reads stale values from the render that created it. Fix the effect instead: use an updater function for state, move logic into the effect, or use `useEffectEvent` for the non-reactive part.

> [!TRAP]
> `async` effect functions: `useEffect(async () => { ... })`. An async function returns a promise, and React expects either nothing or a cleanup function: it warns in development, and later throws a `TypeError` when it calls the promise as the cleanup. Define an async function inside the effect and call it, and handle cancellation with an `AbortController` or an `ignore` flag.

> [!WARNING]
> Fetching in an effect without race handling. Responses can arrive out of order and overwrite newer data with older. Always abort or ignore stale requests in the cleanup.

> [!TRAP]
> "Unmount means the user left the screen." In a React Navigation stack, pushing a new screen leaves the previous one mounted, so its effects keep running: timers, polling and location tracking continue underneath. Use focus-aware effects (`useFocusEffect`, covered in the React Navigation fundamentals topic) for work that should stop when the screen is not visible.

> [!WARNING]
> Heavy work in `useLayoutEffect`. It blocks the frame and the JavaScript thread before the user sees the update. Use it only for measurements that must happen before paint.

## Interview questions

### Q1. What is `useEffect` for?

It synchronises a component with something outside React: a native module, a subscription to `AppState` or the keyboard, a WebSocket, a timer, an analytics SDK, a non-React view. React runs the setup function after it commits a render, and runs the cleanup function the setup returned before the next setup or when the component unmounts.

The mental model I use is "start synchronising with these values, stop synchronising with these values". The dependency array lists the reactive values the effect reads; whenever one changes, React stops the old synchronisation and starts a new one. Effects are not for transforming data for rendering or for responding to user events; those belong in render and in event handlers.

### Q2. What does this print on mount, with no Strict Mode?

```tsx
function Child() {
  console.log('render child');
  useEffect(() => console.log('effect child'));
  useLayoutEffect(() => console.log('layout child'));
  return <Text>child</Text>;
}

function Parent() {
  console.log('render parent');
  useEffect(() => console.log('effect parent'));
  useLayoutEffect(() => console.log('layout parent'));
  return (
    <View>
      <Child />
    </View>
  );
}
```

```text
render parent
render child
layout child
layout parent
effect child
effect parent
```

Rendering is top-down: React calls `Parent`, gets its elements, then calls `Child`. Effects run in the commit, bottom-up, because a child's subtree completes before its parent's. All layout effects run synchronously in the commit's layout phase before any passive effect, so both `layout` lines come before both `effect` lines, even though `useEffect` is declared first in each component.

### Q3. Now `Parent` re-renders. What prints, if each effect also returns a cleanup that logs?

Assume each effect returns `() => console.log('cleanup <kind> <name>')` and neither has a dependency array.

```text
render parent
render child
cleanup layout child
cleanup layout parent
layout child
layout parent
cleanup effect child
cleanup effect parent
effect child
effect parent
```

On update, layout effect cleanups run during the mutation phase, children first, and the new layout setups run in the layout phase, children first. Passive effects follow the same pattern later: all cleanups, then all setups. The key rule is "all cleanups of a phase before any setups of that phase", not "each effect's cleanup immediately followed by its setup".

### Q4. What does this print on mount?

```tsx
function Demo() {
  const [n, setN] = useState(0);
  console.log('render', n);

  useLayoutEffect(() => {
    console.log('layout', n);
  });

  useEffect(() => {
    console.log('effect', n);
    if (n === 0) setN(1);
    return () => console.log('cleanup', n);
  }, [n]);

  return <Text>{n}</Text>;
}
```

```text
render 0
layout 0
effect 0
render 1
layout 1
cleanup 0
effect 1
```

The first commit runs the layout effect, then the passive effect, which schedules `setN(1)`. That causes a second render with `n === 1`. Its commit runs the layout effect again (no dependency array). Then, because `n` changed, the passive effect re-runs: first the old cleanup, which logs `0` because the cleanup is a closure from the first render, then the new setup with `1`. It does not set state again, so it stops. If the guard were missing, it would still stop, because `setN(1)` with `n === 1` bails out (React may call the component once more, logging an extra `render 1`, but commits nothing and runs no effects); with `setN(n + 1)` it would loop forever.

### Q5. Why does my effect run twice when the component mounts?

In development with `<StrictMode>`, React deliberately mounts, unmounts and remounts a new component once, so each effect runs setup, cleanup, setup (in React Native not for the app's very first render, only for what mounts later). It does this to verify that cleanup fully undoes setup, which matters because React can unmount and remount effects while preserving state, for example with `<Activity>`, during fast refresh, and in future features. It does not happen in production.

If the double run causes a visible problem, such as two subscriptions, a duplicated analytics event or a doubled request, the effect is missing a cleanup or is doing work that belongs elsewhere. I fix the cleanup, or move the work: user-triggered analytics go in event handlers, one-time SDK set-up goes in app start-up code. I do not add a `useRef` guard to skip the second run, because that hides the bug instead of fixing it.

### Q6. How are dependencies compared, and why does this effect run after every render?

```tsx
function Feed({ userId }: { userId: string }) {
  const params = { userId, limit: 20 };
  useEffect(() => {
    api.loadFeed(params);
  }, [params]);
  // ...
}
```

React compares each dependency with its previous value using `Object.is`. `params` is an object literal created during every render, so it is a new reference each time and never equal to the previous one, and the effect runs after every commit. If `loadFeed` also sets state, that state update causes a render, which creates a new `params`, which runs the effect again: an infinite loop.

The fix is to depend on primitives and build the object inside the effect: `useEffect(() => { api.loadFeed({ userId, limit: 20 }); }, [userId]);`. If the object or function genuinely must come from outside, memoise it with `useMemo` or `useCallback`, or let the React Compiler stabilise it. The same applies to functions defined in the component body.

### Q7. What is the difference between `useEffect` and `useLayoutEffect` in React Native?

Both run after React commits, but `useLayoutEffect` runs synchronously in the commit, before the frame is shown, and `useEffect` runs afterwards without blocking the frame. Updates scheduled in a layout effect are processed synchronously, so the user never sees the intermediate state; updates in a normal effect produce a visible extra frame.

In the New Architecture this is meaningful in React Native for the first time: Fabric computes layout synchronously in C++, so measuring a view in a layout effect returns current values and a resulting state update, such as positioning a tooltip, is committed before the native mount. In the old architecture layout was asynchronous, so the same code flickered. I use `useEffect` by default and `useLayoutEffect` only for measure-then-position cases, because layout effects add their cost directly to the frame.

### Q8. How would you fetch data in an effect correctly?

Inside the effect I create an `AbortController`, start the request with its `signal`, set state when it resolves, and return a cleanup that aborts it. The dependency array contains the inputs of the request, such as `userId`. When the input changes or the component unmounts, the cleanup aborts the old request. I also check `signal.aborted` before setting state, because React Native's `fetch` does not cancel a response body that is already being read; with both, a slow response can never overwrite newer data. In the catch, I ignore errors caused by the abort. If the API does not support aborting, an `ignore` flag set in the cleanup has the same effect on state.

I would also say that in a production app I would not hand-write this on every screen. Effects give no caching, deduplication, retries, background refetching or offline support, and they start fetching only after the first render. A server-state library like TanStack Query, or route loaders where the router supports them, solve those problems; I keep raw effects for one-off cases.

### Q9. What is wrong with this code?

```tsx
function Timer() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      setSeconds(seconds + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return <Text>{seconds}</Text>;
}
```

The interval callback is a closure from the first render, where `seconds` is `0`. Every tick sets `0 + 1`, so the timer shows `1` forever. The empty dependency array is lying to the linter: the effect reads `seconds` but does not declare it.

Adding `seconds` to the dependencies would work but tears down and recreates the interval every second. The right fix is the updater form, `setSeconds((s) => s + 1)`, which does not read `seconds` at all, so `[]` becomes honest. The cleanup is already correct, which is good: without it, Strict Mode would show the timer counting twice as fast.

### Q10. What is `useEffectEvent` and when would you use it?

`useEffectEvent`, stable since React 19.2 and in React Native since 0.83, wraps a function so that it always sees the latest props and state when called, but is not reactive: it does not need to be in the effect's dependencies. It is for the "event" part of an effect, logic that runs because the effect fired but should not cause the effect to re-synchronise.

Example: a location tracking effect restarts when `accuracy` changes, and on each update it logs analytics with the current `userPlan`. `userPlan` should not restart tracking, so I put the logging in an effect event and call it from the location callback. The rules are that I can only call it from effects or other effect events, never during render, and I should not pass it to other components. Before 19.2 people used a "latest ref" pattern or disabled the lint rule; `useEffectEvent` replaces both.

### Q11. When do you not need an effect?

Whenever no external system is involved. Values you can compute from props or state should be computed during render, with `useMemo` if expensive. Resetting state when a prop changes is done with a `key`. Logic that happens because of a user action, like submitting a form or logging a tap, belongs in the event handler, where you know what happened. Chains of effects that set state in sequence should be one event handler or a reducer. Notifying a parent about a change should happen in the same handler that changed the state. Subscribing to an external store should use `useSyncExternalStore`. And data fetching is better served by a data library.

Each unnecessary effect costs an extra render and a frame of inconsistent UI, and makes the data flow harder to follow. In code review, "effect that sets state from other state" is the first pattern I look for.

### Q12. In what order do effects of a parent and child run, and why?

On mount and update, children's effects run before their parent's, and layout effects for the whole tree run before any passive effects. Within one component, effects run in the order they are declared. On update, for each phase, all cleanups run before any new setups.

The reason for child-first is that React commits a subtree bottom-up: when the parent's effect runs, it can rely on its children being mounted and their refs attached, which is what you need if the parent measures or focuses a child. The cleanup order for unmounting a whole subtree is not part of React's documented contract, so I never make a child cleanup depend on the parent's cleanup or the reverse.

### Q13. Can you call `setState` inside `useEffect`? What are the costs?

Yes, it is allowed, and it is correct when the state comes from the external system the effect synchronises with, for example a subscription callback or a fetch result. The cost of setting state directly in the effect body, synchronously, is an extra render: the user can see one frame with the old value, then the corrected one, and the component renders twice.

If the new state is computed from props or other state, the effect is unnecessary: compute it in render. If the effect sets a value it also depends on without a guard, it loops. In React Native, an extra render on a large screen is not free, because each commit produces a new shadow tree and potential native work, so removing these effects has a visible benefit on low-end Android devices.

### Q14. How does the component lifecycle in React map to Flutter's `State` lifecycle?

Roughly: the first render is like `initState` followed by `build`; lazy `useState` initialisers and refs are where you put what `initState` initialised. An effect with an empty dependency array is like work you would schedule after the first frame in `initState`, with its cleanup acting as `dispose`. An effect with dependencies is like `didUpdateWidget` comparing old and new widget fields, combined with the corresponding teardown. A re-render is a `build`.

Two important differences. React effects pair setup and cleanup per concern and re-run both when dependencies change, so one effect handles subscribe, resubscribe on change and unsubscribe; Flutter splits that across three methods. And React's `StrictMode` deliberately runs setup, cleanup, setup in development, which Flutter never does, so React effects must be idempotent in a way Flutter code is not required to be.

### Q15. Why can't the effect function be `async`?

React expects the effect function to return either `undefined` or a cleanup function. An async function always returns a promise, so React would get a promise instead of a cleanup; React warns about it in development, and any cleanup you meant to return is lost. When the effect runs again or the component unmounts, React calls the promise as if it were the cleanup, and that throws a `TypeError`, in release too.

The pattern is to define and call an async function inside the effect, and to handle cancellation explicitly:

```tsx
useEffect(() => {
  const controller = new AbortController();
  async function load() {
    const data = await api.get(`/orders/${orderId}`, { signal: controller.signal });
    if (!controller.signal.aborted) setOrder(data);
  }
  load().catch((e) => {
    if (!controller.signal.aborted) setError(e);
  });
  return () => controller.abort();
}, [orderId]);
```

### Q16. A screen in a stack keeps polling the server after the user navigates to another screen. Why, and how do you fix it?

Because pushing a screen in a stack navigator does not unmount the previous screen. It stays mounted underneath, so its effects, including the polling interval, keep running. Unmount-based cleanup only fires when the screen is popped or removed.

The fix is to tie the polling to focus instead of mount: React Navigation's `useFocusEffect` runs its callback when the screen gains focus and the cleanup when it loses focus. I would also pause on app background with an `AppState` listener, since focus does not change when the app goes to the background. For server data, a server-state library can handle both: TanStack Query has `focusManager` and `refetchInterval` integration that you wire to `AppState` in React Native. React 19.2's `<Activity>`, which navigation libraries can use for inactive screens, unmounts effects while keeping state, which would also stop the polling.

### Q17. Your team has hundreds of `useEffect` calls and frequent bugs with stale data and loops. How would you improve this at a codebase level?

I would start by classifying effects, because most bugs come from effects that should not exist. Typical buckets: derived state copied into state, data fetching, event-driven logic triggered by state changes, subscriptions, and genuine synchronisation with native modules.

Then a plan per bucket. Derived state becomes computed values; resets become keys; event logic moves into handlers. Data fetching moves to a server-state library, which removes the largest class of races and loading bugs in one go. Subscriptions move into a small set of shared custom hooks or `useSyncExternalStore`, written once with correct cleanup. The remaining effects get reviewed for honest dependencies, with `useEffectEvent` for non-reactive reads.

To keep it that way: enforce `react-hooks/exhaustive-deps` as an error, enable Strict Mode in development, add the React Compiler (which also needs honest code), and add a review checklist item: "which external system does this effect synchronise with?". I would measure progress by effect count and by bug reports tagged with stale data or loops, and roll it out per feature folder rather than in one big change.

### Q18. What does this print on mount in Strict Mode development?

```tsx
function Ping() {
  console.log('render');
  useEffect(() => {
    console.log('subscribe');
    return () => console.log('unsubscribe');
  }, []);
  return null;
}
```

```text
render
render
subscribe
unsubscribe
subscribe
```

Strict Mode calls the component function twice (React DevTools may dim the second log), then commits once. After mounting, it simulates an unmount and remount of effects: the setup runs, then the cleanup, then the setup again. In production only `render` and `subscribe` print. The important observation is that the final state is one active subscription, which is only true because the cleanup is correct.

### Q19. When is `useLayoutEffect` the wrong choice even for measuring?

When the measurement does not need to affect the very next frame, or when the work is expensive. For example, reporting a view's size to analytics, lazy-loading content when it becomes visible, or reacting to size changes over time: `onLayout`, a normal effect, or a viewability callback is better, because layout effects block the frame and the JavaScript thread.

It is also the wrong tool when the value can be obtained declaratively: if a layout can be expressed with Flexbox, percentages or `aspectRatio`, measuring and setting state is extra work and an extra commit. And for animations that follow a measured layout, Reanimated's layout animations or measuring on the UI thread avoid round trips to JavaScript entirely, covered in the Reanimated topic.

### Q20. What problems can effects cause in React Native performance, and how do you spot them?

Effects that set state cause extra renders and extra commits, and in React Native each commit produces a new shadow tree and possibly native mount work. Effects that re-run every render because of unstable dependencies re-subscribe listeners or recreate native resources repeatedly. Heavy synchronous work in effects blocks the JavaScript thread, delaying touch handling and JavaScript-driven animations, and in layout effects it delays the frame itself.

I spot them with React DevTools' Profiler, which shows commits and why components rendered, the Performance panel in React Native DevTools (in 0.89 it also shows a frames track), and simple logging of effect runs during development. The usual fixes are removing derived-state effects, stabilising dependencies, moving work to event handlers, and deferring non-urgent work until the app is idle, for example with `requestIdleCallback`.

## Problem solving

### Problem 1: Predict the full order

```tsx
function Item({ id }: { id: string }) {
  console.log('render', id);
  useEffect(() => {
    console.log('mount', id);
    return () => console.log('unmount', id);
  }, [id]);
  return <Text>{id}</Text>;
}

function List() {
  const [ids, setIds] = useState(['a', 'b']);
  useEffect(() => {
    console.log('list effect', ids.join(','));
    if (ids.includes('a')) setIds(['b', 'c']);
  }, [ids]);
  return (
    <View>
      {ids.map((id) => (
        <Item key={id} id={id} />
      ))}
    </View>
  );
}
```

What is printed from mount until the screen settles (no Strict Mode)?

#### Solution

```text
render a
render b
mount a
mount b
list effect a,b
render b
render c
unmount a
mount c
list effect b,c
```

First render: `List` renders (it logs nothing), then items `a` and `b`. Effects run children first: `mount a`, `mount b`, then `list effect a,b`, which sets `['b', 'c']`.

Second render: by key, `b` is kept (it moves to index 0 and re-renders with the same id), `c` is new, `a` is deleted. Render logs `render b`, `render c`. In the passive effects phase all cleanups run first: `a` is being deleted, so its cleanup logs `unmount a`. `b`'s effect does not re-run because its `id` did not change. Then setups, children first: `mount c`, then the list effect, whose dependency `ids` changed, logs `list effect b,c`. The guard is now false, so the screen settles.

Follow-up trap: if the guard were `ids.length === 2`, it would still be true for `['b', 'c']`, so the effect would set a new array every time, each new array is a new reference, and `render b`, `render c`, `list effect b,c` would repeat forever: for updates from `useEffect`, React only logs a "Maximum update depth exceeded" warning in development and keeps going (a loop in `useLayoutEffect` throws that error). An effect that sets state it depends on needs a condition that becomes false, and usually should not exist: here the initial state could simply be `['b', 'c']`, or the change could happen in an event handler.

### Problem 2: Fix the search screen

Users type quickly and sometimes see results for an older query. Typing also feels laggy because every keystroke fires a request. Fix both.

```tsx
function Search() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Result[]>([]);

  useEffect(() => {
    api.search(query).then(setResults);
  }, [query]);

  return (
    <View>
      <TextInput value={query} onChangeText={setQuery} />
      <FlatList data={results} keyExtractor={(r) => r.id} renderItem={({ item }) => <Row item={item} />} />
    </View>
  );
}
```

#### Solution

Two fixes in the effect: debounce by delaying the request in a timeout that the cleanup clears, and cancel stale requests with an `AbortController` that the cleanup aborts. Because each new keystroke runs the previous cleanup first, only the latest query survives.

```tsx
function Search() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setError(null);
      return;
    }
    const controller = new AbortController();
    // Debounce: wait 300 ms of no typing before sending.
    const timer = setTimeout(() => {
      api
        .search(trimmed, { signal: controller.signal })
        .then((r) => {
          if (controller.signal.aborted) return; // resolved just before the abort
          setResults(r);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!controller.signal.aborted) setError(e instanceof Error ? e : new Error(String(e)));
        });
    }, 300);

    // The next keystroke, or unmount, cancels both the pending timer and any request in flight.
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <View style={{ flex: 1 }}>
      <TextInput value={query} onChangeText={setQuery} placeholder="Search" />
      {error ? <Text>Something went wrong</Text> : null}
      <FlatList data={results} keyExtractor={(r) => r.id} renderItem={({ item }) => <Row item={item} />} />
    </View>
  );
}
```

`setResults([])` for short queries is a state update in an effect; an alternative is to derive "show nothing" during render from `query.trim().length < 2`. With TanStack Query, the same screen becomes `useQuery({ queryKey: ['search', debouncedQuery], queryFn: ... })` with a `useDebounce` hook, and the race handling comes for free. For long lists of results, `useDeferredValue` can also keep typing responsive, covered in the concurrent React topic.

### Problem 3: Build `useInterval` that never goes stale

Write `useInterval(callback, delayMs | null)`: the interval calls the latest `callback`, restarts only when `delayMs` changes, and pauses when `delayMs` is `null`.

#### Solution

```tsx
import { useEffect, useEffectEvent, useState } from 'react';

export function useInterval(callback: () => void, delayMs: number | null) {
  // Always calls the latest callback without making it a dependency.
  const tick = useEffectEvent(callback);

  useEffect(() => {
    if (delayMs === null) return; // paused: no interval, nothing to clean up
    const id = setInterval(() => tick(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}

// Usage: the callback can read fresh props and state on each tick.
// Give it key={orderId}, so another order starts from 'pending' again.
function Poller({ orderId }: { orderId: string }) {
  const [status, setStatus] = useState<'pending' | 'delivered'>('pending');
  useInterval(
    () => {
      api.orderStatus(orderId).then(setStatus).catch(() => {
        // Offline or a server error: the next tick tries again.
      });
    },
    status === 'delivered' ? null : 5000,
  );
  return <Text>{status}</Text>;
}
```

Before React 19.2 the same hook stored the callback in a ref updated in a layout effect, and the interval called `savedCallback.current()`. A senior follow-up: the poller should also stop when the app is backgrounded or the screen loses focus, and an overlapping slow request should not be issued while one is in flight.

## Recap

- Effects synchronise with external systems: setup after commit, cleanup before the next setup and on unmount. Ask "what external thing, kept in sync with which values?".
- Dependencies are compared with `Object.is`; list every reactive value read. Objects and functions created in render make effects run every time and can loop.
- Order: render top-down; effects bottom-up; all layout effects before passive effects; all cleanups of a phase before its setups; declaration order within a component. Cleanups see their own render's values.
- Passive effects usually run after the native mount; after a discrete input like a press they are flushed at the end of the commit. Pending effects are flushed before the next render.
- Strict Mode development runs setup, cleanup, setup: fix cleanups instead of guarding with refs.
- `useLayoutEffect` is synchronous before the frame; in the New Architecture it can measure and reposition without flicker. Use it sparingly.
- Fetch with an `AbortController` or `ignore` flag in cleanup; prefer a server-state library in production.
- `useEffectEvent` (React 19.2, React Native 0.83+) reads latest values without becoming a dependency; call it only from effects.
- You often do not need an effect: derive in render, reset with `key`, act in event handlers, use `useSyncExternalStore` for stores.
- Mount is not visibility: stacked screens stay mounted, so use focus-aware effects for work tied to the visible screen.
