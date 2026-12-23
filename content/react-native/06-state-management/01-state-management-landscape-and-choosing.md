---
title: State Management Landscape & Choosing
summary: The seven kinds of state in a React Native app, where each one should live, how React and external stores actually notify components, and a decision guide that maps cleanly onto Bloc, Riverpod and SwiftUI Observation.
level: core
tags: [react-native, react, state-management, architecture, zustand, redux, tanstack-query]
---

## Overview

"Which state management library do you use?" is the most common React Native architecture question, and it is usually the wrong first question. A senior answer starts by splitting state into **kinds**, because each kind has a different owner, lifetime and best tool. Once you do that, most of the app needs no "state management library" at all: server data belongs in a query cache, form input belongs in a form library, the current screen belongs in navigation, and what is left (a session, a cart, some preferences) is small.

Interviewers use this topic to see whether you can:

- Name the kinds of state and put each one in the right place.
- Explain how a state change becomes a re-render, both for React state and for external stores such as Redux or Zustand, and why selectors exist.
- Choose a library for a given team and app, and defend the trade-offs rather than recite a favourite.
- Avoid the classic failures: server data copied into a global store, derived values stored and drifting, one global store that re-renders the whole app, and persisted state that breaks on the next release.

This topic is the map for the whole section. The details of each tool are in the Context and useReducer at Scale, Redux Toolkit and RTK Query, Zustand, Jotai and Atomic State, MobX and Observable State, and TanStack Query and Server State topics, and the side-by-side comparison with migration advice is in the State Libraries Compared and Migration topic.

> [!NOTE]
> **Coming from Flutter or iOS:** the split is the same one you already make. Flutter apps separate ephemeral widget state (`StatefulWidget`) from app state (Bloc, Riverpod), and a good Riverpod codebase keeps server data in `FutureProvider`/`AsyncNotifier` rather than in a hand-written cache. SwiftUI separates `@State` from shared `@Observable` models and from data that `SwiftData` or a repository owns. The React vocabulary is different, but the decision is the same: who owns this data, how long does it live, and who needs to know when it changes.

## How it works under the hood

### What "state" means in React

A React component is a function that turns props and state into a description of UI. React calls it, compares the result with the previous result, and asks the renderer (Fabric in React Native) to apply the difference to native views. **State** is any value that, when it changes, should cause some component to run again.

React itself offers three primitives:

| Primitive | Where the value lives | Who re-renders when it changes |
| --- | --- | --- |
| `useState` / `useReducer` | In React, attached to the component's fiber | That component and, by default, all of its descendants |
| Context (`<Context value>` plus `useContext` or `use`) | In React, on a provider fiber | Every component that reads that context, wherever it is below the provider |
| `useSyncExternalStore` | Outside React, in any object you like | Only components whose subscribed snapshot changed |

Every state library is built on one of these. Redux, Zustand, Jotai's default store, MobX's React binding and TanStack Query all keep their data **outside** React and connect through `useSyncExternalStore` (or an equivalent subscription), which is why they can update one component without touching its siblings.

### The re-render rule you must know cold

When a component's state changes, React re-renders **that component and every descendant**, unless a descendant is memoised (`React.memo`, or automatically by the React Compiler) and its props did not change, or its element is the same object as last time (such as `children` passed in from above). React does not compare old and new JSX trees to decide whether to call your functions; it calls them and then diffs the output. So the cost of a state update is roughly "the size of the subtree under the component that owns the state".

That rule produces the first design principle of React state: **keep state as low in the tree as possible, and lift it only as high as the lowest common parent of the components that need it.** A search query typed into a header does not belong in the root component.

Context changes follow a different rule: when a provider's `value` changes (compared with `Object.is`), React finds every component that read that context and schedules it, even through memoised parents. A memoised parent does not protect a consumer, and a consumer cannot say "I only care about one field". That is the reason Context is a poor fit for frequently changing global state, covered in the Context and useReducer at Scale topic.

### How an external store notifies a component

An external store has three parts: a current value, a way to change it, and a list of listeners. React connects to it with `useSyncExternalStore(subscribe, getSnapshot)`:

1. During render, React calls `getSnapshot()` and uses the result.
2. After commit, React calls `subscribe(listener)`.
3. When the store changes, it calls every listener. React calls `getSnapshot()` again and compares the new value with the last one using `Object.is`. Only if they differ does it schedule a re-render of that component.

Libraries add a **selector** on top: instead of the whole state, each component subscribes to `selector(state)`, so a component that shows the cart badge only re-renders when the item count changes, not when the user edits their profile.

```mermaid
sequenceDiagram
  participant UI as Press handler
  participant S as External store
  participant H as useSyncExternalStore
  participant B as CartBadge
  participant P as ProfileCard
  UI->>S: addItem
  S->>S: replace state with a new object
  S->>H: notify all listeners
  H->>B: selector gives count 3, was 2
  B->>B: re-render
  H->>P: selector gives same name object
  P-->>P: skip, Object.is says equal
```

Two consequences matter in interviews:

- **Selectors must return stable values.** If a selector builds a new object or array on every call, `Object.is` never says "equal", so the component re-renders on every store change. Some libraries detect this and warn (React-Redux's `stabilityCheck`) or even loop (Zustand 5 with an unstable selector). Memoised selectors and shallow comparison exist for exactly this reason.
- **Every listener runs on every change.** With 300 mounted components subscribed to one store, every dispatch runs 300 selectors. Selectors must be cheap. That is fine for typical apps and a real cost in very large lists, where you subscribe at the row level with a cheap selector, not at the list level with an expensive one.

### Tearing and why `useSyncExternalStore` exists

React 18 and 19 can render concurrently: a transition can be interrupted and resumed. If a component reads a mutable store directly during render, two components rendered at different moments of the same pass can see different values. That inconsistency is called **tearing**. `useSyncExternalStore` prevents it: if the snapshot changes during a concurrent render, React throws the work away and renders that update synchronously. The trade-off is that store updates cannot be "transitions": they are always urgent. This is one reason server data belongs in a query cache that integrates with Suspense rather than in a hand-written global store.

### The seven kinds of state

| Kind | Examples | Lifetime | Best home in 2026 |
| --- | --- | --- | --- |
| **Local UI state** | Is this accordion open, the text in a search box, a selected tab inside a card | While the component is mounted | `useState`, `useReducer` |
| **Shared UI state** | A filter panel and the list it filters, a multi-step wizard, a bottom sheet controlled from two places | While a screen or flow is mounted | Lift to a common parent; a scoped context or a scoped store for a deep tree |
| **Global client state** | Session and user identity, feature flags, cart, theme, onboarding progress | App session, often persisted | Zustand, Redux Toolkit, Jotai or MobX; Context for rarely changing values |
| **Server state (cache)** | Products, feed, messages, profile from the API | As long as it is fresh enough | TanStack Query or RTK Query; Apollo or urql for GraphQL |
| **Form state** | Field values, touched and dirty flags, validation errors | While the form is mounted | react-hook-form with zod; `useState` for one or two fields |
| **Navigation state** | Current route, params, back stack, which tab is active | Navigation lifetime, optionally persisted | React Navigation or Expo Router (route params are state) |
| **Persisted and device state** | Tokens, preferences, drafts, offline queue | Across launches | SecureStore/Keychain for secrets, MMKV for small data, SQLite for large data, then hydrated into one of the above |

Two more categories come up in senior discussions:

- **Derived state** is not a kind; it is a value computed from other state (cart total, "is the form valid", filtered list). It should be computed, not stored. Store it only as a cache, through a memoised selector or `useMemo`.
- **Ephemeral high-frequency state** (scroll offset, gesture translation, animation progress) should not be React state at all. It lives in Reanimated shared values on the UI thread, covered in the Reanimated and Worklets topic. Putting a scroll position into a global store and re-rendering on every frame is a classic performance bug.

### Mapping to what you already know

| Concern | React Native | Flutter | SwiftUI |
| --- | --- | --- | --- |
| Local state | `useState`, `useReducer` | `StatefulWidget` + `setState` | `@State` |
| Dependency injection down the tree | Context | `InheritedWidget`, `Provider`, Riverpod `ProviderScope` | `@Environment` |
| Event-driven global store | Redux Toolkit (actions, reducers, middleware) | Bloc (events, states, transformers) | TCA (actions, reducers, effects) |
| Method-based global store | Zustand, MobX | Cubit, Riverpod `Notifier`, GetX controllers | `@Observable` model classes |
| Fine-grained derived values | Jotai atoms, MobX `computed`, Reselect | Riverpod providers depending on providers | Computed properties on `@Observable` |
| Subscribe to a slice | Selectors (`useSelector`, Zustand selector) | `BlocSelector`, `context.select`, `ref.watch(p.select(...))` | Automatic per-property tracking in Observation |
| Server cache | TanStack Query, RTK Query | Riverpod `FutureProvider`/`AsyncNotifier`, or a repository | A repository plus `.task`, no standard cache library |

> [!NOTE]
> **Coming from Flutter or iOS:** the biggest mental shift is that React has **no automatic dependency tracking**. SwiftUI Observation records which properties a `body` read and re-renders only on those; Riverpod tracks which providers a provider watched. React-Redux and Zustand only know what your selector returned, compared by reference. MobX and Legend State are the exceptions: they track property access like Observation does, which is why engineers coming from SwiftUI often find MobX natural.

### A decision guide

```mermaid
flowchart TD
  A["New piece of state"] --> B{"Comes from the server?"}
  B -->|"yes"| Q["Query cache: TanStack Query or RTK Query"]
  B -->|"no"| C{"Is it form input?"}
  C -->|"yes"| F["react-hook-form plus zod"]
  C -->|"no"| D{"Is it which screen or which params?"}
  D -->|"yes"| N["Navigation state"]
  D -->|"no"| E{"Can it be computed from other state?"}
  E -->|"yes"| X["Derive it: selector or useMemo"]
  E -->|"no"| G{"Used by one component or a small subtree?"}
  G -->|"yes"| L["useState or useReducer, lifted only as needed"]
  G -->|"no"| H{"Changes rarely, like theme or locale?"}
  H -->|"yes"| CT["Context"]
  H -->|"no"| S["Client store: Zustand, Redux Toolkit, Jotai or MobX"]
```

Then pick the client store by team and app, not by fashion:

| Situation | Reasonable default | Why |
| --- | --- | --- |
| New app, small to mid team, server data via TanStack Query | **Zustand** | Tiny API, no providers, selectors built in, easy to test, little ceremony |
| Large team, strict conventions, audit trail of every change, complex async workflows | **Redux Toolkit** (with RTK Query if you want one tool for server state) | Serialisable actions, DevTools history, listener middleware, a documented style guide that scales to many contributors |
| Many small interdependent pieces of state, heavy derived values, form builders, editors | **Jotai** | Atoms compose like Riverpod providers; fine-grained re-renders without selectors |
| Domain model with rich objects and computed properties, team from SwiftUI or MobX background | **MobX** (or MobX-State-Tree) | Automatic tracking like Observation; mutable style |
| Existing legacy Redux codebase | **Migrate to Redux Toolkit incrementally**, move server data to RTK Query or TanStack Query | Lowest risk; RTK runs alongside hand-written reducers |
| Few global values that rarely change | **Context only** | No dependency needed |

> [!SENIOR]
> The best answer to "Redux or Zustand?" is usually "first, how much client state do we actually have once server data lives in a query cache?" In most product apps it is the session, a cart or draft, preferences and a few flags. That is a few hundred lines in any library. The choice then rests on team scale and tooling: Redux Toolkit buys conventions and traceability at the cost of ceremony, Zustand buys speed and simplicity at the cost of conventions you must write down yourself.

### Where persisted state fits

Persistence is not a separate store; it is a **lifecycle** around one of the stores above:

1. On launch, read from disk (MMKV is synchronous and fast; AsyncStorage is asynchronous).
2. **Hydrate** the store before the UI that depends on it renders, or render a splash or skeleton until hydration finishes.
3. On change, write back, usually debounced and limited to a whitelist of fields.
4. Version the stored shape and **migrate** old data, because a release that renames a field will read last version's JSON.

Secrets (access and refresh tokens) go to SecureStore, Keychain or Keystore, never to MMKV without encryption, and never to a store that DevTools or crash reports serialise. Storage choices are covered in the Storage: AsyncStorage, MMKV and Secure Storage topic.

## Code examples

The examples use one small shopping feature: a product list from the API, a cart, a signed-in session, a checkout form and a product details screen. The point is where each piece of state lives.

### Local state: keep it in the component

```tsx
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

type Props = { title: string; children: ReactNode };

// Whether this section is expanded matters to nobody else, so it stays here.
// Lifting it to a global store would re-render unrelated screens on every tap.
export function CollapsibleSection({ title, children }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <View>
      <Pressable accessibilityRole="button" onPress={() => setOpen((o) => !o)}>
        <Text>{open ? '▾' : '▸'} {title}</Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}
```

### Server state: a query cache, not a global store

```tsx
import { useQuery } from '@tanstack/react-query';
import { FlatList, Text } from 'react-native';
import { api } from '../api/client';

type Product = { id: string; name: string; priceCents: number };

// The query cache owns loading, error, caching, deduplication and refetching.
// Nothing here is copied into Zustand or Redux.
export function useProducts(category: string) {
  return useQuery({
    queryKey: ['products', category],            // cache key includes the argument
    queryFn: ({ signal }) => api.get<Product[]>(`/products?category=${encodeURIComponent(category)}`, { signal }),
    staleTime: 60_000,                           // fresh for a minute, then refetch in the background
  });
}

export function ProductList({ category }: { category: string }) {
  const { data, isPending, error, refetch, isRefetching } = useProducts(category);
  if (isPending) return <Text>Loading...</Text>;
  if (error && !data) return <Text>Could not load products</Text>;   // a failed refetch keeps the old list
  return (
    <FlatList
      data={data}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => <Text>{item.name}</Text>}
      refreshing={isRefetching}
      onRefresh={refetch}
    />
  );
}
```

Details (stale time, focus and reconnect refetching on React Native, mutations) are in the TanStack Query and Server State topic.

### Global client state: a small store with selectors

```tsx
import { create } from 'zustand';

type CartLine = { productId: string; quantity: number; unitPriceCents: number };

type CartState = {
  lines: Record<string, CartLine>;
  add: (productId: string, unitPriceCents: number) => void;
  remove: (productId: string) => void;
  clear: () => void;
};

// Only client-owned data lives here: what the user put in the cart.
// Product names and stock come from the query cache by id.
export const useCartStore = create<CartState>()((set) => ({
  lines: {},
  add: (productId, unitPriceCents) =>
    set((s) => {
      const existing = s.lines[productId];
      return {
        lines: {
          ...s.lines,
          [productId]: { productId, unitPriceCents, quantity: (existing?.quantity ?? 0) + 1 },
        },
      };
    }),
  remove: (productId) =>
    set((s) => {
      const { [productId]: _removed, ...rest } = s.lines;
      return { lines: rest };
    }),
  clear: () => set({ lines: {} }),
}));

// Derived values are computed by selectors, never stored.
export const selectItemCount = (s: CartState) =>
  Object.values(s.lines).reduce((n, l) => n + l.quantity, 0);

// The badge re-renders only when the count (a number) changes.
export function CartBadge() {
  const count = useCartStore(selectItemCount);
  return count > 0 ? <Badge value={count} /> : null;
}

declare function Badge(props: { value: number }): React.JSX.Element;
```

The Zustand topic covers persistence, `useShallow` and testing; the Redux Toolkit and RTK Query topic shows the same cart as a slice.

### Navigation state: params are state too

```tsx
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

type RootStackParamList = {
  ProductDetails: { productId: string };
};

type Props = NativeStackScreenProps<RootStackParamList, 'ProductDetails'>;

// The selected product is a route param, not a "selectedProductId" in a global store.
// Deep links, back navigation and state restoration all work for free.
export function ProductDetailsScreen({ route }: Props) {
  const { productId } = route.params;
  const { data: product } = useProduct(productId); // server state by id
  return product ? <ProductView product={product} /> : null;
}

declare function useProduct(id: string): { data?: { id: string; name: string } };
declare function ProductView(props: { product: { id: string; name: string } }): React.JSX.Element;
```

> [!TRAP]
> Storing `selectedProductId` in a global store and then navigating to a details screen that reads it. Two details screens on the stack now share one value, a deep link cannot set it, and going back shows the wrong product. Route params are the source of truth for "which thing is this screen about".

### Building the core of every store: `useSyncExternalStore`

Knowing how to write this from scratch is the fastest way to explain Redux and Zustand in an interview.

```tsx
import { useCallback, useSyncExternalStore } from 'react';

type Listener = () => void;

export function createStore<T>(initial: T) {
  let state = initial;
  const listeners = new Set<Listener>();

  return {
    getState: () => state,
    setState(update: (prev: T) => T) {
      const next = update(state);
      if (Object.is(next, state)) return;        // no change, no notifications
      state = next;                              // replace, never mutate
      listeners.forEach((l) => l());
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);   // React calls this on unmount
    },
  };
}

type Store<T> = ReturnType<typeof createStore<T>>;

// A selector hook: the component re-renders only when the selected value changes.
export function useStoreSelector<T, S>(store: Store<T>, selector: (state: T) => S): S {
  // getSnapshot must return the same value for the same state, or React loops.
  const getSnapshot = useCallback(() => selector(store.getState()), [store, selector]);
  return useSyncExternalStore(store.subscribe, getSnapshot);
}
```

Note the limitation: if `selector` returns a new object each time (`(s) => ({ a: s.a, b: s.b })`), `getSnapshot` returns a different reference on every call: React logs "The result of getSnapshot should be cached" and re-renders until it throws "Maximum update depth exceeded". Real libraries solve this with memoised selectors (Reselect), shallow comparison (`useShallow`, `shallowEqual`) or a "with selector" variant that remembers the previous result.

### Persisted client state: hydrate before you render

```tsx
import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

// react-native-mmkv 4 exposes createMMKV(); reads are synchronous through JSI.
const storage = createMMKV({ id: 'preferences' });

type Prefs = { currency: 'USD' | 'EUR' | 'PKR'; showTips: boolean; setCurrency: (c: Prefs['currency']) => void };

export const usePrefs = create<Prefs>()(
  persist(
    (set) => ({
      currency: 'USD',
      showTips: true,
      setCurrency: (currency) => set({ currency }),
    }),
    {
      name: 'prefs',
      version: 2,                                // bump when the shape changes
      migrate: (old, version) => {
        // Version 1 stored currency as lowercase strings.
        const prev = old as { currency?: string; showTips?: boolean };
        if (version < 2) return { ...prev, currency: (prev.currency ?? 'usd').toUpperCase() } as Prefs;
        return prev as Prefs;
      },
      storage: createJSONStorage(() => ({
        getItem: (k) => storage.getString(k) ?? null,
        setItem: (k, v) => storage.set(k, v),
        removeItem: (k) => { storage.remove(k); },
      })),
    },
  ),
);
```

Because MMKV is synchronous, this store is hydrated before the first render finishes, so there is no flash of default values. With an asynchronous storage you must wait for `usePrefs.persist.hasHydrated()` or `onFinishHydration` before rendering screens that depend on it.

### Anti-pattern: storing derived state

```tsx
// Wrong: total is stored and must be kept in sync by hand.
type BadCart = { lines: CartLine[]; total: number };
// Every action that changes lines must also recompute total.
// One forgotten path (a server price update, a migration) and the UI shows a wrong total.

// Right: compute it. Memoise only if profiling shows the computation is expensive.
const selectTotalCents = (s: { lines: Record<string, CartLine> }) =>
  Object.values(s.lines).reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);

type CartLine = { productId: string; quantity: number; unitPriceCents: number };
```

## Pitfalls and interview traps

> [!TRAP]
> **Copying server data into a global store.** "We fetch products in a thunk and put them in Redux." You have now written a worse cache: no deduplication, no staleness, no refetch on focus, no garbage collection, and two sources of truth once a mutation updates the server. Use a query cache; keep only client-owned data (selections, drafts, the cart) in the client store.

> [!TRAP]
> **"Context is a state management library."** Context is dependency injection with a change notification. It has no selectors: every consumer re-renders when the value changes. It is ideal for values that rarely change (theme, locale, the current user id, a store instance) and poor for frequently changing data read by many components.

> [!TRAP]
> **Mirroring props into state.** `const [name, setName] = useState(props.name)` copies the prop once and then ignores updates. Either read the prop directly, or reset the component with a `key` when the identity changes. "You might not need an effect" applies to state too: if you can compute it during render, do not store it.

> [!TRAP]
> **Selectors that return new objects.** `useStore((s) => ({ items: s.items, total: s.total }))` or `useSelector((s) => s.items.filter(...))` returns a new reference on every call, so the component re-renders on every store update. In Zustand 5 it can loop with "Maximum update depth exceeded". Select primitives separately, use a memoised selector, or use shallow comparison.

> [!WARNING]
> **High-frequency values in React state.** Scroll offsets, gesture positions, timers at 60 frames per second and sensor streams should not go through `setState` or a store. Every update re-renders on the JS thread. Use Reanimated shared values, refs, or a throttled subscription that only renders what the user can see.

> [!TRAP]
> **Persisting everything.** Persisting the whole Redux root or every Zustand store writes on every change, slows startup, stores server data that is stale on the next launch, and turns every refactor into a migration. Persist a whitelist, version it, and write migrations.

> [!WARNING]
> **Secrets in a persisted or inspectable store.** Tokens in a persisted Redux slice end up in plain JSON on disk, in DevTools history, and sometimes in crash report breadcrumbs. Keep them in SecureStore or Keychain and keep only a "signed in" flag or the user id in the store.

> [!TRAP]
> **A module-level singleton store and logout.** A global store created at module scope lives for the whole JS runtime. If logout does not reset it (and clear the query cache), the next user sees the previous user's cart. Every store needs an explicit reset path, ideally triggered by one "session ended" event.

> [!TRAP]
> **Treating Fast Refresh or Strict Mode behaviour as production behaviour.** Strict Mode double-invokes renders and reducers in development to surface impure code. A reducer that pushes to an array twice in development is a bug that Strict Mode just revealed, not a Strict Mode bug.

## Interview questions

### Q1. What kinds of state exist in a typical React Native app, and where does each belong?

I split it into seven kinds. Local UI state, like whether an accordion is open, lives in `useState` in that component. Shared UI state for a flow or screen is lifted to the lowest common parent, or into a scoped context or store if the tree is deep. Global client state, like the session, cart, flags and preferences, goes into a client store: Zustand or Redux Toolkit for most teams, Context only if it rarely changes. Server state, meaning anything the backend owns, goes into a query cache such as TanStack Query or RTK Query, because it needs caching, deduplication, staleness and refetching. Form state goes into react-hook-form with a schema validator. Navigation state, including which item a screen shows, lives in the navigator as route params. Persisted state is a lifecycle around one of those: read from MMKV, SecureStore or SQLite at launch, hydrate, write back, migrate.

The useful habit is to ask three questions for every value: who owns it (the user, the server, the navigator), how long it lives, and who needs to know when it changes. In a real app this usually leaves a surprisingly small amount of truly global client state.

### Q2. When a state value changes, what exactly re-renders?

For `useState` or `useReducer`, React re-renders the component that owns the state and, by default, all of its descendants, because it calls the functions and then diffs the output. Descendants are skipped only if they are memoised and their props are equal by `Object.is`, either with `React.memo` or automatically when the React Compiler is enabled.

For Context, every component that reads the context re-renders when the provider's value changes by `Object.is`, even if a memoised parent sits in between, and even if it only uses one field of a large object.

For an external store connected through `useSyncExternalStore`, only components whose selected snapshot changed re-render. That is the main technical reason libraries like Redux and Zustand exist: they let you update one badge without re-rendering the screen.

So the cost of an update is "the subtree under the owner" for React state, "all consumers" for Context, and "subscribers whose selection changed, plus the cost of running every selector" for external stores.

### Q3. What is server state, and why should it not live in Redux or Zustand?

Server state is data whose source of truth is on the server: products, messages, a user profile. The client only has a cached copy that can be stale. Managing it well needs request deduplication, caching keyed by arguments, a notion of freshness, background refetching on focus and reconnect, retry with backoff, garbage collection of unused entries, pagination, optimistic updates with rollback, and cancellation.

If you fetch in a thunk and store the result in a slice, you have to build all of that by hand, and you usually build half of it. You also get two sources of truth after mutations. A query cache like TanStack Query or RTK Query gives you all of it declaratively. The client store then holds only what the client owns.

The production example I use: a team where a "products" slice was fetched once at startup. Prices changed on the server during the day, the cart showed stale prices, and checkout failed with a price mismatch. Moving products to a query cache with a short stale time and refetch on focus removed the bug and about a thousand lines of loading flags.

### Q4. How do external stores like Redux and Zustand connect to React?

Through `useSyncExternalStore`, which takes a `subscribe` function and a `getSnapshot` function. During render React reads the snapshot; after commit it subscribes; when the store calls its listeners, React reads the snapshot again and re-renders only if it changed by `Object.is`. React-Redux uses the "with selector" variant so each `useSelector` call subscribes to a derived value; Zustand 5 calls React's built-in `useSyncExternalStore` with a selector applied to the store state.

The hook also prevents tearing in concurrent rendering: if the store changes during a concurrent render, React discards the work and re-renders synchronously so all components see the same snapshot. The flip side is that store updates are always urgent; you cannot mark them as a transition. The store itself lives outside React, so you can read and write it from anywhere: a navigation listener, an API interceptor, a push notification handler.

### Q5. What is tearing?

Tearing is when different parts of the UI show different versions of the same data in one frame. It can happen with concurrent rendering if components read a mutable value directly during render: React renders component A, yields to handle an event that changes the store, then renders component B with the new value. `useSyncExternalStore` detects that the snapshot changed during the render and re-renders synchronously, so the committed UI is consistent. React state and Context cannot tear because React owns them. That is why libraries must use `useSyncExternalStore` rather than reading a global variable in render.

### Q6. Why are selectors needed, and what makes a good selector?

A selector picks the part of the store a component cares about, so the component re-renders only when that part changes. Without selectors, subscribing to the whole store means re-rendering on every change anywhere.

A good selector is cheap, because every subscribed selector runs on every store change. It is pure, it returns primitives or existing references from the state, and it does not allocate a new object or array on each call. When it must derive a new collection, it is memoised so that the same input returns the same output reference. When a component needs several fields, either call the hook several times with primitive selectors, or use shallow comparison (`useShallow` in Zustand, `shallowEqual` in React-Redux).

> [!NOTE]
> **Coming from Flutter or iOS:** this is `BlocSelector` or `context.select((CartBloc b) => b.state.count)` in Flutter and `ref.watch(cartProvider.select((c) => c.count))` in Riverpod. The equality rule is different: Dart compares with `==`, which classes can override (Equatable, freezed), while React compares with `Object.is`, which is reference identity for objects. There is no `==` override in JavaScript, so returning a "value-equal" new object is always a change.

### Q7. When is Context the right choice, and when is it not?

Context is right for values that many components need but that change rarely: theme, locale, the current user id, feature flags fetched once, and dependency injection of services or store instances. It needs no library and it composes with Suspense and React 19's `use`.

It is the wrong choice for frequently changing data that many components read, because it has no selectors: every consumer re-renders on every change. You can mitigate that by splitting contexts, separating state from dispatch, and memoising the value, but past a certain size you are re-implementing a store badly. The pattern I like at scale is to put a store **instance** in Context (stable, never changes) and let components subscribe to it with selectors. That gives you DI and scoping from Context and fine-grained updates from the store.

### Q8. How do you decide between Redux Toolkit and Zustand?

First I remove server state from the question, because once it is in TanStack Query or RTK Query the remaining client state is small. Then I decide on team and product factors.

Redux Toolkit is better when many engineers work on one app and you want enforced conventions: every change is a serialisable action with a name, DevTools shows a full history, the listener middleware handles complex async workflows, and RTK Query gives an integrated server cache. It has more ceremony and a bigger learning curve.

Zustand is better when the team is small to mid-sized and wants speed: a store is a function with state and methods, there is no provider, selectors are built in, and the bundle cost is tiny. The trade-off is that conventions (naming, where async lives, how stores reference each other, reset on logout) are yours to define and enforce.

For a 2026 greenfield app with TanStack Query, I default to Zustand. For a large organisation with existing Redux, I modernise to Redux Toolkit and RTK Query rather than migrate, unless the Redux code is actively hurting.

### Q9. What does this render, and what is wrong with it?

```tsx
function Profile({ user }: { user: { name: string } }) {
  const [name, setName] = useState(user.name);
  return <Text>{name}</Text>;
}

// Parent renders <Profile user={{ name: 'Ana' }} /> and later <Profile user={{ name: 'Bilal' }} />
```

It renders "Ana" both times. `useState(user.name)` uses the argument only on the first render; later renders ignore it. The component has copied a prop into state and now has its own stale copy.

Fixes depend on intent. If the component only displays the name, read `user.name` directly and do not keep state. If it is an editable draft initialised from the prop, keep state but reset it when the identity changes by rendering `<Profile key={user.id} user={user} />`, which remounts the component with fresh state. Syncing with an effect (`useEffect(() => setName(user.name), [user.name])`) works but renders twice and overwrites user edits, so it is the last resort.

### Q10. What is derived state, and why should you avoid storing it?

Derived state is any value you can compute from other state: a cart total from the lines, a filtered list from items and a query, "is the form valid" from field values. If you store it, every code path that changes the inputs must also update the derived value. One missed path and the UI disagrees with itself.

So compute it during render or in a selector. If the computation is expensive, memoise it: `useMemo` in a component, a Reselect selector in Redux, a derived atom in Jotai, a `computed` in MobX. Memoisation is a cache of a pure computation, which is safe; a stored copy is a second source of truth, which is not.

### Q11. Where should form state live?

In the form, not in a global store. For anything beyond two fields I use react-hook-form with a zod schema: it keeps field values in refs, so typing does not re-render the whole form; it tracks dirty, touched and error states; and the schema gives both runtime validation and TypeScript types. On submit, I call a mutation (server state) and maybe update the client store (for example, the cart after "add to cart" from a configurator form).

The exceptions are drafts that must survive leaving the screen or killing the app, like a long message or an expense report. Then I persist the draft explicitly, keyed by id, and restore it into the form's default values. That is a persistence decision, not a reason to make every keystroke global.

### Q12. How do you handle state that must survive app restarts?

I treat persistence as a lifecycle with four steps: read, hydrate, write and migrate. I persist a whitelist of fields, never the whole store. Small values go to MMKV, which is synchronous through JSI, so the store can hydrate before the first render. Large or relational data goes to SQLite. Secrets go to SecureStore or Keychain and Keystore.

Every persisted shape has a version and a migration function, because the next release will rename a field and read the old JSON. I gate screens that depend on hydrated state behind a "hydrated" flag when the storage is asynchronous. And I have one "session ended" path that clears persisted user data and the query cache, so the next user never sees the previous user's data.

> [!SENIOR]
> I also decide what happens when hydration fails: corrupted JSON, a migration that throws, a schema from a newer app version after a rollback. The safe default is to log the error, discard the persisted value and start from defaults, rather than crash on launch. Crashing on launch because of persisted state is the worst class of mobile bug, because users cannot recover without reinstalling.

### Q13. How would you map Bloc and Riverpod concepts onto React Native libraries?

Bloc maps most closely to Redux Toolkit: Bloc events are Redux actions, the `on<Event>` handlers are reducers plus thunks or listener middleware for async, `BlocBuilder` is `useSelector`, `BlocSelector` and `context.select` are selectors, and `BlocListener` is the listener middleware or a `useEffect` on a selected value. Cubit, which exposes methods that emit states, maps more naturally to a Zustand store with action methods.

Riverpod maps to two things. A `Notifier` with methods is close to a Zustand store. The provider graph, where providers depend on providers and derived values update automatically, is closest to Jotai's atoms. `FutureProvider` and `AsyncNotifier` for fetched data map to TanStack Query or RTK Query. `ref.watch(p.select(...))` is a selector. `ProviderScope` overrides map to putting a store instance in Context so tests or subtrees can supply their own.

The main difference to call out is lifecycle: Riverpod's `autoDispose` and Bloc's provider-scoped lifetime are automatic, while a Zustand or Redux store is usually a module-level singleton that lives until you reset it.

### Q14. How does SwiftUI Observation differ from React's model?

Observation tracks reads. When a SwiftUI `body` reads `model.count`, the framework records that dependency and invalidates the view only when `count` changes, with no selector code. React has no read tracking: a component re-renders because its own state changed, its parent re-rendered, a context it reads changed, or an external store's selected value changed by reference.

So in React you get fine-grained updates by structure (state low in the tree, memoised children) and by selectors. MobX and Legend State bring Observation-style tracking to React: an `observer` component records which observable properties it read and re-renders only on those. That is why MobX feels familiar to SwiftUI engineers, and why it is a reasonable choice for a team with that background, at the cost of a mutable programming model that the wider React ecosystem does not default to.

### Q15. A screen with a long product list stutters whenever the cart changes. How do you investigate?

I profile first with the React DevTools Profiler to see which components rendered on a cart change, and why. The usual causes are: the list screen subscribes to the whole cart store or the whole Redux state; a selector returns a new array on every call (`items.filter(...)`); a context that holds the cart wraps the list, so every consumer re-renders; or `renderItem` is an inline function that changes identity, which defeats row memoisation.

Fixes follow the cause. Subscribe at the row level: each row selects `quantityInCart(productId)`, a number, so only the row whose quantity changed re-renders. Memoise derived collections. Move cart state out of a broad context into a store with selectors. Keep `renderItem` and row components stable, or let the React Compiler do it. Then measure again, including on a low-end Android device, because selector cost multiplied by hundreds of mounted rows shows up there first.

### Q16. When would you scope a store to a screen instead of making it global?

When the state belongs to one instance of a flow: a multi-step booking wizard, a document editor, a chat thread, or a component that can appear twice on the stack. A global singleton would be shared between two instances and leak across navigations.

The pattern is to create the store when the screen mounts and provide the instance through Context. Zustand does this with `createStore` from `zustand/vanilla` and `useStore(store, selector)`; Redux can do it with a second `Provider` and a separate context, though that is rarer; Jotai does it with a `Provider` for a scoped atom store. The store is garbage collected when the screen unmounts, tests can inject a pre-filled store, and two editors never share state. It is the React equivalent of creating a Bloc in a `BlocProvider` for one route.

### Q17. You are a new lead on a three-year-old app with Redux, Context and MobX all in use. What do you do?

First I map it, not rewrite it. I list each store, what kind of state it holds, and which screens use it. In my experience, most of the pain is server data held in client stores, so the highest-value change is moving fetched data to a single query cache, one feature at a time. That often deletes most of the Redux code.

Second, I set a written default for new code: for example, "server state in RTK Query because we already have Redux; client state in RTK slices; Context only for DI and theme; no new MobX stores". Third, I migrate legacy pieces opportunistically when a feature is touched, with tests around the behaviour, rather than as a big-bang project. I measure success by fewer bugs about stale data and faster onboarding, not by library count. A three-library app is not a crisis by itself; three libraries holding the same data is.

### Q18. What are the risks of a single global store for everything?

Coupling and performance. Every feature reads and writes one shape, so teams step on each other, refactors touch unrelated code, and persisting or resetting it is all or nothing. Every subscribed selector runs on every action anywhere in the app, so cost grows with the number of mounted subscribers. Ephemeral UI state in a global store also leaks between screen instances and survives navigation when it should not.

The mitigations are modular slices or stores per domain, server state in a query cache, UI state local or scoped to screens, and lazy injection of feature slices (`combineSlices` and `inject` in Redux Toolkit 2). A single Redux store is fine and even recommended for Redux, but its content should be small and client-owned.

## Problem solving

### Problem 1: Classify the state of a ride-booking screen

A ride-booking screen shows: a map with the user's live location and nearby drivers; a pickup and drop-off form with autocomplete; a list of ride options with prices from the server; the selected ride option; a promo code field with validation; the signed-in user and their saved payment methods; a "booking in progress" state after confirming; and a banner that the app is offline. For each, say where it lives and why.

#### Solution

| Data | Kind | Home | Reason |
| --- | --- | --- | --- |
| User live location | Device stream, high frequency | A location subscription in a hook; position on the map through a ref or shared value; a throttled copy in a store if other screens need it | Re-rendering React at GPS frequency is wasteful; the map component can update natively |
| Nearby drivers | Server state, real time | Query cache updated by a socket subscription, keyed by area | Server owns it, needs refresh and cleanup |
| Pickup and drop-off form, autocomplete text | Form state | react-hook-form, autocomplete results as a query keyed by the debounced text | Typing must not re-render the map |
| Ride options and prices | Server state | Query keyed by pickup, drop-off and time | Stale quickly; refetch on change |
| Selected ride option | Shared UI state for this flow | Screen-scoped store or state in the booking screen | Belongs to this booking instance only |
| Promo validation | Server mutation result | Mutation state, shown in the form | Short lived |
| User and payment methods | Server state (user is also a session fact) | Query for payment methods; the session store holds only the user id and auth status | Avoid duplicating the profile |
| Booking in progress | Mutation state, then navigation | Mutation status; on success navigate to a "trip" route with the trip id as a param | The trip screen loads the trip by id |
| Offline banner | Global device state | Small global store or a NetInfo hook; also fed into the query library's `onlineManager` | Many screens need it, changes rarely |

The senior addition: the selected ride option and the form are scoped to the booking flow, so leaving and re-entering the flow starts fresh, and two bookings can never share state.

### Problem 2: Build a selector-based store hook that does not loop

Using only React, write `createSelectorStore<T>()` that returns `{ getState, setState, subscribe, useSelector }`. `useSelector(selector, isEqual?)` must re-render only when the selected value changes according to `isEqual` (default `Object.is`), and must not loop when the selector returns a new object for unchanged state if `isEqual` is a shallow comparison.

#### Solution

```tsx
import { useCallback, useRef, useSyncExternalStore } from 'react';

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    Object.prototype.hasOwnProperty.call(b, k) &&
    Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

export function createSelectorStore<T>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();

  const getState = () => state;
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
  };
  const setState = (partial: Partial<T> | ((s: T) => Partial<T>)) => {
    const patch = typeof partial === 'function' ? partial(state) : partial;
    const next = { ...state, ...patch };
    if (shallowEqual(next, state)) return;        // nothing changed
    state = next;
    listeners.forEach((l) => l());
  };

  function useSelector<S>(selector: (s: T) => S, isEqual: (a: S, b: S) => boolean = Object.is): S {
    // Remember the last selection so getSnapshot can return the same reference
    // when the new selection is "equal". This is what keeps React from looping.
    const last = useRef<{ state: T; selector: (s: T) => S; selection: S } | null>(null);

    const getSnapshot = useCallback(() => {
      const current = getState();
      const prev = last.current;
      // Same state and same selector: same answer. A new selector (say, for another id) must run.
      if (prev && prev.selector === selector && Object.is(prev.state, current)) return prev.selection;
      const selection = selector(current);
      if (prev && isEqual(prev.selection, selection)) {
        last.current = { state: current, selector, selection: prev.selection };   // keep old reference
        return prev.selection;
      }
      last.current = { state: current, selector, selection };
      return selection;
    }, [selector, isEqual]);

    return useSyncExternalStore(subscribe, getSnapshot);
  }

  return { getState, setState, subscribe, useSelector };
}

// Usage: re-renders only when either field changes, even though the selector allocates.
// const { a, b } = store.useSelector((s) => ({ a: s.a, b: s.b }), shallowEqual);
```

Points an interviewer looks for: state is replaced, never mutated; `getSnapshot` returns a cached reference for equal selections; listeners are removed on unsubscribe; and you can explain that this is essentially what `useSyncExternalStoreWithSelector` (React-Redux) and `useShallow` (Zustand) do. Mutating a ref during render normally breaks the rules of React (the compiler's lint rule reports it); it is tolerable here because the ref is only a cache. The official `useSyncExternalStoreWithSelector` keeps its cache in a memoised closure and records the committed value in an effect.

### Problem 3: Fix the duplicated source of truth

This code shows a stale price after the user edits a product's price on another device and returns to the app. Explain the bug and restructure it.

```tsx
const useStore = create<{ products: Product[]; cart: { product: Product; qty: number }[] }>()((set) => ({
  products: [],
  cart: [],
}));

async function loadProducts() {
  const products = await api.getProducts();
  useStore.setState({ products });
}

function addToCart(product: Product) {
  useStore.setState((s) => ({ cart: [...s.cart, { product, qty: 1 }] }));
}
```

#### Solution

Two problems. Products are server state stored in a client store with no freshness or refetch, so they are stale until someone calls `loadProducts` again. Worse, the cart stores **whole product objects**, a second copy that never updates even when products are refetched. The cart total uses the copied price.

Restructure:

```tsx
// Server state: a query cache owns products and refetches on focus and reconnect.
export const useProduct = (id: string) =>
  useQuery({ queryKey: ['product', id], queryFn: () => api.getProduct(id), staleTime: 30_000 });

// Client state: the cart stores ids and quantities only.
type CartState = {
  qty: Record<string, number>;
  add: (id: string) => void;
};
export const useCart = create<CartState>()((set) => ({
  qty: {},
  add: (id) => set((s) => ({ qty: { ...s.qty, [id]: (s.qty[id] ?? 0) + 1 } })),
}));

// The price shown is always joined from fresh server data at read time.
function CartRow({ id }: { id: string }) {
  const qty = useCart((s) => s.qty[id] ?? 0);
  const { data: product } = useProduct(id);
  if (!product) return null;
  return <Text>{product.name} x{qty} = {formatMoney(product.priceCents * qty)}</Text>;
}

declare function formatMoney(cents: number): string;
type Product = { id: string; name: string; priceCents: number };
```

For checkout, the server recomputes the total from ids and quantities and returns the authoritative price; the client never sends prices. If the business needs "price at the time it was added", that is a deliberate, named field (`priceWhenAddedCents`) with a UI that shows the change, not an accidental stale copy.

## Recap

- Classify before you choose: local, shared UI, global client, server, form, navigation and persisted state each have a natural home.
- Server data belongs in a query cache (TanStack Query or RTK Query), not in Redux or Zustand. Removing it leaves little global client state.
- React state re-renders the owner and its subtree; Context re-renders every consumer; external stores re-render only subscribers whose selected value changed by `Object.is`.
- Every external store library is a `useSyncExternalStore` wrapper with selectors; selectors must be cheap and return stable references.
- Derived values are computed, not stored; memoise only as a cache.
- High-frequency values (scroll, gestures, animation) stay out of React state.
- Persistence is a lifecycle: whitelist, hydrate, version, migrate, reset on logout; secrets go to secure storage.
- Defaults for 2026: Zustand for small to mid teams with TanStack Query; Redux Toolkit with RTK Query for large teams that want conventions and traceability; Jotai for graph-like derived state; MobX for an Observation-style model.
- Bloc maps to Redux Toolkit, Cubit and Riverpod `Notifier` map to Zustand, Riverpod's provider graph maps to Jotai, and SwiftUI Observation maps to MobX.
