---
title: Memoisation & the React Compiler
summary: Why React re-renders whole subtrees by default, how memo, useMemo and useCallback let it skip work through referential equality, when manual memoisation helps or hurts, and what React Compiler 1.0 does automatically and how to enable it in React Native and Expo.
level: advanced
tags: [react, memo, usememo, usecallback, react-compiler, performance, react-native, expo]
---

## Overview

React's default is simple and safe: when a component re-renders, **all of its children re-render too**, recursively, unless React can prove a child's inputs are unchanged. Rendering means calling the component function and reconciling the result, not touching native views; Fabric only mounts what actually differs. Most of the time this is cheap. On a phone, in a long list, a chat screen or a dashboard with charts, it is often the difference between 60 frames per second and visible jank on the JS thread.

**Memoisation** is how you let React skip work:

- `memo(Component)` skips re-rendering a component when its props are shallowly equal to last time.
- `useMemo(compute, deps)` caches a computed value between renders until a dependency changes.
- `useCallback(fn, deps)` caches a function identity between renders until a dependency changes.

All three rely on **referential equality**. In JavaScript `{}` is not equal to `{}`, and a function created in a render is a new function every render. If a parent passes a fresh object or callback to a memoised child, the memo never hits. That is why the three tools travel together and why getting them right by hand is tedious and error prone.

The **React Compiler**, stable since version 1.0 in October 2025, does this automatically at build time. It analyses components and hooks, and inserts fine-grained caching for values, callbacks and JSX, including in places manual memoisation cannot reach (after an early return, for example). It works with React and React Native, and new Expo projects have it switched on since SDK 54.

Interviewers ask about this area at every level. Juniors get "what is the difference between `useMemo` and `useCallback`?". Seniors get "when does memoisation make things slower?", "why does `memo` not work with `children`?", "what does the React Compiler actually emit, and what breaks it?", and "would you remove all `useMemo` calls after adopting the compiler?".

> [!NOTE]
> **Coming from Flutter or iOS:** in Flutter, a `const` widget is skipped during rebuild because the framework sees the identical instance, and `shouldRebuild`-style checks exist on some delegates. React's equivalent of "identical instance" is the same element object, and `memo` is an opt-in equality check on props. SwiftUI compares a view's stored properties to decide whether to call `body` again, which is closer to what `memo` does, except SwiftUI does it by default and React does not (until the compiler).

## How it works under the hood

### When React re-renders a component

A component re-renders when:

1. Its own state changes (a `useState` or `useReducer` setter with a new value).
2. A context it reads changes.
3. Its parent re-renders and React cannot bail out of it.

Point 3 is the one memoisation targets. During reconciliation, React compares the new element for a child with the old fiber. It can **bail out** (skip calling the component) if:

- The element is the **same object** as last time (the parent reused it), and the child has no pending state or context updates. This happens naturally with `children` passed from further up, and it is exactly what the compiler exploits by caching JSX.
- The component is wrapped in `memo` and every prop is `Object.is` equal to the previous prop (or a custom `arePropsEqual` returns `true`), and there is no pending state or context update.

Otherwise React calls the function again, even if the output turns out identical.

### What `memo`, `useMemo` and `useCallback` store

- `memo(Component)` wraps the component in a special type. React keeps the previous props on the fiber and compares each key with `Object.is`. Missing or added keys count as a change.
- `useMemo(compute, deps)` stores `[value, deps]` in the component's hook slot. On each render React compares each dependency with the previous one using `Object.is`. If all are equal it returns the cached value without calling `compute`; otherwise it calls `compute` and stores the new pair.
- `useCallback(fn, deps)` is literally `useMemo(() => fn, deps)`: it caches the function object, it does not call it.

Note what is **not** guaranteed: the React docs describe `useMemo` as a performance optimisation, not a semantic guarantee. React may discard the cache in some situations (for example, a component that suspends during its first mount throws away its partial state). Never rely on `useMemo` to keep an object alive for correctness, such as a subscription you must not recreate; use a ref or state for that.

### Referential equality in one table

| Expression in render | Same reference next render? |
| --- | --- |
| `42`, `'dark'`, `true`, `null` | Yes, primitives compare by value |
| `{ padding: 8 }` | No, new object |
| `[a, b]` | No, new array |
| `() => setOpen(true)` | No, new function |
| `styles.row` from `StyleSheet.create` at module level | Yes, module constant |
| `useState` setter, `useReducer` dispatch | Yes, stable for the component's lifetime |
| `useRef()` object | Yes |
| `useMemo(() => ({ padding }), [padding])` | Yes, until `padding` changes |

### Composition first: the "same element" bailout

Before reaching for `memo`, restructure. When a component owns fast-changing state, move that state into a small component and pass the expensive part as `children`. The `children` elements are created by the **outer** component, so when the inner component re-renders, the `children` prop is the same object and React skips it without any memoisation.

```mermaid
flowchart TD
  A["Screen renders once"] --> B["CollapsingHeader owns scroll state"]
  A --> C["ExpensiveFeed element created by Screen"]
  B --> D["children prop: same object each time"]
  D --> E["React bails out of ExpensiveFeed"]
```

### What the React Compiler does

The compiler is a Babel plugin (`babel-plugin-react-compiler`). For each function it recognises as a component or hook, it:

1. Builds its own intermediate representation of the function and analyses data flow: which values depend on which props, state and context.
2. Groups computations into **reactive scopes**: a set of values that change together, for example an object and the JSX that uses it.
3. Emits code that stores each scope's inputs and outputs in a per-component cache array, obtained from `c` in `react/compiler-runtime`. On each render it compares the inputs and reuses the outputs when they are unchanged.

A simplified view of the output:

```javascript
// Source
function Greeting({ name }) {
  return <Text style={styles.title}>Hello {name}</Text>;
}

// Roughly what the compiler emits (simplified)
import { c as _c } from 'react/compiler-runtime';

function Greeting(t0) {
  const $ = _c(2);                // a cache with 2 slots, stored on the fiber
  const { name } = t0;
  let t1;
  if ($[0] !== name) {            // input changed?
    t1 = <Text style={styles.title}>Hello {name}</Text>;
    $[0] = name;
    $[1] = t1;                    // remember the element
  } else {
    t1 = $[1];                    // same element object as last render
  }
  return t1;
}
```

Because the returned **element** is the same object when `name` is unchanged, the parent of `Text` bails out of re-rendering it, which is the same mechanism as the `children` trick, applied everywhere. In effect every component behaves as if it were wrapped in `memo`, with correctly memoised props passed by its parents, without anyone writing `memo`, `useMemo` or `useCallback`.

Things the compiler can do that manual hooks cannot:

- Memoise **after an early return** or inside a condition, because it is not bound by the rules of hooks (it emits plain `if` checks, not hook calls).
- Memoise at finer granularity than a human would bother to, such as one JSX branch of a ternary.
- Track dependencies through optional chains and array indices (supported in 1.0).

### The contract: the Rules of React

The compiler assumes your code follows the **Rules of React**: components and hooks are pure during render (same inputs, same output, no side effects), props and state are treated as immutable, values passed to JSX or hooks are not mutated afterwards, refs are not read or written during render (except lazy initialisation), and hooks follow the rules of hooks.

When it detects code that breaks those rules, it **skips that component or hook** and leaves it uncompiled, rather than produce wrong code. Code it cannot see as breaking the rules is the real risk (a mutating method call on a prop, such as `items.sort()`, or an object that a library changes in place), because the compiler may cache something that later changes in place.

```mermaid
flowchart LR
  A["Component source"] --> B{"Follows the Rules of React?"}
  B -->|"yes"| C["Compiled with memo cache"]
  B -->|"detected violation"| D["Skipped, left as written"]
  B -->|"hidden mutation"| E["Compiled, may show stale UI"]
```

### Configuration options worth knowing

| Option | Values | Default | Use |
| --- | --- | --- | --- |
| `compilationMode` | `'infer'`, `'annotation'`, `'syntax'`, `'all'` | `'infer'` | `infer` compiles functions named like components (PascalCase) or hooks (`use` prefix) that create JSX or call hooks, plus anything marked `'use memo'`. `annotation` compiles only `'use memo'` functions, for gradual adoption. |
| `panicThreshold` | `'none'`, `'critical_errors'`, `'all_errors'` | `'none'` | `none` skips components it cannot compile and keeps building; the stricter values fail the build, useful in CI experiments. |
| `target` | `'17'`, `'18'`, `'19'` | React 19 | Older React needs `react-compiler-runtime` as a dependency. React Native 0.78 and later ship React 19, so RN apps rarely need it. |
| `gating` | a module and export name | off | Wraps compiled output in a runtime feature flag, so you can A/B test the compiler in production. |
| `logger` | an object with `logEvent` | none | Collect which components compiled or bailed out, for adoption dashboards. |

Two directives work per function regardless of mode: `'use no memo'` opts a function **out** (a temporary escape hatch while you fix the underlying issue), and `'use memo'` opts a function **in** under `annotation` mode.

### Enabling it in React Native and Expo

**Expo.** Since SDK 54, `babel-preset-expo` configures the Babel plugin automatically, and new projects are created with the compiler on. The switch lives in the app config:

```json
{
  "expo": {
    "experiments": {
      "reactCompiler": true
    }
  }
}
```

Options for the plugin can be passed through `babel-preset-expo`'s `react-compiler` option in `babel.config.js`, for example a `sources` function to limit compilation to certain folders during rollout. Since SDK 55 the compiler's lint rules come with `eslint-config-expo`.

**React Native Community CLI.** React Native uses Babel through Metro, so you follow the Babel instructions: install the plugin and put it **first** in the plugin list, because it needs the original source before other transforms run.

```bash
npm install -D babel-plugin-react-compiler@latest
```

```javascript
// babel.config.js
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    // Must run first so it analyses untransformed code.
    ['babel-plugin-react-compiler', { compilationMode: 'infer', panicThreshold: 'none' }],
    // ...other plugins. If you use Reanimated or worklets, their plugin stays last.
  ],
};
```

Restart Metro with a cleared cache (`npx react-native start --reset-cache` or `npx expo start --clear`) after changing Babel config, or old transformed files are served.

**Verifying.** In React DevTools (including the Components panel of React Native DevTools) compiled components show a "Memo" badge with a sparkle next to their name. You can also check that transformed modules import `react/compiler-runtime`.

### Lint rules

The compiler's diagnostics are also shipped as ESLint rules in `eslint-plugin-react-hooks`: the `recommended` flat config includes `rules-of-hooks`, `exhaustive-deps` and compiler-powered rules such as `purity`, `immutability`, `refs`, `set-state-in-render`, `set-state-in-effect`, `static-components`, `preserve-manual-memoization` and `incompatible-library`. The linter does not need the compiler to be installed, which makes it the cheapest first step: fix lint errors first, then enable the compiler.

## Code examples

### A list row that is worth memoising

`FlatList` re-renders visible rows when its parent re-renders unless rows are memoised and their props are stable. Without the compiler, this is the textbook case for all three tools.

```tsx
import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

type Contact = { id: string; name: string; company: string; favourite: boolean };

type RowProps = {
  contact: Contact;
  onToggleFavourite: (id: string) => void;   // must be stable for memo to hit
};

// memo: skip the row when contact and onToggleFavourite are the same references.
const ContactRow = memo(function ContactRow({ contact, onToggleFavourite }: RowProps) {
  return (
    <Pressable style={styles.row} onPress={() => onToggleFavourite(contact.id)}>
      <View style={styles.texts}>
        <Text style={styles.name}>{contact.name}</Text>
        <Text style={styles.company}>{contact.company}</Text>
      </View>
      <Text accessibilityLabel={contact.favourite ? 'Favourite' : 'Not favourite'}>
        {contact.favourite ? '★' : '☆'}
      </Text>
    </Pressable>
  );
});

export function ContactsScreen({ contacts }: { contacts: Contact[] }) {
  const [query, setQuery] = useState('');
  const [favourites, setFavourites] = useState<ReadonlySet<string>>(
    () => new Set(contacts.filter((c) => c.favourite).map((c) => c.id)),
  );

  // useMemo: filtering 5,000 contacts on every keystroke is real work,
  // and the result must keep its identity when nothing relevant changed.
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return contacts
      .filter((c) => q === '' || c.name.toLowerCase().includes(q))
      .map((c) => (favourites.has(c.id) === c.favourite ? c : { ...c, favourite: favourites.has(c.id) }));
  }, [contacts, query, favourites]);

  // useCallback: the updater form means no dependency on favourites,
  // so this function is created once and every row's memo can hit.
  const toggleFavourite = useCallback((id: string) => {
    setFavourites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // renderItem is also a prop of FlatList; keep it stable.
  const renderItem = useCallback(
    ({ item }: { item: Contact }) => <ContactRow contact={item} onToggleFavourite={toggleFavourite} />,
    [toggleFavourite],
  );

  return (
    <FlatList
      data={visible}
      keyExtractor={(c) => c.id}
      renderItem={renderItem}
      ListHeaderComponent={<SearchField value={query} onChange={setQuery} />}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', padding: 16 },
  texts: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600' },
  company: { fontSize: 13, opacity: 0.7 },
});

declare function SearchField(props: { value: string; onChange: (v: string) => void }): ReactNode;
```

Note the `map` that returns the **same contact object** when its favourite flag did not change. Without that, every row would get a new `contact` object after any toggle and every memo would miss. (Rows whose flag differs from the prop are still copied on each recalculation, so those few re-render.)

### The same screen with the React Compiler

With the compiler enabled, the screen is written plainly and gets equivalent (often finer) memoisation:

```tsx
import { useState } from 'react';
import { FlatList, Pressable, Text } from 'react-native';

export function ContactsScreen({ contacts }: { contacts: Contact[] }) {
  const [query, setQuery] = useState('');
  const [favourites, setFavourites] = useState<ReadonlySet<string>>(
    () => new Set(contacts.filter((c) => c.favourite).map((c) => c.id)),
  );

  const q = query.trim().toLowerCase();
  // Cached by the compiler: recomputed only when contacts, q or favourites change.
  const visible = contacts
    .filter((c) => q === '' || c.name.toLowerCase().includes(q))
    .map((c) => ({ ...c, favourite: favourites.has(c.id) }));

  // Cached by the compiler: setFavourites is stable, so this is created once.
  function toggleFavourite(id: string) {
    setFavourites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <FlatList
      data={visible}
      keyExtractor={(c) => c.id}
      renderItem={({ item }) => <ContactRow contact={item} onToggleFavourite={toggleFavourite} />}
      ListHeaderComponent={<SearchField value={query} onChange={setQuery} />}
    />
  );
}
```

The compiler does not change the algorithm: here `map` still creates new objects whenever `favourites` changes, so every row re-renders after a toggle. Granular identity preservation (returning the same object when nothing changed) is still a design decision. The compiler removes the boilerplate; it does not remove the need to think about data shape.

### Composition instead of memoisation

```tsx
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

// The stateful wrapper re-renders on every toggle...
function Collapsible({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <View>
      <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button">
        <Text>{title}</Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

// ...but the expensive chart element was created by OrderScreen,
// so it is the same object on each Collapsible render and React skips it.
export function OrderScreen({ orders }: { orders: Order[] }) {
  return (
    <Collapsible title="Revenue">
      <ExpensiveRevenueChart orders={orders} />
    </Collapsible>
  );
}

type Order = { id: string; total: number; createdAt: string };
declare function ExpensiveRevenueChart(props: { orders: Order[] }): ReactNode;
```

### Gradual compiler rollout with annotation mode

```tsx
// babel.config.js uses { compilationMode: 'annotation' } during the pilot.
import type { ReactNode } from 'react';

export function CheckoutSummary({ cart }: { cart: Cart }) {
  'use memo';                       // only annotated functions are compiled in this mode
  const subtotal = cart.lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  return <SummaryView subtotal={subtotal} currency={cart.currency} />;
}

export function LegacyMap({ markers }: { markers: Marker[] }) {
  'use no memo';                    // known problem: mutates markers for a native SDK; fix tracked in a ticket
  markers.sort((a, b) => a.priority - b.priority);
  return <NativeMapView markers={markers} />;
}

type Cart = { lines: { price: number; qty: number }[]; currency: string };
type Marker = { id: string; priority: number; lat: number; lng: number };
declare function SummaryView(props: { subtotal: number; currency: string }): ReactNode;
declare function NativeMapView(props: { markers: Marker[] }): ReactNode;
```

### Code that breaks the rules, and the fix

```tsx
// Bad: mutates a prop during render. Compiler 1.0 does not notice: it reports direct writes
// such as tags[0] = 'x', but compiles a mutating method call without a warning.
function TagListBad({ tags }: { tags: string[] }) {
  tags.sort();                                  // mutates the parent's array
  return <Text>{tags.join(', ')}</Text>;
}

// Good: derive a new array instead.
function TagList({ tags }: { tags: string[] }) {
  const sorted = tags.toSorted();               // ES2023 copy-then-sort; returns a new array
  return <Text>{sorted.join(', ')}</Text>;
}

// Skipped by the compiler and flagged by the refs lint rule: ref access during render.
function RenderCounterBad() {
  const renders = useRef(0);
  renders.current += 1;                         // side effect during render
  return <Text>{renders.current}</Text>;
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`useCallback` makes the function faster." It does not. The function body runs exactly as before. `useCallback` only keeps the same function **identity** across renders, which matters only if something compares it: a `memo` child, a dependency array, or a `FlatList` prop. A `useCallback` whose result is passed to a non-memoised component adds cost and buys nothing.

> [!TRAP]
> `memo` on a component that receives `children`. JSX children are new element objects every time the parent renders, so `children` is never equal and `memo` never hits. Either memoise the children element in the parent (`useMemo(() => <Rows />, [])`), restructure so the child receives data instead of elements, or rely on the compiler, which caches JSX.

> [!TRAP]
> Inline style objects and arrays: `<Row style={{ padding: 8 }} />` or `style={[styles.row, selected && styles.selected]}`. Each render creates a new object or array, so a memoised `Row` always re-renders. Use `StyleSheet.create` constants, memoise the array, or let the compiler cache it.

> [!WARNING]
> Missing dependencies in `useMemo` or `useCallback` create **stale closures**: the cached callback keeps reading the props and state from the render where it was created. This is a correctness bug, not a performance one. Keep `exhaustive-deps` as an error, and prefer updater functions (`setX(prev => ...)`) so callbacks need fewer dependencies.

> [!TRAP]
> "The compiler means I never think about performance again." It removes **unnecessary** re-renders. It does not make a necessary re-render cheap, fix an O(n squared) filter, virtualise a list, stop context from re-rendering all consumers, or move work off the JS thread. Profile after enabling it.

> [!WARNING]
> Mutation that the compiler cannot see. If a library hands you an object and mutates it in place later (some observable or form libraries, a native SDK wrapper), the compiler may keep a cached result computed from the old contents, and the UI shows stale data. The `incompatible-library` lint rule warns about known cases. Reanimated shared values are the React Native example: reading `.value` in render is not tracked, and assigning `.value` looks to the compiler like mutating a value returned by a hook, which is why Reanimated added `get()` and `set()` methods for compiler-friendly code.

> [!TRAP]
> Removing all existing `useMemo` and `useCallback` the day you enable the compiler. The compiler preserves existing manual memoisation and may rely on it for effect dependencies. The React team's guidance is to leave existing memoisation in place, or remove it carefully with tests, especially where a memoised value is an effect dependency.

> [!WARNING]
> Changing Babel config without clearing Metro's cache. Metro caches transformed files, so after adding the compiler you may still run uncompiled code and conclude "the compiler did nothing". Clear the cache, and check for the Memo badge in DevTools.

## Interview questions

### Q1. What is the difference between `memo`, `useMemo` and `useCallback`?

`memo` wraps a **component**: React skips re-rendering it when every prop is `Object.is` equal to last time and it has no pending state or context change. `useMemo` caches a **value** inside a component: it calls the function on the first render and again only when one of the dependencies changes. `useCallback` caches a **function** identity: it is exactly `useMemo(() => fn, deps)`, it does not call the function.

They are usually used together. `memo` on a child is useless if the parent passes it a new object or callback every render, so the parent uses `useMemo` and `useCallback` to keep those props stable. In a codebase with the React Compiler, all three are mostly unnecessary because the compiler inserts the equivalent caching automatically.

### Q2. Why does React re-render a child whose props did not change?

Because React's default is to re-render the whole subtree when a component renders. It does not compare props by default, for two reasons: comparing every prop of every component on every render costs time and memory too, and React cannot know whether a component reads something other than props, such as a mutable module variable. So React chooses correctness and simplicity, and lets you opt in to skipping with `memo`.

There is one bailout React does without `memo`: if the child's **element object** is identical to last time, as with `children` passed from a parent that did not re-render, and the child has no pending updates, React skips it. The React Compiler leans on exactly that by caching JSX elements.

### Q3. What does referential equality mean, and why does it matter for memoisation?

Objects, arrays and functions in JavaScript are compared by reference: two objects with the same contents are different values unless they are the same object in memory. React compares props, dependencies, state and context values with `Object.is`, which for objects is reference comparison.

So `{ padding: 8 }` written inline in a render is a new object each time, and any `memo`, dependency array or context comparison that receives it sees a change. Stable references come from module constants, `StyleSheet.create`, `useState` setters, `useReducer` dispatch, refs, and values cached with `useMemo` or `useCallback` or by the compiler. Understanding this is what turns memoisation from guesswork into something you can reason about.

### Q4. When does memoisation hurt performance?

Memoisation has costs: React stores the previous dependencies and value, and compares every dependency on every render. For cheap computations (adding two numbers, building a small object) the comparison can cost as much as the work. It also adds memory per component instance.

It hurts most when it never hits: a memoised component whose parent always passes a new callback pays for the comparison and re-renders anyway. And it hurts **maintainability**: dependency arrays are easy to get wrong, and a missing dependency produces stale closure bugs that are far worse than a wasted render. My rule without the compiler is to memoise where a profile shows a cost: list rows, heavy charts, expensive derived data, values used as effect dependencies, and context provider values.

### Q5. What does this log when the button is pressed?

```tsx
const Child = memo(function Child({ onPress }: { onPress: () => void }) {
  console.log('Child render');
  return <Button title="Child" onPress={onPress} />;
});

export function Parent() {
  const [count, setCount] = useState(0);
  const handle = () => console.log('pressed');
  return (
    <View>
      <Text>{count}</Text>
      <Button title="Increment" onPress={() => setCount((c) => c + 1)} />
      <Child onPress={handle} />
    </View>
  );
}
```

Without the compiler, every press of "Increment" logs `Child render`. `handle` is a new function on every render of `Parent`, so `memo` sees a changed prop. Wrapping `handle` in `useCallback(() => console.log('pressed'), [])` makes the prop stable and `Child` stops re-rendering. With the React Compiler enabled, `handle` captures nothing reactive, so the compiler caches it once and `Child` renders only on mount.

### Q6. Why does `memo` not work on a component that takes `children`?

`children` is a prop like any other, and JSX children are element objects created by the parent during its render. Each time the parent renders, `<Card><Avatar /></Card>` creates a new `Avatar` element, so `Card`'s `children` prop is a new object and the shallow comparison fails.

Options: pass data instead of elements (`<Card user={user} />`), memoise the element in the parent with `useMemo`, or move the state that causes the re-render so the parent of `Card` does not re-render at all. With the compiler, the `<Avatar />` element is cached in the parent, so `children` is stable and `memo` (or the compiler's own caching in `Card`) works.

### Q7. What is the React Compiler and what does it emit?

It is a build-time Babel plugin, stable since 1.0 in October 2025, that automatically memoises components and hooks. It analyses each function's data flow, groups computations into reactive scopes, and emits code that stores each scope's inputs and outputs in a small per-component cache obtained from `react/compiler-runtime`. On each render it compares the inputs with plain `!==` checks and reuses outputs when nothing changed.

The practical effect: values, callbacks and JSX elements keep their identity until their inputs change, so children bail out of re-rendering as if everything were wrapped in `memo`, `useMemo` and `useCallback`, without anyone writing them. It can also memoise conditionally and after early returns, which hooks cannot. Meta reported up to 12 percent faster loads and navigations and some interactions more than 2.5 times faster in the Quest Store after adopting it, with neutral memory.

### Q8. How do you enable the React Compiler in an Expo app and in a Community CLI app?

In Expo, since SDK 54 `babel-preset-expo` configures the Babel plugin for you and new projects ship with it on. The switch is `experiments.reactCompiler: true` in `app.json`. Plugin options, such as a `sources` filter for a gradual rollout, go through the preset's `react-compiler` option in `babel.config.js`, and since SDK 55 the lint rules come with `eslint-config-expo`.

In a Community CLI app, React Native compiles through Babel in Metro, so I install `babel-plugin-react-compiler` as a dev dependency and add it as the **first** plugin in `babel.config.js`, alongside the `@react-native/babel-preset` preset. Then I restart Metro with a cleared cache and check for the Memo badge in React DevTools. React Native has shipped React 19 since 0.78, so no `target` or runtime package is needed.

### Q9. What are the Rules of React, and what happens when code breaks them?

The compiler assumes components and hooks are pure functions of props, state and context during render: no side effects in render, no mutating props, state or values already passed to JSX or hooks, no reading or writing refs during render except lazy initialisation, and hooks called unconditionally at the top level.

When the compiler detects a violation it bails out for that function and leaves it uncompiled; with the default `panicThreshold: 'none'` the build continues. So detected violations cost you only the optimisation. The dangerous case is a violation the compiler cannot detect, such as `props.items.sort()` or a library mutating an object in place: the compiled code may reuse a cached value computed from the old contents and show stale UI. That is why I run the compiler-powered ESLint rules first and test the app thoroughly before rolling out.

### Q10. What is wrong with this code under the React Compiler?

```tsx
function Cart({ items }: { items: Item[] }) {
  items.sort((a, b) => a.price - b.price);
  const total = items.reduce((s, i) => s + i.price, 0);
  return <CartView items={items} total={total} />;
}
```

`items.sort` sorts the array **in place**, mutating a prop owned by the parent. That breaks the Rules of React: it changes the parent's data during render, can change what siblings see, and runs twice in Strict Mode. The compiler does not save you here: version 1.0 and the `immutability` lint rule report direct writes such as `items[0] = x` or `user.name = 'x'`, but they cannot tell that a method call like `items.sort()` mutates a prop. So the component compiles without a warning, and `total` and the element are cached by the identity of an array that is being changed in place, which can leave stale UI.

The fix is `const sorted = items.toSorted((a, b) => a.price - b.price);` (or `[...items].sort(...)`), then use `sorted`. Now the component is pure and the compiler caches `sorted`, `total` and the element until `items` changes.

### Q11. Should you remove existing `useMemo` and `useCallback` after enabling the compiler?

Not wholesale. The compiler works with existing manual memoisation and preserves it, and the `preserve-manual-memoization` lint rule checks that its own analysis agrees with yours. Some manual memoisation is semantically important: a memoised value used as an effect dependency controls when the effect re-runs, and removing it can change behaviour if the compiler's memoisation differs.

My approach: write new code without manual memoisation, leave existing code alone, and remove manual memoisation opportunistically when touching a file that has good tests. In shared libraries that may be consumed by apps without the compiler, I keep manual memoisation, or ship the library precompiled.

### Q12. What does `compilationMode: 'annotation'` give you, and how would you roll the compiler out in a large app?

In `annotation` mode the compiler only compiles functions that contain the `'use memo'` directive, so you opt in component by component. The default, `infer`, compiles every function that looks like a component or hook.

For a large app I would: enable the ESLint rules everywhere and fix violations; turn the compiler on in `infer` mode for a pilot folder via a `sources` filter, or in `annotation` mode for selected screens; use the `gating` option to wrap compiled output in a runtime feature flag so I can compare crash rates and performance in production; widen scope as metrics stay healthy; and use `'use no memo'` only as a temporary escape hatch with a ticket. I would also pin the compiler to an exact version, as the React team recommends for codebases without strong test coverage, because a compiler upgrade can change memoisation behaviour.

### Q13. How do you check that a component was compiled?

In React DevTools, compiled components show a "Memo" badge with a sparkle next to their name; this also works in the Components panel of React Native DevTools. In the build output, compiled modules import `c` from `react/compiler-runtime` and start compiled functions with a cache allocation. For a whole-app view, the compiler's `logger` option reports compile successes and bail-outs per file, which you can turn into an adoption dashboard in CI.

If nothing is compiled after enabling it in a React Native app, the usual reasons are a stale Metro cache, the plugin not being first in the Babel plugin list, `experiments.reactCompiler` missing in an Expo app, or the functions not being recognised as components: lowercase names, or a "hook" that neither calls hooks nor returns JSX.

### Q14. Does the React Compiler fix context re-renders?

Partly. It caches the object you pass as a provider value, so unrelated renders of the provider's owner no longer hand consumers a new value. That removes the most common accidental context churn.

It does not add selectors. When the value really changes, every component that reads the context re-renders, as before. So splitting contexts by update frequency, separating actions from state, and using an external store with selectors for frequently changing shared state are still needed. The context topic covers those patterns.

### Q15. A `FlatList` scrolls smoothly in development but stutters when rows update. How does memoisation fit into fixing it?

First I confirm the stutter in a release build on a low-end Android device, because development builds are much slower and misleading. Then I use the React DevTools Profiler on a development build, the only kind React Native DevTools connects to, to see which components render and why. If the profile shows all visible rows re-rendering when one row changes, memoisation is the fix: make the row component memoised (or rely on the compiler), keep `renderItem` and callbacks stable, and make sure the data transformation preserves the identity of unchanged items, so only the changed row gets a new object.

If rows re-render rarely but each render is expensive, memoisation will not help: I simplify the row, avoid heavy inline computations, use `expo-image` or a cached image component, and consider FlashList, which recycles views. And if the stutter is on the UI thread rather than the JS thread, the cause is native (large images, overdraw, layout), not React rendering at all. The list and performance topics go deeper.

### Q16. Why should a `use`-prefixed function always be a hook, and how does the compiler decide what to compile?

In the default `infer` mode the compiler compiles a function if it is named like a component (PascalCase) or a hook (`use` prefix) **and** it creates JSX or calls hooks, or if it is explicitly marked `'use memo'`. The lint rules use the same naming convention to apply the rules of hooks.

So naming is semantics in modern React. A plain utility named `useFormatPrice` that calls no hooks is not compiled and confuses readers and linters; a component named in lowercase is not treated as a component. Name hooks with `use` only if they call hooks, and components in PascalCase.

### Q17. What does the compiler mean for library authors in the React Native ecosystem?

Whether library code is compiled depends on each app's Babel setup, and many apps limit the compiler to their own sources, so a library author cannot count on it. A library that wants the benefit everywhere can ship output that is already compiled, which ties it to the React versions the compiler targets, or keep manual memoisation so it performs well for consumers without the compiler.

The bigger concern is compatibility: APIs that rely on mutation of stable objects read during render break the compiler's assumptions. Reanimated is the known React Native example: reading a shared value's `.value` during render is invisible to the compiler, assigning it looks like a forbidden mutation, and Reanimated added `get()` and `set()` methods so code works cleanly under it. When I evaluate a library now, "is it compatible with the React Compiler and the Rules of React" is part of the checklist, alongside New Architecture support.

### Q18. Your team is split: half want to keep writing `useMemo` everywhere "to be safe", half want the compiler. How do you decide?

I would frame it with evidence rather than preference. Manual memoisation everywhere has known costs: noisy code, dependency array bugs, stale closures, and memoisation that silently stops working when someone passes an inline prop. The compiler gives more consistent and finer memoisation for free, but it requires code that follows the Rules of React and introduces a build-time dependency we must keep up to date.

So the decision process: run the ESLint compiler rules across the codebase and count violations, which tells us how much work adoption is; pilot the compiler on two or three performance-sensitive screens behind `gating`; compare render counts in the profiler, frame rates and crash rates; then decide. In practice, with React Native on React 19 and Expo shipping it on by default, the compiler is the direction of the ecosystem, and the team agreement becomes "no new manual memoisation unless a profile justifies it, existing memoisation stays until tested". That also keeps hiring and onboarding simpler because new engineers learn one model.

## Problem solving

### Problem 1: Make only the changed row re-render

A chat list re-renders every visible message when a single message's delivery status changes. The data arrives as a full array from a WebSocket every time. Without the React Compiler, write a transformation and component setup so only changed rows re-render.

```tsx
type Message = { id: string; text: string; status: 'sending' | 'sent' | 'read' };
```

#### Solution

```tsx
import { memo, useCallback, useRef } from 'react';
import { FlatList, Text, View } from 'react-native';

type Message = { id: string; text: string; status: 'sending' | 'sent' | 'read' };

// Keep the previous object for each id when its fields are unchanged,
// so memoized rows receive the same reference and skip.
function useStableItems(next: Message[]): Message[] {
  const cache = useRef(new Map<string, Message>());
  const result: Message[] = [];
  const seen = new Map<string, Message>();
  for (const m of next) {
    const prev = cache.current.get(m.id);
    const stable = prev && prev.text === m.text && prev.status === m.status ? prev : m;
    seen.set(m.id, stable);
    result.push(stable);
  }
  cache.current = seen;     // drop ids that disappeared
  return result;
}

const MessageRow = memo(function MessageRow({ message }: { message: Message }) {
  return (
    <View style={{ padding: 12 }}>
      <Text>{message.text}</Text>
      <Text style={{ fontSize: 11, opacity: 0.6 }}>{message.status}</Text>
    </View>
  );
});

export function ChatList({ messages }: { messages: Message[] }) {
  const items = useStableItems(messages);
  const renderItem = useCallback(({ item }: { item: Message }) => <MessageRow message={item} />, []);
  return <FlatList data={items} keyExtractor={(m) => m.id} renderItem={renderItem} inverted />;
}
```

The important idea is **structural sharing**: unchanged items keep their identity, so `memo` hits for every row except the one whose status changed. Writing to a ref during render breaks the "no ref access in render" rule, so this hook would be skipped by the compiler and flagged by its lint rules; in a compiled codebase, do the same reconciliation outside render: in the WebSocket handler before storing the array (compare by id there and keep the old object when no field changed, or assign the fields onto an Immer draft, which keeps an object whose fields end up equal), which is also the better architecture.

### Problem 2: Predict the renders

With the React Compiler **disabled**, how many times does `Expensive` render after three presses? Then answer with the compiler **enabled**.

```tsx
function Expensive({ config }: { config: { dense: boolean } }) {
  console.log('Expensive');
  return <Text>{config.dense ? 'dense' : 'comfortable'}</Text>;
}
const MemoExpensive = memo(Expensive);

export function Settings() {
  const [taps, setTaps] = useState(0);
  return (
    <View>
      <Button title={`Taps ${taps}`} onPress={() => setTaps((t) => t + 1)} />
      <MemoExpensive config={{ dense: true }} />
    </View>
  );
}
```

#### Solution

Compiler disabled: four renders (one on mount, then one per press). `{ dense: true }` is a new object on every render of `Settings`, so `memo` always sees a changed prop. Fix by hoisting the constant to module scope (`const DENSE = { dense: true };`) or wrapping it in `useMemo`.

Compiler enabled: one render. The compiler sees that `{ dense: true }` depends on nothing reactive and caches it once (it also caches the `MemoExpensive` element), so the prop is the same object on every render and React skips the child. This is a good illustration that the compiler effectively turns "constant inline objects" into module constants.

### Problem 3: Adoption plan with numbers

You run a React Native app with 600 components and no compiler. Write the checklist you would present to the team to adopt React Compiler 1.0 safely in one quarter.

#### Solution

1. **Baseline.** Record startup time, frames per second on the five heaviest screens on a low-end Android device, JS thread time per interaction from the Performance panel, and crash-free sessions.
2. **Lint first.** Enable `eslint-plugin-react-hooks`'s `recommended` config (or `eslint-config-expo` on SDK 55 and later). Fix `immutability`, `purity`, `refs` and `set-state-in-render` errors; these are bugs regardless of the compiler.
3. **Library audit.** Check `incompatible-library` warnings and known patterns (Reanimated `.value` in render, form libraries' `watch`-style APIs, observable stores read in render). Update or wrap them.
4. **Pilot.** Enable the compiler with a `sources` filter for one feature folder, pinned to an exact version. In Expo, set `experiments.reactCompiler` and pass options through `babel-preset-expo`.
5. **Gate in production.** Use the `gating` option with a remote feature flag; ship to 5 percent, compare metrics and crash reports against the baseline.
6. **Widen.** Expand `sources` folder by folder. Track the compile success rate with the `logger` option.
7. **Team rules.** No new manual `useMemo`/`useCallback` without a profiler screenshot in the pull request; existing memoisation stays unless tests cover the file; `'use no memo'` requires a linked ticket.
8. **Upgrades.** Treat compiler upgrades like React upgrades: a dedicated pull request, full regression run, and the gate ready to switch off.

## Recap

- React re-renders a component's whole subtree by default; memoisation lets it skip work when inputs are referentially equal.
- `memo` compares props with `Object.is`; `useMemo` caches a value; `useCallback` caches a function identity (it is `useMemo` of a function).
- Inline objects, arrays, functions and JSX `children` are new every render and defeat `memo`. Prefer composition and module constants first.
- Manual memoisation costs comparisons, memory and dependency bugs; use it where a profile shows a cost.
- React Compiler 1.0 (October 2025) is a Babel plugin that caches values, callbacks and JSX per reactive scope, including after early returns.
- Expo SDK 54 and later configure it automatically (`experiments.reactCompiler: true`); in a Community CLI app add `babel-plugin-react-compiler` first in `babel.config.js` and clear Metro's cache.
- The compiler relies on the Rules of React; detected violations are skipped, hidden mutations are the real risk. Run the `eslint-plugin-react-hooks` compiler rules first.
- `compilationMode: 'annotation'` with `'use memo'`, `sources`, `gating` and `logger` support gradual rollout; `'use no memo'` is a temporary escape hatch.
- The compiler removes unnecessary renders; it does not fix slow algorithms, context propagation, list virtualisation or UI thread work.
