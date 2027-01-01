---
title: Rapid-Fire Revision
summary: Over 150 short React Native questions with one-to-three sentence answers across JavaScript, TypeScript, React and hooks, the New Architecture, UI and lists, navigation, state, data, native modules, Expo, animations, concurrency, patterns, performance, testing, release, security and system design, plus the numbers to know and the red-flag answers to avoid.
level: core
tags: [revision, flashcards, react-native, react, javascript, typescript, rapid-fire]
checked: 2026-12-23
---

## Overview

This page is for the evening before an interview, or the 30 minutes before a call. Every question has a short answer: the kind you give in a screening round, or the first sentence of a longer deep-dive answer. Turn on Practice mode, read each question, answer out loud, then reveal.

It does not replace the full topics. When an answer here feels thin or unfamiliar, go back to its section. Each question starts with its area (`JavaScript:`, `React:`, `Architecture:` and so on), and the areas follow the order of the track, so a weak area points straight to the section to revisit.

## How it works under the hood

### How to use this page

1. Turn on Practice mode so answers are hidden.
2. Go area by area. Answer each question out loud in one or two sentences.
3. Reveal and compare. If you missed the key term or the mechanism, note the question number.
4. Do a second pass of only the noted questions.
5. Read the numbers table and the red-flag list last, just before you stop.

### The rapid-fire answer formula

A good short answer has three beats: **what it is, how it works one level down, one trade-off**. "A TurboModule is a native module exposed through JSI with a typed TypeScript spec; Codegen generates the native interface and it loads lazily on first use; synchronous methods are fast but block the JS thread if they do slow work." That is one breath, and it invites the follow-up you want.

```mermaid
flowchart LR
  A["What it is: one clause"] --> B["Mechanism: one level down"]
  B --> C["Trade-off or gotcha"]
  C --> D["Pause and let them dig"]
```

> [!TIP]
> In a real interview the rapid-fire answer is your opening line, not the whole answer. Say it, then pause. If the interviewer wants more, they ask, and you continue with an example and the trade-off.

## Code examples

### Numbers and versions to know

| Item | Value |
| --- | --- |
| Latest React Native | 0.89, released 9 December 2026, with React 19.3. 0.88 and 0.87 still supported; 0.90 due February 2027 |
| Release cadence | A minor roughly every two months; the latest three minors are supported |
| React Native 0.82 | October 2025: New Architecture only; the opt-out flags are ignored. DOM-like node APIs on native refs |
| React Native 0.84 | February 2026: Hermes V1 default, precompiled iOS core binaries by default, Node 22.11 minimum |
| React Native 0.85 | Shared Animation Backend introduced; Jest preset moved to `@react-native/jest-preset` |
| React Native 0.86 | `unstable_batchedUpdates` is a no-op |
| React Native 0.88 | October 2026: W3C-style event dispatching by default, variable fonts, iOS `SceneDelegate`, `InputAccessoryView` deprecated |
| React Native 0.89 | Swift Package Manager default for new Community CLI apps, `structuredClone` and `DOMException`, `useAppState()`, Android `targetSdk` 37, `blurOnSubmit` removed |
| React 19.0 | Actions, `useActionState`, `useOptimistic`, `use`, `ref` as a prop, `<Context>` as provider, ref cleanup |
| React 19.2 | October 2025: `<Activity>`, `useEffectEvent`, `cacheSignal` |
| React Compiler | 1.0 in October 2025; in Expo, `experiments.reactCompiler` with Babel configured automatically since SDK 54 |
| Expo | SDK 58 stable on React Native 0.88; SDK 59 in beta on 0.89.1; Node 22.13 or later |
| React Navigation | 7 stable; 8 in pre-release (React Native 0.86+, native bottom tabs by default) |
| Reanimated | 4.x, New Architecture only, worklets in `react-native-worklets`, CSS-style animations and transitions |
| App Center and CodePush | Retired 31 March 2025 |
| Frame budget | 16.67 ms at 60 Hz, 8.33 ms at 120 Hz |
| Android ANR | Input not handled for about 5 seconds |
| Touch targets | 44 by 44 points on iOS, 48 by 48 dp on Android |
| FlatList defaults | `initialNumToRender` 10, `maxToRenderPerBatch` 10, `windowSize` 21 (screens of content) |
| TanStack Query defaults | `staleTime` 0, `gcTime` 5 minutes, 3 retries for queries |
| JavaScript numbers | 64-bit floats; integers exact up to `Number.MAX_SAFE_INTEGER` (2^53 minus 1) |

### Five snippets to be able to write from memory

A debounced value hook:

```tsx
import { useEffect, useState } from 'react';

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id); // A new value cancels the pending update.
  }, [value, delayMs]);

  return debounced;
}
```

An effect that fetches with cancellation:

```tsx
import { useEffect, useState } from 'react';

type User = { id: string; name: string };

export function useUser(userId: string) {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`https://api.example.com/users/${encodeURIComponent(userId)}`, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<User>;
      })
      .then((data) => {
        if (!controller.signal.aborted) setUser(data); // Stale responses never land.
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return; // Expected on cleanup.
        console.warn(e);
      });
    return () => controller.abort();
  }, [userId]);

  // While a new user loads, don't show the previous one.
  return user?.id === userId ? user : null;
}
```

A Zustand store with a narrow selector:

```tsx
import { create } from 'zustand';

type CartState = {
  items: Record<string, number>;
  add: (id: string) => void;
};

export const useCart = create<CartState>()((set) => ({
  items: {},
  // Always return new objects: Zustand compares with Object.is.
  add: (id) => set((s) => ({ items: { ...s.items, [id]: (s.items[id] ?? 0) + 1 } })),
}));

// Re-renders only when this item's count changes.
export function useItemCount(id: string) {
  return useCart((s) => s.items[id] ?? 0);
}
```

A TurboModule spec:

```typescript
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  getString(key: string): string | null; // Synchronous over JSI.
  setString(key: string, value: string): Promise<void>; // Asynchronous.
}

export default TurboModuleRegistry.getEnforcing<Spec>('NativeKeyValue');
```

A press animation that runs on the UI thread with Reanimated:

```tsx
import type { ReactNode } from 'react';
import { Pressable } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

export function PressableScale({ children }: { children: ReactNode }) {
  const scale = useSharedValue(1);
  // This function is a worklet: it runs on the UI thread every frame.
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
    <Pressable
      onPressIn={() => { scale.value = withSpring(0.95); }}
      onPressOut={() => { scale.value = withSpring(1); }}
    >
      <Animated.View style={style}>{children}</Animated.View>
    </Pressable>
  );
}
```

## Pitfalls and interview traps

### Red-flag answers

| Red flag | Say instead |
| --- | --- |
| "React Native talks to native over an async JSON bridge" | That was the legacy architecture. Since 0.82 it uses JSI, Fabric and TurboModules |
| "You enable the New Architecture with a flag" | It is the only architecture since 0.82; the flags are ignored |
| "React Native is a WebView" | It renders real native views |
| "A component re-renders only when its props change" | It re-renders with its parent unless memoized |
| "`useEffect` with `[]` is `componentDidMount`" | It is an effect synchronised with no values; it can run twice in Strict Mode development and must clean up |
| "`useMemo` everywhere makes it faster" | Memoization has a cost; the React Compiler now does most of it; measure first |
| "Put the token in AsyncStorage" | Tokens go in Keychain or Keystore via secure storage |
| "Hermes bytecode protects our API keys" | Bytecode can be decompiled; secrets stay on the server |
| "We ship features over the air to skip review" | OTA is for JavaScript fixes within the reviewed app's purpose, with runtime versions and rollback |
| "We use CodePush from App Center" | App Center was retired on 31 March 2025; use EAS Update or another OTA service whose client supports the New Architecture (Microsoft's original one doesn't) |
| "Use Flipper to debug" | Flipper is no longer the default; use React Native DevTools plus native profilers |
| "`InteractionManager.runAfterInteractions` for everything" | It was removed in 0.87; use `requestIdleCallback`, chunking, worklets or native threads; measure |

> [!TRAP]
> Rapid-fire rounds reward precision. "Something like a bridge" or "it uses threads somehow" scores lower than a shorter answer that names the exact mechanism. If you are unsure of a version number, say the order of events instead ("after the New Architecture became mandatory").

## Interview questions

### Q1. JavaScript: What is the difference between `==` and `===`?

`===` compares without type conversion; for objects it compares identity. `==` applies coercion rules (`'1' == 1` is `true`, `null == undefined` is `true`), so use `===` everywhere except the deliberate `x == null` check for both `null` and `undefined`.

### Q2. JavaScript: What does this print?

```javascript
console.log(typeof null, typeof NaN, [] == false, NaN === NaN);
```

`object number true false`. `typeof null` is a historic quirk, `NaN` is a number that is not equal to itself (use `Number.isNaN`), and `[] == false` coerces both sides to `0`.

### Q3. JavaScript: Why is `0.1 + 0.2 !== 0.3`, and how do you handle money?

All numbers are IEEE 754 doubles, so decimal fractions are approximated. Store money as integer minor units (cents) or use a decimal library, and format with `Intl.NumberFormat`.

### Q4. JavaScript: Primitives vs objects?

Primitives (string, number, boolean, null, undefined, symbol, bigint) are immutable values. Objects, arrays and functions are references: assignment copies the reference, so two variables can mutate the same object.

### Q5. JavaScript: Spread or `structuredClone`?

Spread (`{ ...obj }`, `[...arr]`) is a shallow copy: nested objects are shared. `structuredClone` makes a deep copy of plain data (it throws on functions and drops class prototypes) and is a global in React Native since 0.89.

### Q6. JavaScript: `var`, `let` and `const`?

`var` is function-scoped and hoisted as `undefined`. `let` and `const` are block-scoped and in the temporal dead zone until declared; `const` prevents reassignment, not mutation of the object.

### Q7. JavaScript: What is a closure?

A function together with the variables of the scope where it was created, kept alive as long as the function is. It is how callbacks remember state, and the source of stale-value bugs in React.

### Q8. JavaScript: What does this print?

```javascript
for (var i = 0; i < 3; i++) setTimeout(() => console.log(i));
for (let j = 0; j < 3; j++) setTimeout(() => console.log(j));
```

`3 3 3` then `0 1 2`. `var` has one binding shared by all callbacks; `let` creates a new binding per iteration. (In an app on Android the six timers can fire in another order, because they are due in the same millisecond; what each one prints stays the same.)

### Q9. JavaScript: How is `this` decided?

By how a function is called: `new` binds the new object, `call`, `apply` and `bind` bind explicitly, `obj.method()` binds `obj`, and a plain call gets `undefined` in strict mode. Arrow functions have no own `this`; they use the enclosing one.

### Q10. JavaScript: Why do class methods lose `this` when passed as callbacks?

`onPress={this.handlePress}` passes the function without its object, so `this` is `undefined` when called. Bind it or use an arrow function property; function components avoid the issue.

### Q11. JavaScript: What is the prototype chain?

Every object has a link to a prototype object; property lookup walks the chain until found or `null`. `class` is syntax over constructor functions and prototypes.

### Q12. JavaScript: `Map` or plain object?

`Map` keeps insertion order, accepts any key type, has `size` and is optimised for frequent additions and deletions. Plain objects suit fixed-shape records and JSON. `WeakMap` holds keys weakly, useful for caches keyed by objects.

### Q13. JavaScript: Microtasks vs macrotasks?

After each task (a timer, an I/O callback, a native event) the engine drains the whole microtask queue (promise reactions, `queueMicrotask`) before the next task. Microtasks that keep scheduling microtasks can starve rendering.

### Q14. JavaScript: What does this print?

```javascript
console.log(1);
setTimeout(() => console.log(2), 0);
Promise.resolve().then(() => console.log(3));
queueMicrotask(() => console.log(4));
console.log(5);
```

`1 5 3 4 2`. Synchronous code first, then microtasks in order, then the timer task.

### Q15. JavaScript: `Promise.all`, `allSettled`, `race`, `any`?

`all` resolves with all values or rejects on the first rejection; `allSettled` waits for every result; `race` settles with the first to settle; `any` resolves with the first success and rejects only if all fail. None of them cancel the losers.

### Q16. JavaScript: What does `async`/`await` do under the hood?

An `async` function returns a promise; each `await` suspends the function and resumes it as a microtask when the awaited promise settles. A rejected promise throws at the `await`, so `try`/`catch` works.

### Q17. JavaScript: What happens to an unhandled promise rejection in React Native?

In development you see a warning in LogBox. In production nothing visible happens unless your error reporter tracks unhandled rejections, so configure it and always end promise chains with handling.

### Q18. JavaScript: How do you cancel a fetch?

Create an `AbortController`, pass `controller.signal` to `fetch`, call `abort()`. The promise rejects, and you ignore that rejection when `signal.aborted` is true. Don't rely on `error.name === 'AbortError'`: Expo's `fetch` rejects with a different error.

### Q19. JavaScript: How do you run 100 requests with at most 4 at a time?

A promise pool: start 4 workers that each take the next item from a shared index until none are left, then `await Promise.all(workers)`. It bounds concurrency without batching delays.

### Q20. JavaScript: `||` or `??`?

`a || b` falls back for any falsy value, including `0` and `''`. `a ?? b` falls back only for `null` and `undefined`, which is usually what you want for defaults.

### Q21. JavaScript: What are `toSorted`, `toReversed`, `toSpliced` and `with`?

Non-mutating versions of `sort`, `reverse`, `splice` and index assignment. They return new arrays, which fits React's immutability rules.

### Q22. JavaScript: ES modules vs CommonJS?

ES modules (`import`, `export`) are static, so tools can analyse and tree-shake them; CommonJS (`require`) is dynamic. Metro supports both, and inline requires defer module execution until first use.

### Q23. TypeScript: `type` or `interface`?

Both describe object shapes. Interfaces can be extended and merged by declaration; type aliases can express unions, intersections, mapped and conditional types. Pick one convention per codebase; use `type` when you need unions.

### Q24. TypeScript: `any`, `unknown` and `never`?

`any` turns checking off. `unknown` accepts anything but must be narrowed before use, so it is the honest type for external data. `never` has no values: it marks impossible branches and makes exhaustive `switch` checks work.

### Q25. TypeScript: What is a discriminated union and why use it for state?

A union of object types that share a literal field such as `status: 'loading' | 'success' | 'error'`. Switching on the field narrows the type, so impossible states (data and error at once) cannot be represented.

### Q26. TypeScript: What does `satisfies` do?

It checks that a value matches a type without widening the value's inferred type. Useful for config objects and route maps where you want both validation and precise literal types.

### Q27. TypeScript: Name the utility types you use most.

`Partial`, `Required`, `Pick`, `Omit`, `Record`, `ReturnType`, `Awaited`, `NonNullable`, and `ComponentProps<typeof X>` to reuse another component's props.

### Q28. TypeScript: How do you stop mixing up a `UserId` and an `OrderId`?

Branded types: `type UserId = string & { readonly __brand: 'UserId' }`, created through a function that validates. Structural typing would otherwise treat both as plain strings.

### Q29. TypeScript: Do TypeScript types validate API responses?

No. Types are erased at runtime; `as User` is an assertion. Validate with a schema library such as zod and infer the type from the schema.

### Q30. React: Element, component, instance?

A component is the function; an element is the plain object it returns describing what to render (`{ type, props, key }`); the instance is the fiber React keeps for a mounted element, holding state and hooks.

### Q31. React: What does JSX compile to?

Calls to `jsx()` or `jsxs()` from `react/jsx-runtime` (the automatic runtime), producing elements. It is syntax, not templates.

### Q32. React: When does a component re-render?

When its state changes, when a context it reads changes, or when its parent re-renders. Props equality only matters for memoized components.

### Q33. React: Render phase vs commit phase?

Render calls components and computes the new tree; it must be pure and can be interrupted. Commit applies changes to the host (Fabric in React Native) and then runs effects.

### Q34. React: What is batching?

Multiple state updates in the same event or async callback produce one render. Automatic batching applies everywhere since React 18, and `unstable_batchedUpdates` is a no-op since React Native 0.86.

### Q35. React: What does this print after one press?

```tsx
const [n, setN] = useState(0);
const onPress = () => {
  setN((x) => x + 1);
  setN((x) => x + 1);
  setN(n + 5);
  console.log(n);
};
```

It logs `0`, and the next render has `n === 5`. Updaters queue in order (0 to 1 to 2), then `setN(n + 5)` replaces the value with `0 + 5` from the snapshot.

### Q36. React: Why must state be updated immutably?

React decides whether state changed with `Object.is`. Mutating an object and setting the same reference looks unchanged, so nothing re-renders, and memoized children and effects see stale data.

### Q37. React: How does reconciliation decide what to keep?

It compares elements at the same position: same type and same `key` keep the fiber and its state; a different type or key unmounts the old subtree and mounts a new one.

### Q38. React: Why do index keys break lists?

When items are inserted, removed or reordered, an index points to a different item, so React keeps the wrong fiber: input text, expanded state and animations move to the wrong row. Use stable IDs.

### Q39. React: How do you reset a component's state on purpose?

Give it a different `key`, for example `<ProfileForm key={userId} />`. React treats it as a new component and remounts it.

### Q40. React: What are Fiber and lanes?

Fiber is React's internal unit of work, one per element, which lets React split rendering into interruptible chunks. Lanes are bit-flag priorities that decide which updates render first, for example a press before a transition.

### Q41. Hooks: When does `useEffect` run, compared with `useLayoutEffect`?

`useEffect` runs after the commit, usually after the frame is shown. `useLayoutEffect` runs synchronously after the commit and before paint, so it can measure and adjust layout without a flicker; in React Native's New Architecture this works because layout is synchronous.

### Q42. Hooks: What belongs in the dependency array?

Every reactive value the effect reads: props, state and values derived from them. Do not lie to the linter; restructure the code (updater functions, moving functions inside the effect, `useEffectEvent`) instead.

### Q43. Hooks: Why does my effect run twice in development?

If the app is wrapped in `<StrictMode>`, React mounts, unmounts and remounts components once in development to expose missing cleanups. Production runs it once. Fix the cleanup, do not add flags.

### Q44. Hooks: When do you not need an effect?

When you can compute a value during render (derived state), when the logic belongs in an event handler (a submit), or when you are syncing two pieces of React state. Effects are for synchronising with external systems.

### Q45. Hooks: How do you avoid race conditions when fetching in an effect?

Abort or ignore the old request in the cleanup (`AbortController` or an `ignore` flag), so a slow earlier response cannot overwrite a later one. Better still, use TanStack Query.

### Q46. Hooks: What is `useEffectEvent`?

A React 19.2 hook that wraps a function so it always sees the latest props and state but is not a dependency. Use it for logic called from an effect that should not re-trigger the effect, such as logging or a callback prop.

### Q47. Hooks: `useRef` or `useState`?

`useState` for values that affect rendering; `useRef` for mutable values that must survive renders without causing them, such as timer IDs, the latest callback or a native view handle.

### Q48. Hooks: What changed about refs in React 19?

Function components receive `ref` as a normal prop, so `forwardRef` is no longer needed, and ref callbacks can return a cleanup function.

### Q49. Hooks: Why can context cause performance problems?

Every component that reads a context re-renders when its value changes, and an inline object value changes on every provider render. Split contexts by update frequency, memoize values, or use a store with selectors.

### Q50. Hooks: `memo`, `useMemo`, `useCallback`?

`memo` skips re-rendering a component when props are shallow-equal; `useMemo` caches a computed value; `useCallback` caches a function identity. The last two matter mostly for memoized children and effect dependencies.

### Q51. Hooks: What does the React Compiler do?

It analyses components and hooks at build time and inserts memoization automatically, so most manual `memo`, `useMemo` and `useCallback` become unnecessary. It assumes code follows the rules of React; code that breaks them is skipped.

### Q52. Hooks: How do you enable the React Compiler in an Expo app?

Set `experiments.reactCompiler` to `true` in the app config; since SDK 54 the Babel plugin is configured automatically. In a bare app you add `babel-plugin-react-compiler` to the Babel config.

### Q53. Hooks: Why must hooks be called in the same order?

React stores hook state in a list on the fiber and matches calls by position. A hook inside a condition or loop shifts every later hook, so React throws or gives a hook the wrong state.

### Q54. Hooks: Do two components using the same custom hook share state?

No. A custom hook shares logic; each call gets its own state. Sharing state needs context, a store or lifting state up.

### Q55. Hooks: `useTransition` vs `useDeferredValue`?

`useTransition` marks a state update as non-urgent so urgent updates (typing) stay responsive and you get an `isPending` flag. `useDeferredValue` gives a lagging copy of a value for the expensive part of the UI when you do not own the update.

### Q56. Hooks: What does `use` do?

It reads a promise (suspending until it resolves) or a context. Unlike other hooks it can be called conditionally.

### Q57. Hooks: What are `useActionState` and `useOptimistic`?

`useActionState` manages the state, pending flag and result of an async action such as a form submission. `useOptimistic` shows a temporary optimistic value while an action runs; when the action ends it falls back to the real state, so a failed action undoes itself.

### Q58. Hooks: What is `<Activity>`?

A React 19.2 component that hides a subtree while keeping its state, deferring its updates and unmounting its effects, then restores it. Useful for tabs or screens you want to pre-render or keep warm.

### Q59. React: What do error boundaries catch, and what do they miss?

They catch errors thrown during rendering, in lifecycle methods and constructors of their children, and show a fallback. They do not catch errors in event handlers, ordinary async code or the boundary itself; errors from `useTransition` and `useActionState` actions do reach them. They are still class components, usually via `react-error-boundary`.

### Q60. React: Controlled or uncontrolled inputs?

Controlled inputs keep the value in React state and re-render on every keystroke; uncontrolled inputs keep it in the native view and read it on submit. Forms libraries such as react-hook-form minimise re-renders by default.

### Q61. React: Compound components, render props or HOCs?

Compound components (a `Tabs` with `Tabs.Tab` children sharing context) for flexible component APIs; custom hooks instead of render props and HOCs for sharing logic in modern code. HOCs remain in some libraries and legacy code.

### Q62. Architecture: Which threads does a React Native app use?

The JS thread runs React and your code; the UI (main) thread owns native views, touch handling and the mount phase; the commit with Yoga layout runs by default on the JS thread too; networking, image decoding and native modules use background threads.

### Q63. Architecture: What was wrong with the legacy bridge?

All communication was asynchronous, batched and JSON-serialised, so calls were slow, synchronous layout and measurement were impossible, every native module was initialised at startup, and there was no type safety between JavaScript and native.

### Q64. Architecture: What are the parts of the New Architecture?

JSI for direct JavaScript to C++ calls, Fabric as the renderer, TurboModules for native modules, Codegen for typed interfaces, and bridgeless mode for initialisation without the bridge. It is the only architecture since 0.82.

### Q65. Architecture: What is JSI?

The JavaScript Interface, a C++ API that lets native code install host objects and functions into the JavaScript runtime. JavaScript calls them synchronously, with no serialisation, and it is engine-agnostic.

### Q66. Architecture: What does Hermes do differently?

It compiles JavaScript to bytecode at build time, so the app skips parsing and compiling on device and starts faster, with lower memory use. Hermes V1 has been the default engine since React Native 0.84.

### Q67. Architecture: Describe render, commit and mount in Fabric.

Render: React runs components on the JS thread and Fabric creates shadow nodes in C++. Commit: the new immutable shadow tree is laid out with Yoga and promoted as the next tree, by default still on the JS thread. Mount: the diff is applied to native views on the UI thread.

### Q68. Architecture: Why is Fabric's shadow tree immutable?

Each commit produces a new tree that shares unchanged nodes with the old one. Immutable trees can be read safely from several threads and support concurrent rendering, where React may prepare a tree that is never committed.

### Q69. Architecture: What is view flattening?

Fabric removes layout-only views (a `View` with no visual effect or events) from the native hierarchy, so the native tree is shallower than the React tree, which saves memory and layout time.

### Q70. Architecture: What is Yoga?

A cross-platform Flexbox layout engine in C++. Fabric runs it during commit to compute every node's frame, the same on iOS and Android.

### Q71. Architecture: What does lazy loading of TurboModules give you?

A module is created the first time JavaScript accesses it, not at startup, which improves startup time for apps with many native modules.

### Q72. Architecture: What does Codegen do?

At build time it reads TypeScript (or Flow) specs for TurboModules and Fabric components and generates C++ glue and native interfaces, so type mismatches between JavaScript and native fail the build instead of crashing at runtime.

### Q73. Architecture: What is the interop layer?

A compatibility layer that lets many legacy native modules and view managers run on the New Architecture without rewriting. It is still on by default (0.88 added an opt-out), but libraries should support the New Architecture natively.

### Q74. Architecture: What is bridgeless mode?

The runtime initialises and runs without creating the legacy bridge at all, with everything going through JSI. It is always on in recent versions, and many `RCTBridge` APIs were removed in 0.89.

### Q75. Architecture: How does the New Architecture event loop resemble the web's?

Each task (an event, a timer) runs, then microtasks are drained, then React's updates are rendered and painted. That ordering is why `useLayoutEffect` and synchronous measurement behave predictably.

### Q76. Architecture: What changed about events in React Native 0.88?

W3C-style event dispatching is the default: an `EventTarget` model with capture and bubble phases, closer to the DOM.

### Q77. Architecture: What are the DOM-like node APIs from 0.82?

Native refs expose methods and properties such as `getBoundingClientRect`, `parentNode` and `children`, alongside the older `measure` APIs, so layout reading looks like the web.

### Q78. Architecture: What does Metro do?

It resolves modules, transforms each file with Babel, and serialises them into a bundle with source maps. In development it serves the bundle and powers Fast Refresh; in release the bundle is compiled to Hermes bytecode.

### Q79. Architecture: When does Fast Refresh lose state?

`useState` and `useRef` keep their values as long as hook order and arguments do not change. Class components always remount, editing a file that exports non-component values re-runs its importers, editing a module imported outside the React tree forces a full reload, and `// @refresh reset` forces a remount.

### Q80. UI: `Pressable` or `TouchableOpacity`?

`Pressable` is the modern, flexible primitive with press states, hit slop and Android ripple. The `Touchable*` components still work but are legacy.

### Q81. UI: What is the text rule?

All text must be inside `<Text>`; a raw string inside a `View` logs an error in development and draws nothing in release (it threw before 0.89). Text styles inherit only through nested `<Text>`, not from `View`.

### Q82. UI: Which Flexbox defaults differ from the web?

`flexDirection` is `column`, `flexShrink` is 0, `alignContent` is `flex-start`, and `flex` takes a single number. Everything uses `position: 'relative'` by default.

### Q83. UI: Why use `StyleSheet.create`?

It type-checks styles, gives a stable object reference that avoids re-creating style objects every render, and keeps styles in one place. At runtime it just returns the object (frozen in development); the old numeric IDs are gone.

### Q84. UI: How do shadows differ between platforms?

Historically iOS used `shadowColor`, `shadowOffset`, `shadowOpacity` and `shadowRadius`, and Android used `elevation`. With the New Architecture, the cross-platform `boxShadow` style prop is available.

### Q85. UI: How do you write platform-specific code?

`Platform.OS` and `Platform.select` for small differences, and `.ios.tsx` and `.android.tsx` files that Metro picks per platform for larger ones.

### Q86. UI: How do you handle safe areas?

`react-native-safe-area-context`: `SafeAreaView` from that library or `useSafeAreaInsets` for precise padding. The core `SafeAreaView` is iOS-only, limited and deprecated in recent versions.

### Q87. Lists: How does `FlatList` virtualisation work?

It renders a window of items around the viewport (`windowSize` screens), mounts new items in batches as you scroll, and replaces far-away items with blank space. It unmounts rather than recycles.

### Q88. Lists: Which `FlatList` props matter most for performance?

Stable `keyExtractor`, memoized `renderItem` rows, `getItemLayout` for fixed heights, tuned `windowSize`, `initialNumToRender` and `maxToRenderPerBatch`, and no inline objects passed to rows.

### Q89. Lists: What does `getItemLayout` buy you?

It tells the list each item's size and offset without measuring, so it can skip measurement, jump with `scrollToIndex` and render the right window immediately. Only possible with known item sizes.

### Q90. Lists: FlatList or FlashList?

FlashList recycles item views like `UICollectionView`, so long and complex lists scroll with fewer blank areas and less memory. Version 2 targets the New Architecture and no longer needs size estimates. Use FlatList for simple, short lists.

### Q91. Lists: `ScrollView` or `FlatList`?

`ScrollView` renders all children at once, fine for short content. Long or unbounded data needs a virtualised list.

### Q92. UI: How do you handle the keyboard?

`KeyboardAvoidingView` for simple cases, and `react-native-keyboard-controller` for precise, animated, cross-platform handling. It also replaces `InputAccessoryView`, deprecated in 0.88.

### Q93. UI: What replaced `blurOnSubmit`?

`submitBehavior` on `TextInput` (`'submit'`, `'blurAndSubmit'` or `'newline'`). `blurOnSubmit` was removed in 0.89.

### Q94. UI: How do you handle images efficiently?

Request images at the displayed size from the server or CDN, use a caching image component such as `expo-image`, prefetch above-the-fold images, and avoid decoding huge bitmaps into small views.

### Q95. Navigation: Native stack or JS stack?

The native stack uses `react-native-screens` to render screens in `UINavigationController` and Android fragments, giving native transitions and better memory use. The JS stack allows fully custom transitions at the cost of more JavaScript work and a look that only approximates the platform.

### Q96. Navigation: What happens to a screen when you push another on top?

It stays mounted, like in UIKit. Use `useFocusEffect` or focus listeners for "screen became visible" logic, not mount effects.

### Q97. Navigation: How do you type navigation params?

Declare a param list type (`type RootStackParamList = { Profile: { userId: string } }`) and use it with the navigator and hooks, or use React Navigation 7's static API or Expo Router's typed routes, which infer types from the configuration.

### Q98. Navigation: What does Expo Router add?

File-based routing on top of React Navigation: files in `app/` are routes, `_layout` files define navigators, every screen has a URL, and deep links work automatically.

### Q99. Navigation: How do you implement an auth flow?

Render different screens based on auth state (conditional screens or protected routes), so signed-out users cannot reach protected screens and back navigation cannot return to the login screen. Do not navigate imperatively after login.

### Q100. Navigation: How do deep links work?

Universal links and app links (or a custom scheme) open the app with a URL; a linking configuration (or Expo Router's file routes) maps the URL to a screen and params. Validate every parameter before using it.

### Q101. State: What kinds of state are there?

Local UI state, shared UI state, global client state, server cache, form state, navigation and URL state, and persisted state. Each has a different best tool.

### Q102. State: When does Context plus `useReducer` stop scaling?

When many components read a frequently changing value, because every consumer re-renders. Split contexts, or move to a store with selector subscriptions.

### Q103. State: What does Redux Toolkit add over plain Redux?

`createSlice` with Immer for immutable updates written as mutations, `configureStore` with good defaults, thunks and listener middleware, RTK Query for server data, and far less boilerplate.

### Q104. State: Why are selectors and memoized selectors important?

A component subscribes to the result of its selector and re-renders only when it changes. A selector that returns a new object every time re-renders always, so derive with memoized selectors or compare shallowly.

### Q105. State: Why is Zustand popular?

A tiny store with a hook API, selector-based subscriptions, no provider needed, access outside React, and middleware for persistence, Immer and devtools.

### Q106. State: What is Jotai's model?

Atoms: small units of state that compose into derived and async atoms. Components subscribe to exactly the atoms they read, similar to Riverpod providers.

### Q107. State: How does MobX differ?

It uses observable objects and automatic dependency tracking: `observer` components re-render when observables they read change, like SwiftUI Observation. Updates are mutations inside actions, not new objects.

### Q108. State: `staleTime` vs `gcTime` in TanStack Query?

`staleTime` is how long data is considered fresh, so no background refetch happens; `gcTime` is how long unused data stays in the cache after its last observer unmounts. Defaults are 0 and 5 minutes.

### Q109. State: How do you make TanStack Query refetch on app focus and reconnect in React Native?

Wire `focusManager` to `AppState` changes and `onlineManager` to a network listener such as NetInfo, because there are no browser focus and online events.

### Q110. State: How do you do an optimistic update with rollback?

Cancel in-flight queries for the key, snapshot the current cache, write the optimistic value, and in `onError` roll back; invalidate on settle. If other changes can overlap, undo only the failed change, because restoring the whole snapshot wipes them. Or use `useOptimistic` for local UI.

### Q111. Data: How do you refresh an expired token when five requests fail at once?

Single-flight refresh: the first 401 starts one refresh promise, the others await the same promise, then all retry once with the new token. Sign out only when the server rejects the refresh token (400 or 401), never on a timeout, 5xx or offline.

### Q112. Data: How do you reconnect a WebSocket?

Exponential backoff with jitter and a cap, reset after a stable connection, pause while the app is in the background, resume on foreground and network changes, and resubscribe and catch up on missed messages after reconnecting.

### Q113. Data: AsyncStorage, MMKV or secure storage?

AsyncStorage is a simple async key-value store; MMKV is a fast synchronous key-value store (through JSI) for preferences and caches; secrets such as tokens go into the Keychain or Keystore through `expo-secure-store` or a similar library.

### Q114. Data: Which databases do you use for offline data?

SQLite through `expo-sqlite` or `op-sqlite`, often with Drizzle for typed queries, or WatermelonDB for reactive, lazy-loaded models on SQLite.

### Q115. Data: What is the outbox pattern?

Writes are stored locally in an outbox table and applied to the UI immediately; a sync worker sends them in order, retries with the same idempotency key, and removes each one on success. It makes offline writes safe.

### Q116. Data: How do you resolve sync conflicts?

Pick per entity: last write wins with server timestamps for low-value fields, field-level merges, server-authoritative rejections the client must reconcile, or CRDTs for collaborative data. Version every record.

### Q117. Native: What are the steps to write a Turbo Native Module?

Write a TypeScript spec, configure Codegen in `package.json`, run Codegen, implement the generated interface in Objective-C++ (a thin adapter around a Swift class) and in Kotlin, register the module, and call it from JavaScript through the spec's default export.

### Q118. Native: Synchronous or asynchronous native methods?

Synchronous methods return directly over JSI and are great for cheap reads; anything slow (I/O, network, heavy compute) should be asynchronous and return a promise, or it blocks the JS thread.

### Q119. Native: Which thread does native module code run on?

Synchronous methods run on the JS thread, the caller. Asynchronous ones run by default on one background queue (iOS) or thread (Android) shared by all modules, so dispatch long work to your own and UI work to the main thread.

### Q120. Native: What is a Fabric native component?

A native view exposed to React with a TypeScript spec for props, events and commands; Codegen generates the glue, and Yoga lays it out like any view. Used for maps, video, or wrapping a SwiftUI or Compose view.

### Q121. Native: Expo Modules API, TurboModules or Nitro?

The Expo Modules API gives ergonomic Swift and Kotlin definitions, works in any app with Expo installed and handles config. TurboModules are the core, Codegen-based option. Nitro Modules generate fast JSI bindings from TypeScript with an emphasis on performance; choose by team familiarity and performance needs.

### Q122. Native: What is brownfield React Native?

Embedding React Native screens in an existing native iOS or Android app: a React Native host renders selected flows while native code owns the rest, with a typed contract between them.

### Q123. Native: How do you react to the app going to the background?

`AppState.addEventListener('change', ...)`, or the `useAppState()` hook added in React Native 0.89. Pause work, flush analytics and save drafts on `background`.

### Q124. Expo: Expo Go or a development build?

Expo Go is a fixed app for trying things; it cannot include your own native code. A development build is your app with `expo-dev-client`, so any native library works, and it is what real projects use.

### Q125. Expo: What is Continuous Native Generation?

The `ios/` and `android/` folders are generated from app config and config plugins with `npx expo prebuild`, rather than edited and committed by hand. Upgrades regenerate them instead of merging.

### Q126. Expo: What is a config plugin?

A function that modifies the native project during prebuild, for example adding an entitlement, a permission string or a Gradle setting. It keeps native configuration as reviewable code.

### Q127. Expo: When would you choose bare React Native?

Brownfield apps, heavily customised native projects owned by native teams, or organisational constraints. Even then you can use Expo modules and tooling.

### Q128. Expo: What does EAS provide?

Build (cloud builds and signing), Submit (store uploads), and Update (OTA updates with channels, runtime versions and rollbacks). All optional; the Expo SDK works without them.

### Q129. Animation: What does `useNativeDriver: true` do, and what are its limits?

It sends the animation description to the UI thread once, so frames run without the JS thread. Historically only non-layout props (transform, opacity) worked; with the shared animation backend on by default in 0.89, layout props such as width, height and margin can be animated natively too.

### Q130. Animation: What is a Reanimated shared value?

A value that lives on the UI runtime and can be read and written from both JavaScript and worklets; animated styles that read it update every frame on the UI thread without React renders.

### Q131. Animation: What is a worklet?

A JavaScript function marked to run on another runtime, usually the UI thread, with captured values copied over. In Reanimated 4 the worklet machinery lives in `react-native-worklets`.

### Q132. Animation: How do you call JavaScript from a worklet?

Schedule the call onto the React Native JS runtime, with `scheduleOnRN` from `react-native-worklets` in Reanimated 4 (earlier versions used `runOnJS`). You cannot call JS-thread functions directly from the UI thread.

### Q133. Animation: Why use Gesture Handler?

It recognises gestures natively on the UI thread with declarative composition (simultaneous, exclusive, race), and pairs with Reanimated so drag and swipe interactions never wait for the JS thread.

### Q134. Animation: What does Reanimated 4's CSS-style API offer?

Declarative animations and transitions defined like CSS (`transitionProperty`, `animationName` with keyframes) on animated components, for state-driven animations without writing shared values.

### Q135. Animation: When do you reach for Skia?

Custom drawing: charts, shaders, complex vector graphics and effects. React Native Skia draws on a GPU-backed canvas and can be driven by Reanimated values.

### Q136. Concurrency: How do you keep heavy work off the JS thread?

Move it to native code with its own threads, run it in a worklet runtime, or split it into chunks scheduled with `setTimeout` or `requestIdleCallback` so the thread can handle events between chunks.

### Q137. Concurrency: What about `InteractionManager`?

It deferred work until animations finished. It was deprecated, became a stub and was removed in 0.87; use `requestIdleCallback`, chunking, worklets or native threads, and measure.

### Q138. Concurrency: Debounce or throttle?

Debounce waits until input stops (search as you type); throttle runs at most once per interval (scroll position, location updates).

### Q139. Concurrency: How do you avoid duplicate requests?

Keep a map of in-flight promises by key and return the existing one, or let TanStack Query deduplicate by query key.

### Q140. Concurrency: Can JavaScript in React Native have data races?

Not on JavaScript objects within one runtime, because it is single-threaded. It can have logical races between async operations, and real data races in native code or shared memory accessed from worklet runtimes.

### Q141. Concurrency: How do background tasks work?

Through the OS schedulers, `BGTaskScheduler` on iOS and WorkManager on Android, wrapped by `expo-background-task`. The OS decides when they run, with minimum intervals and short time limits, so design for "maybe later".

### Q142. Patterns: What is MVVM in React Native?

A custom hook acts as the view model: it owns state, effects and actions and returns a plain view state, and the component only renders. It makes logic testable with `renderHook`.

### Q143. Patterns: How does clean architecture look in a React Native app?

Screens and hooks (presentation) call use cases (domain), which depend on repository interfaces implemented in a data layer with the API and storage. Dependencies point inward, so the domain is plain TypeScript.

### Q144. Patterns: How do you do dependency injection in React?

Context for runtime dependencies (API client, analytics, storage) provided at the root with test doubles in tests, plus factory functions and module boundaries. No container is required.

### Q145. Patterns: When is a state machine worth it?

For flows with many states and rules (checkout, a call, onboarding, media playback). A discriminated union with a reducer is often enough; XState adds visualisation, guards and actors for complex cases.

### Q146. Performance: How do you find unnecessary re-renders?

React DevTools Profiler and its "highlight updates" option, then fix the cause: state placed too high, unstable props, wide context values. Confirm with the profiler after the fix.

### Q147. Performance: JS frame rate vs UI frame rate?

JS frame drops mean the JS thread is busy (rendering, handlers), so interactions feel delayed while native scrolling continues. UI frame drops mean native work (layout, drawing, images) is too slow. Diagnose each with the right tool.

### Q148. Performance: How do you improve startup time?

Measure first; then defer non-critical work and modules (lazy imports, inline requires), keep the bundle small, avoid synchronous storage reads of large data at launch, render a light first screen, and audit native SDK initialisation.

### Q149. Performance: What are common memory leaks?

Listeners, subscriptions, timers and intervals without cleanup, caches without limits, large images held in state, and closures keeping big objects alive. Find them with heap snapshots in React Native DevTools and native memory tools.

### Q150. Performance: Why remove `console.log` in release?

Logging costs time on the JS thread and can leak data. Strip it at build time with a Babel plugin, and keep a structured logger for what you need.

### Q151. Performance: Which tools do you use to debug and profile?

React Native DevTools (console, sources, memory, React components and profiler, Performance panel with a Frames track in 0.89), Xcode Instruments and Android Studio's profiler or Perfetto for native, and production monitoring.

### Q152. Testing: How is Jest configured for React Native today?

With the `@react-native/jest-preset` package (moved out of `react-native` in 0.85), plus mocks for native modules and `jest.useFakeTimers()` for time-based code.

### Q153. Testing: Which query should you prefer in React Native Testing Library?

Queries that match how users find things: `getByRole` with a name, then `getByLabelText` and `getByText`. `getByTestId` is the last resort.

### Q154. Testing: How do you mock a native module?

`jest.mock` the module or its JavaScript wrapper with a fake implementation, use the mocks some libraries ship, and keep the mock typed against the spec.

### Q155. Testing: Detox or Maestro?

Detox is gray-box: it synchronises with the app's JS thread, network and animations, which reduces flakiness, and tests are written in JavaScript. Maestro is black-box with YAML flows, very fast to write, and works with any app.

### Q156. Testing: Are snapshot tests worth it?

Small, focused snapshots of design-system components can catch regressions; large screen snapshots get approved without reading. Prefer behaviour assertions and visual regression tools for UI.

### Q157. Release: Are `EXPO_PUBLIC_` environment variables secret?

No. They are inlined into the JavaScript bundle at build time, so anyone can read them. Only put public values there.

### Q158. Release: How does Android signing work with Google Play?

You sign uploads with an upload key; Google Play App Signing holds the app signing key and re-signs distributed builds. Losing the upload key is recoverable; losing a self-managed app signing key is not.

### Q159. Release: What can an OTA update change?

JavaScript and assets only. Native code, native dependencies, permissions and the React Native version need a store build.

### Q160. Release: What is a runtime version?

A label stored in both the binary and each update, so an update only reaches binaries with compatible native code. Computing it from a fingerprint of the native project prevents human error.

### Q161. Release: What replaced App Center CodePush?

App Center was retired on 31 March 2025. Teams moved to EAS Update, a self-hosted server, or other commercial OTA services. Microsoft's original CodePush client never supported the New Architecture, so a CodePush-style server needs a maintained client.

### Q162. Release: What do store rules say about OTA?

Downloading interpreted code is allowed as long as it does not change the app's primary purpose or add features in a way that bypasses review. Use OTA for fixes and small improvements, not new products.

### Q163. Release: How do you roll out safely?

Phased store releases, staged OTA rollouts with crash and error thresholds, feature flags and kill switches for risky features, and a rollback that is one command.

### Q164. Release: How do you get readable crash reports?

Upload JavaScript source maps for every build and every OTA update, and native debug symbols (dSYMs, ProGuard or R8 mappings), to the crash reporter, tagged with release and update IDs.

### Q165. Security: Does Hermes bytecode hide secrets?

No. Bytecode can be disassembled and strings are readable. Keep secrets server-side and give the app short-lived, scoped tokens.

### Q166. Security: Should you pin certificates?

By default no: rely on standard TLS. A wrong pin bricks networking until a store update ships, and certificate authorities are changing their keys. If a rule or contract demands it, pin public keys you control plus a backup, with an expiry and a rotation plan.

### Q167. Security: How do you protect high-value APIs from tampered apps?

App Attest on iOS and Play Integrity on Android, verified by your server, plus server-side rate limiting. Root and jailbreak detection is only a signal.

### Q168. Accessibility: Which props matter most?

`accessible`, `accessibilityLabel`, `accessibilityRole` (or `role`), `accessibilityState`, `accessibilityHint`, and `aria-*` equivalents; plus supporting font scaling and minimum touch targets.

### Q169. Accessibility: How do you test it?

Role and label queries in component tests, the platform accessibility inspectors, and manual runs with VoiceOver and TalkBack at the largest font sizes.

### Q170. Observability: What do you monitor after release?

Crash-free sessions and users, ANRs and hangs, JS errors and unhandled rejections, startup time, slow and frozen frames, API error rates, and adoption of each store build and OTA update.

### Q171. System design: What do you do in the first five minutes?

Clarify users, core flows, scale, platforms, offline needs and constraints; agree the scope out loud; then sketch the high-level architecture before details.

### Q172. System design: What is React Native specific in a design answer?

What runs in JavaScript vs native, which thread does per-frame work, which native modules or SDKs are needed, how OTA updates and runtime versions fit the release plan, and bundle and startup cost.

### Q173. System design: How do you design message sending in a chat app?

Optimistic insert with a client ID, persist to a local outbox, send over the socket with acknowledgements and idempotency, reconcile with the server ID and order, and retry or mark failed.

### Q174. System design: How do you design a feed?

Cursor-based pagination, FlashList with recycled rows, a query cache such as TanStack Query (not normalised, so update a post wherever it appears), image sizing and prefetching, and a persisted first page for instant start.

### Q175. System design: How do you show a smoothly moving driver on a map?

Receive positions over a socket, then interpolate between them on the UI thread with the map SDK's marker animation or Reanimated, never a React render per frame.

### Q176. System design: What changes for a payments app?

Native payment SDKs and Apple Pay or Google Pay through native modules, an idempotency key per payment that every retry reuses, an unknown outcome shown as pending and checked with the server, no secrets in the bundle, strict OTA policy for payment flows, and server-side verification of every result.

## Recap

- Lead each answer with one clear sentence, then the mechanism, then a trade-off, then pause.
- JavaScript: references and `===`, closures and `this`, microtasks before tasks, promises with explicit cancellation via `AbortController`.
- React: re-render on own state, context or parent; state is an immutable snapshot; keys define identity; effects synchronise with the outside world and must clean up.
- React 19 and the React Compiler: `ref` as a prop, Actions, `use`, `useEffectEvent`, `<Activity>`, automatic memoization.
- Architecture: JSI, Fabric (render, commit, mount), TurboModules, Codegen, bridgeless, Hermes V1; New Architecture only since 0.82.
- Threads: JS thread for React, UI thread for views and per-frame work, native threads for heavy work.
- Server state in TanStack Query, a small client store, secrets in secure storage, offline writes through an outbox.
- OTA updates ship JavaScript and assets only, guarded by runtime versions, staged rollouts and rollback; App Center is gone.
- Know the numbers: React Native 0.89 and React 19.3, Expo SDK 58 and 59, 16.67 and 8.33 ms frames, FlatList and TanStack Query defaults.
