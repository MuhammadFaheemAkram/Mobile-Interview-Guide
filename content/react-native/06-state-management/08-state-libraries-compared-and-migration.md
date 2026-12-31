---
title: State Libraries Compared & Migration
summary: The same cart feature in Context with useReducer, Redux Toolkit, Zustand, Jotai and MobX side by side, how each decides what re-renders, a comparison table, how to choose for a team, and how to migrate a legacy Redux app safely.
level: senior
tags: [react-native, state-management, redux-toolkit, zustand, jotai, mobx, context, migration, architecture]
checked: 2026-12-23
---

## Overview

Senior interviews rarely ask "how do you use Zustand". They ask "which state library would you choose for this app and why", "what would you change in this legacy Redux codebase", and "how do you migrate 150 screens without stopping feature work". To answer well you need three things:

1. A **mental model of how each library decides what re-renders**, because that is where the real performance differences come from.
2. A **feel for the code each one produces** for the same feature, because that is what the team will live with.
3. A **decision and migration framework** that weighs the team, the kind of state, the existing code and the risk, rather than fashion.

This topic implements one small feature five ways, compares them, and then covers choosing and migrating. The individual libraries are covered in depth in their own topics (Context & useReducer at Scale, Redux Toolkit & RTK Query, Zustand, Jotai & Atomic State, MobX & Observable State, TanStack Query & Server State); here the focus is the comparison.

Versions assumed at the end of 2026: React 19 and React Native 0.89; Redux Toolkit 2.x with React Redux 9; Zustand 5; Jotai 3 (2.x code is identical for this feature); MobX 7 with mobx-react-lite 5 (MobX 6 code is identical for this feature); TanStack Query 5.

> [!NOTE]
> **Coming from Flutter or iOS:** a rough map. Context with `useReducer` is `InheritedWidget` plus a reducer: simple, but every dependent rebuilds. Redux Toolkit is Bloc with a single global bloc: events in, new immutable state out, everything logged. Zustand is a `Cubit` or a small `ChangeNotifier` you select from, close to Riverpod's `Notifier` with `select`. Jotai is Riverpod's provider graph. MobX is SwiftUI's `@Observable` or `flutter_mobx`. TanStack Query has no built-in Flutter or iOS equivalent; it is a cached repository with a freshness policy. GetX users will find Zustand the least surprising, but should expect more explicitness about subscriptions.

## How it works under the hood

### Three ways to decide what re-renders

Every library answers the same question: when state changes, which components must render again? There are three families of answers.

**1. Propagate a new value through the tree (Context).** A context provider holds a value. When the value changes (by reference), React re-renders **every component that reads that context**, wherever it is, regardless of which part of the value it uses. Precision comes only from splitting contexts and memoising children. The cost is proportional to the number of consumers.

**2. External store plus selectors (Redux, Zustand).** State lives outside React in a store object with `getState`, `subscribe` and an update method. Components subscribe through `useSyncExternalStore` with a **selector**. On every update, the store notifies **every subscriber**; each one runs its selector against the new state and compares the result to the previous one (with `Object.is` by default). Only components whose selected value changed re-render. The cost per update is "run every selector" plus "re-render the ones that changed". Precision is as good as your selectors: a selector that returns a new object or array every time re-renders on every update.

**3. Dependency tracking (Jotai, MobX, Legend State).** The library knows the dependency graph. Jotai builds it from atoms (`get` in read functions, and which atoms each component reads); MobX builds it at runtime from which observable properties each render touches. On an update, only dependents of the changed piece are re-evaluated, and only components whose inputs changed are notified. There are no selectors to write; precision is automatic. The costs are a runtime graph that is less explicit, and, for MobX, mutable objects that clash with memoisation assumptions such as the React Compiler's.

```mermaid
flowchart TB
  U["State update"] --> C1["Context: new provider value"]
  U --> C2["Store: notify all subscribers"]
  U --> C3["Graph: find dependents"]
  C1 --> R1["Every consumer re-renders"]
  C2 --> S["Each selector runs and compares"]
  S --> R2["Only changed selections re-render"]
  C3 --> R3["Only dependent components re-render"]
```

### Where each library keeps state and how updates are written

| | Where state lives | How you update | Change detection |
| --- | --- | --- | --- |
| Context + `useReducer` | React state of the provider component | `dispatch(action)` to a pure reducer | Reference of context value |
| Redux Toolkit | One external store | `dispatch(action)`; slice reducers written with Immer "mutations" that produce immutable updates | Selector result by reference |
| Zustand | One or more external stores | `set(partial)` or `set(fn)` with immutable updates | Selector result by reference (or `useShallow`) |
| Jotai | A store holding atom values | `set(atom, value)` or action atoms | Atom value by `Object.is`, graph propagation |
| MobX | Observable objects and classes | Mutate inside actions | Intercepted property writes, tracked reads |

### The React Compiler changes the comparison slightly

React Compiler 1.0 memoises components and values automatically based on whether their inputs changed by reference. Libraries with **immutable snapshots** (Redux, Zustand, Jotai, Context with reducers) fit this perfectly: a changed value is a new reference. **Interior-mutable** libraries keep the same reference while contents change; the React documentation calls out MobX's `observer` as a pattern that breaks memoisation assumptions and recommends `"use no memo"` for those components. Legend State's documentation says its older `use$` hook is not compatible with the compiler and recommends `useValue`. If a team plans to enable the compiler, that is now a real input to library choice.

## Code examples

### The feature

A product list where each row has an "Add" button and shows its quantity, a cart badge in the header showing the total item count, and a cart summary showing the total price. Requirements:

- Adding product A re-renders row A, the badge and the summary, but **not** row B.
- The badge must not re-render when a quantity changes in a way that leaves the count the same (for example, replacing one item with another in a single update), and must not re-render when unrelated state (a promo banner flag) changes.
- Total price and count are **derived**, never stored.

Shared types and data:

```typescript
// features/cart/types.ts
export type Product = { id: string; title: string; price: number };
export type CartLines = Record<string, number>; // productId to quantity

export const PRODUCTS: Product[] = [
  { id: 'p1', title: 'Helmet', price: 49 },
  { id: 'p2', title: 'Gloves', price: 19 },
  { id: 'p3', title: 'Lock', price: 29 },
];

export const priceOf = (id: string) => PRODUCTS.find((p) => p.id === id)?.price ?? 0;
```

### 1. Context and `useReducer`

```tsx
// features/cart/context/CartContext.tsx
import { createContext, use, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import { priceOf, type CartLines } from '../types';

type CartAction =
  | { type: 'add'; productId: string }
  | { type: 'remove'; productId: string }
  | { type: 'clear' };

function cartReducer(state: CartLines, action: CartAction): CartLines {
  switch (action.type) {
    case 'add':
      return { ...state, [action.productId]: (state[action.productId] ?? 0) + 1 };
    case 'remove': {
      const { [action.productId]: _removed, ...rest } = state;
      return rest;
    }
    case 'clear':
      return {};
  }
}

// Two contexts: dispatch is stable, so components that only dispatch never re-render.
const CartStateContext = createContext<CartLines | null>(null);
const CartDispatchContext = createContext<Dispatch<CartAction> | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, dispatch] = useReducer(cartReducer, {});
  return (
    <CartDispatchContext value={dispatch}>
      <CartStateContext value={lines}>{children}</CartStateContext>
    </CartDispatchContext>
  );
}

export function useCartDispatch() {
  const dispatch = use(CartDispatchContext);
  if (!dispatch) throw new Error('CartProvider missing');
  return dispatch;
}

function useCartLines() {
  const lines = use(CartStateContext);
  if (!lines) throw new Error('CartProvider missing');
  return lines;
}

// Every hook below reads the whole lines object, so every consumer re-renders on every change.
export const useQuantity = (id: string) => useCartLines()[id] ?? 0;
export const useCartCount = () => Object.values(useCartLines()).reduce((a, b) => a + b, 0);
export function useCartTotal() {
  const lines = useCartLines();
  return useMemo(() => Object.entries(lines).reduce((sum, [id, q]) => sum + priceOf(id) * q, 0), [lines]);
}
```

**Verdict for the requirements:** adding product A re-renders **every row**, the badge and the summary, because they all consume `CartStateContext`. The badge re-renders even when the count is unchanged. Splitting into more contexts helps only partly (there is no per-row context without a provider per row). Context is fine for small, low-frequency state (theme, auth session, feature flags) and the wrong tool for this feature at scale. Context selectors (a `useContextSelector` pattern) exist only in third-party libraries.

### 2. Redux Toolkit

```typescript
// features/cart/redux/cartSlice.ts
import { createSelector, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { priceOf, type CartLines } from '../types';

type CartState = { lines: CartLines; promoBannerVisible: boolean };
const initialState: CartState = { lines: {}, promoBannerVisible: true };

export const cartSlice = createSlice({
  name: 'cart',
  initialState,
  reducers: {
    // Immer lets reducers "mutate" a draft; the result is a new immutable state.
    added(state, action: PayloadAction<string>) {
      state.lines[action.payload] = (state.lines[action.payload] ?? 0) + 1;
    },
    removed(state, action: PayloadAction<string>) {
      delete state.lines[action.payload];
    },
    cleared(state) {
      state.lines = {};
    },
    promoBannerDismissed(state) {
      state.promoBannerVisible = false;
    },
  },
  selectors: {
    selectLines: (state) => state.lines,
    selectQuantity: (state, id: string) => state.lines[id] ?? 0,
  },
});

export const { added, removed, cleared, promoBannerDismissed } = cartSlice.actions;
export const { selectLines, selectQuantity } = cartSlice.selectors;

// Derived values: return primitives, so useSelector's Object.is check cuts re-renders.
// createSelector memoises the computation on the lines reference.
export const selectCartCount = createSelector([selectLines], (lines) =>
  Object.values(lines).reduce((a, b) => a + b, 0),
);
export const selectCartTotal = createSelector([selectLines], (lines) =>
  Object.entries(lines).reduce((sum, [id, q]) => sum + priceOf(id) * q, 0),
);
```

```tsx
// app/store.ts and typed hooks
import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector } from 'react-redux';
import { cartSlice } from '@/features/cart/redux/cartSlice';

export const store = configureStore({ reducer: { [cartSlice.reducerPath]: cartSlice.reducer } });
export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
export const useAppSelector = useSelector.withTypes<RootState>();
export const useAppDispatch = useDispatch.withTypes<AppDispatch>();
```

```tsx
// features/cart/redux/components.tsx
import { memo } from 'react';
import { Button, Text, View } from 'react-native';
import { useAppDispatch, useAppSelector } from '@/app/store';
import { added, selectCartCount, selectCartTotal, selectQuantity } from './cartSlice';
import type { Product } from '../types';

export const ProductRow = memo(function ProductRow({ product }: { product: Product }) {
  const quantity = useAppSelector((s) => selectQuantity(s, product.id)); // a number: precise
  const dispatch = useAppDispatch();
  return (
    <View style={{ flexDirection: 'row' }}>
      <Text style={{ flex: 1 }}>{product.title} x{quantity}</Text>
      <Button title="Add" onPress={() => dispatch(added(product.id))} />
    </View>
  );
});

export function CartBadge() {
  const count = useAppSelector(selectCartCount);
  return <Text>{count}</Text>;
}

export function CartSummary() {
  const total = useAppSelector(selectCartTotal);
  return <Text>Total {total.toFixed(2)}</Text>;
}
// App root: <Provider store={store}>...</Provider> from react-redux.
```

**Verdict:** meets every requirement. Row B's selector returns the same number, so it does not re-render; the badge re-renders only when the count changes; dismissing the promo banner changes `lines`' sibling, so no cart selector result changes. Cost: on **every** dispatch, every mounted `useSelector` runs its selector, which is cheap here but adds up with thousands of subscribers and expensive selectors. You get the action log, time travel, and a uniform pattern every Redux developer recognises.

### 3. Zustand

```typescript
// features/cart/zustand/cartStore.ts
import { create } from 'zustand';
import { priceOf, type CartLines } from '../types';

type CartStore = {
  lines: CartLines;
  promoBannerVisible: boolean;
  add: (id: string) => void;
  remove: (id: string) => void;
  clear: () => void;
};

export const useCartStore = create<CartStore>()((set) => ({
  lines: {},
  promoBannerVisible: true,
  // Actions live in the store; updates are immutable.
  add: (id) => set((s) => ({ lines: { ...s.lines, [id]: (s.lines[id] ?? 0) + 1 } })),
  remove: (id) =>
    set((s) => {
      const { [id]: _removed, ...rest } = s.lines;
      return { lines: rest };
    }),
  clear: () => set({ lines: {} }),
}));

// Selectors as plain functions returning primitives.
export const selectQuantity = (id: string) => (s: CartStore) => s.lines[id] ?? 0;
export const selectCount = (s: CartStore) => Object.values(s.lines).reduce((a, b) => a + b, 0);
export const selectTotal = (s: CartStore) =>
  Object.entries(s.lines).reduce((sum, [id, q]) => sum + priceOf(id) * q, 0);
```

```tsx
// features/cart/zustand/components.tsx
import { memo } from 'react';
import { Button, Text, View } from 'react-native';
import { selectCount, selectQuantity, selectTotal, useCartStore } from './cartStore';
import type { Product } from '../types';

export const ProductRow = memo(function ProductRow({ product }: { product: Product }) {
  const quantity = useCartStore(selectQuantity(product.id));
  const add = useCartStore((s) => s.add); // functions in the store are stable references
  return (
    <View style={{ flexDirection: 'row' }}>
      <Text style={{ flex: 1 }}>{product.title} x{quantity}</Text>
      <Button title="Add" onPress={() => add(product.id)} />
    </View>
  );
});

export const CartBadge = () => <Text>{useCartStore(selectCount)}</Text>;
export const CartSummary = () => <Text>Total {useCartStore(selectTotal).toFixed(2)}</Text>;

// Outside React (a deep link handler, a push notification):
// useCartStore.getState().add('p1')
```

**Verdict:** meets every requirement with the same mechanism as Redux (selectors through `useSyncExternalStore`) and much less ceremony: no provider, no action types, no dispatch. The total is recomputed on every store update in each subscribed summary (cheap here; for expensive derivations, memoise or store derived inputs). In Zustand 5, a selector that returns a new object or array each time does not just cause extra renders: it loops and crashes with "Maximum update depth exceeded"; wrap such selectors with `useShallow`. Middleware adds persistence (`persist` with `createJSONStorage`) and Immer; the `devtools` middleware needs a browser extension, so on React Native use a DevTools plugin instead.

### 4. Jotai

```typescript
// features/cart/jotai/atoms.ts
import { atom } from 'jotai';
import { atomFamily } from 'jotai-family'; // Jotai 2: from 'jotai/utils'
import { priceOf, type CartLines } from '../types';

const linesAtom = atom<CartLines>({});
export const promoBannerVisibleAtom = atom(true); // independent atom: cannot affect cart readers

// Per-product read atom: derived from lines, so a row depends only on its own quantity value.
export const quantityFamily = atomFamily((id: string) => atom((get) => get(linesAtom)[id] ?? 0));

export const cartCountAtom = atom((get) => Object.values(get(linesAtom)).reduce((a, b) => a + b, 0));
export const cartTotalAtom = atom((get) =>
  Object.entries(get(linesAtom)).reduce((sum, [id, q]) => sum + priceOf(id) * q, 0),
);

// Action atoms are the public write API.
export const addAtom = atom(null, (get, set, id: string) => {
  const lines = get(linesAtom);
  set(linesAtom, { ...lines, [id]: (lines[id] ?? 0) + 1 });
});
export const clearAtom = atom(null, (_get, set) => set(linesAtom, {}));
```

```tsx
// features/cart/jotai/components.tsx
import { memo } from 'react';
import { Button, Text, View } from 'react-native';
import { useAtomValue, useSetAtom } from 'jotai';
import { addAtom, cartCountAtom, cartTotalAtom, quantityFamily } from './atoms';
import type { Product } from '../types';

export const ProductRow = memo(function ProductRow({ product }: { product: Product }) {
  const quantity = useAtomValue(quantityFamily(product.id));
  const add = useSetAtom(addAtom); // does not subscribe
  return (
    <View style={{ flexDirection: 'row' }}>
      <Text style={{ flex: 1 }}>{product.title} x{quantity}</Text>
      <Button title="Add" onPress={() => add(product.id)} />
    </View>
  );
});

export const CartBadge = () => <Text>{useAtomValue(cartCountAtom)}</Text>;
export const CartSummary = () => <Text>Total {useAtomValue(cartTotalAtom).toFixed(2)}</Text>;
```

**Verdict:** meets every requirement. When `linesAtom` changes, Jotai recomputes only **mounted** dependents; row B's quantity atom recomputes to the same number and stops propagation, so row B is not notified. The count and total are each computed once per change, no matter how many components read them (unlike a selector that runs per subscriber). The promo flag is a separate atom, so it cannot touch cart readers at all. The family's params are bounded by the catalogue here; with unbounded ids you would evict them.

### 5. MobX

```typescript
// features/cart/mobx/CartStore.ts
import { makeAutoObservable } from 'mobx';
import { priceOf } from '../types';

export class CartStore {
  // An observable Map tracks reads per key: reading lines.get('p1') depends on 'p1' only.
  lines = new Map<string, number>();
  promoBannerVisible = true;

  constructor() {
    makeAutoObservable(this, {}, { autoBind: true });
  }

  quantityOf(id: string) {
    return this.lines.get(id) ?? 0;
  }

  get count() {
    let n = 0;
    for (const q of this.lines.values()) n += q;
    return n;
  }

  get total() {
    let sum = 0;
    for (const [id, q] of this.lines) sum += priceOf(id) * q;
    return sum;
  }

  add(id: string) {
    this.lines.set(id, this.quantityOf(id) + 1); // mutation inside an action
  }

  clear() {
    this.lines.clear();
  }
}

export const cartStore = new CartStore(); // or provided through context, see the MobX topic
```

```tsx
// features/cart/mobx/components.tsx
'use no memo'; // React Compiler opt-out for observer components in this file
import { Button, Text, View } from 'react-native';
import { observer } from 'mobx-react-lite';
import { cartStore } from './CartStore';
import type { Product } from '../types';

export const ProductRow = observer(function ProductRow({ product }: { product: Product }) {
  // This render reads lines.get(product.id) only, so only that key's changes re-render it.
  return (
    <View style={{ flexDirection: 'row' }}>
      <Text style={{ flex: 1 }}>{product.title} x{cartStore.quantityOf(product.id)}</Text>
      <Button title="Add" onPress={() => cartStore.add(product.id)} />
    </View>
  );
});

// count and total are computed: cached while observed, recomputed once per change,
// and observers are notified only if the value actually changed.
export const CartBadge = observer(() => <Text>{cartStore.count}</Text>);
export const CartSummary = observer(() => <Text>Total {cartStore.total.toFixed(2)}</Text>);
```

**Verdict:** meets every requirement with the least code and no selectors. Observable maps track reads per key, so row B never depends on row A's entry. Computed values give the same "compute once, cut propagation when equal" behaviour as Jotai's derived atoms. The costs: every reading component must be an `observer` (forget one and it silently stops updating), mutation is the model so time-travel and action logs are not built in, and the components need the React Compiler opt-out shown above.

### Side-by-side summary of the five implementations

| | Context + `useReducer` | Redux Toolkit | Zustand | Jotai | MobX |
| --- | --- | --- | --- | --- | --- |
| Row B re-renders when A changes | Yes | No | No | No | No |
| Badge re-renders on unrelated state | Yes, if same context | No | No | No | No |
| Derived values computed | Per consumer, per render | Once per change, shared by all subscribers through `createSelector` | Per subscriber per update | Once per change | Once per change, cached while observed |
| Lines of code for this feature (rough) | Medium | Highest | Low | Low | Lowest |
| Provider needed | Yes | Yes | No | Optional | No (context optional) |
| Access outside React | No | `store.getState()`, `dispatch` | `useStore.getState()` | `store.get` and `store.set` | Direct object access |
| Built-in action log and time travel | No | Yes (Redux DevTools, through a plugin on React Native) | Via a DevTools plugin | Via Jotai DevTools | Via MobX tools, no time travel by default |

### The broader comparison table

| Criterion | Context + `useReducer` | Redux Toolkit | Zustand | Jotai | MobX | TanStack Query |
| --- | --- | --- | --- | --- | --- | --- |
| Kind of state it is for | Small, low-frequency shared state | Large client state with auditability | Small to large client state | Fine-grained, derived client state | Domain models, complex client logic | Server state only |
| Mental model | Reducer and propagation | Single store, events, reducers | Hook-able store with actions | Atom graph | Observable objects | Async cache with freshness |
| Re-render precision | Coarse (all consumers) | Selector-based | Selector-based | Automatic per atom | Automatic per property | Tracked result properties, `select` |
| Boilerplate | Low to medium | Medium (low for RTK versus old Redux) | Very low | Low | Very low | Low |
| Async | In effects or outside | Thunks, listeners, RTK Query | Plain async actions | Async atoms, Suspense | `flow`, `runInAction` | Its whole purpose |
| Devtools | React DevTools only | Best in class | Via a React Native DevTools plugin | Jotai DevTools | MobX devtools, `spy` | TanStack Query devtools and plugins |
| Persistence | Manual | `redux-persist` or custom | `persist` middleware | `atomWithStorage` | Custom reaction, MST snapshots | Persist client plugin |
| Testing | Reducer unit tests, render with provider | Reducers and selectors as pure functions | Store as plain object, reset per test | Fresh store per test | Class instances with fake dependencies | Fresh client per test, mock network |
| React Compiler fit | Natural | Natural | Natural | Natural | Needs `"use no memo"` on observers | Natural |
| Learning curve for React newcomers | Lowest | Medium | Low | Medium (derived and async atoms) | Low to start, high to master at scale | Medium |
| Bundle impact | None | Medium | Tiny | Small | Medium (MobX 7 core about 14 KB gzip) | Medium |

## Pitfalls and interview traps

> [!TRAP]
> **"Context is a state management library."** Context is a dependency injection mechanism: it passes a value down the tree. Paired with `useReducer` it manages state, but it has no selectors, so every consumer re-renders on every change. Saying "we use Context instead of Redux for everything" in a large app is a red flag unless you explain the splitting strategy and the update frequency.

> [!TRAP]
> **Selectors that return new references.** `useSelector((s) => s.items.filter(...))` in Redux, or `useStore((s) => ({ a: s.a, b: s.b }))` in Zustand, returns a new array or object on every update, so the component re-renders on every dispatch in the whole app (in Zustand 5 it does not even get that far: it loops and crashes with "Maximum update depth exceeded"). Return primitives, memoise with `createSelector`, or use `shallowEqual` and `useShallow`.

> [!TRAP]
> **Benchmarks without context.** "Library X is faster" is meaningless without the workload. For most screens, all of these libraries are fast enough; the differences show with very frequent updates (drag, scroll-linked state, sockets at high frequency) and many subscribers. For truly per-frame values, none of them is right: use Reanimated shared values on the UI thread.

> [!TRAP]
> **Putting server data in the client store "because we already have Redux".** Then you rebuild caching, loading flags, retries and invalidation by hand. Use RTK Query if you are committed to Redux, or TanStack Query, and keep the store for client state.

> [!WARNING]
> **Two libraries for the same kind of state.** A codebase where some screens keep the session in Redux, others in Zustand and others in context has three sources of truth that drift. Mixing libraries is fine when each owns a different kind of state (server cache, client store, form state); it is not fine for the same kind.

> [!SENIOR]
> The senior answer frames the choice by **kind of state first, library second**: server state in a server cache, form state in a form library, navigation state in the router, ephemeral UI state local, and only the small remainder of shared client state in a store. Then the store choice is driven by team skills, the need for auditability, compiler plans and existing code, and it matters far less than people think once server state is out. Most "state management problems" in React Native codebases are actually "server data in the wrong place" problems.

## Interview questions

### Q1. How do you choose a state management approach for a new React Native app?

I start by classifying state, because different kinds need different tools. Server data (profiles, lists, orders) goes in a server-state cache, TanStack Query or RTK Query. Form state goes in a form library such as react-hook-form. Navigation state lives in the router and screen params. Ephemeral UI state (a toggle, an input value) stays local with `useState`. What remains is shared client state: session, preferences, a cart before checkout, a multi-step flow.

For that remainder, I choose by team and needs. A small team that wants minimal ceremony: Zustand. Lots of fine-grained derived state, or a Suspense-heavy codebase: Jotai. A large organisation that values uniform patterns, action logs and strict data flow, or already has Redux: Redux Toolkit. A team modelling a rich domain with class-based models and comfortable with reactive programming: MobX, with the React Compiler caveat. I write the decision down as an architecture decision record so it is not re-litigated in every pull request.

### Q2. Explain the three ways libraries decide what re-renders.

First, propagation: Context holds a value, and when its reference changes every consumer re-renders, regardless of what part it uses. Precision comes only from splitting contexts.

Second, external store with selectors: Redux and Zustand keep state outside React and notify every subscriber on every change; each subscriber reruns its selector and re-renders only if the result changed by `Object.is`. Precision depends on selector quality, and the per-update cost grows with the number of subscribers.

Third, dependency tracking: Jotai and MobX know which pieces of state each derivation and component depends on, either through an explicit atom graph or through runtime read tracking. On a change, only dependents are recomputed and only affected components are notified, with derived values computed once rather than per subscriber. Precision is automatic; the cost is a less explicit graph and, for MobX, mutable objects.

### Q3. In the cart example, why does the Context version re-render every row while Redux does not?

In the Context version every row calls `useQuantity`, which reads the whole `lines` object from `CartStateContext`. Adding product A produces a new `lines` object, the provider's value changes, and React re-renders every component that consumes that context: every row, the badge and the summary. Each row's own quantity might be unchanged, but Context has no way to know which part a consumer cares about.

In the Redux version each row subscribes with `useSelector(s => selectQuantity(s, id))`, which returns a number. After the dispatch, React Redux runs each row's selector against the new state: row B's selector returns the same number, `Object.is` matches, and row B is skipped. Only row A, the badge and the summary see changed values. The mechanism is `useSyncExternalStore` with a selector, which Context does not offer.

### Q4. Redux Toolkit or Zustand for a 20-engineer team?

Both work; the deciding factors are explicitness and existing code. Redux Toolkit gives a single store, actions as named events, reducers that are pure and easily tested, the best devtools with an action log and time travel, RTK Query for server state in the same tool, and a pattern that every React engineer recognises. That uniformity is valuable with 20 people and frequent onboarding, and the extra code is small compared with old Redux.

Zustand gives far less ceremony, no provider, direct access outside React, and stores that can be split per feature. With 20 engineers the risk is inconsistency: everyone writes stores slightly differently, actions call other stores' internals, and there is no event log to debug flows. I would choose Zustand if the team writes a short convention (store per feature, actions inside the store, selectors exported, no cross-store mutation, a DevTools plugin in development), and Redux Toolkit if the team cannot enforce conventions or needs auditability, for example in a payments or regulated product.

### Q5. When is Jotai a better fit than Zustand?

When state is many small interdependent pieces with lots of derived values. Examples: a form builder, a map screen with layers, filters and selection, a photo editor, a configurator where options constrain each other. In Zustand you write selectors for every derived value and each one runs per subscriber per update; mistakes return new references and cause re-renders. In Jotai, each derived value is an atom computed once per change and cut off when equal, and components subscribe to exactly the atoms they read.

Jotai also integrates with Suspense naturally through async atoms. Zustand is better when state is a few cohesive objects with clear actions, when much code outside React needs access, or when the team prefers a store-and-actions model similar to a Cubit or a view model.

### Q6. When would you choose MobX in 2026, given the React Compiler?

When the domain is rich and naturally object-oriented, for example an offline editor with documents, sections and validation rules, or a trading or dispatch console with many interrelated entities, and the team is comfortable with reactive programming. MobX gives precise updates and cached derived values with very little code, and MST adds snapshots and undo if needed.

The compiler question is real: the React documentation lists MobX `observer` components as breaking memoisation assumptions and recommends `"use no memo"`. So with MobX I either keep the compiler off for observer components or opt them out explicitly, and I accept that part of the app will not get automatic memoisation. If the team's plan is "turn the compiler on everywhere and stop writing `useMemo`", an immutable-snapshot library is the simpler path. I would not choose MobX for a team new to React that needs a uniform, explicit pattern.

### Q7. What does this print when "Add" is pressed once for product p1?

```tsx
const useCart = create<{ lines: Record<string, number>; add: (id: string) => void }>()((set) => ({
  lines: {},
  add: (id) => set((s) => ({ lines: { ...s.lines, [id]: (s.lines[id] ?? 0) + 1 } })),
}));

function Badge() {
  const { lines } = useCart();
  console.log('Badge render');
  return <Text>{Object.keys(lines).length}</Text>;
}

function AddButton() {
  const add = useCart((s) => s.add);
  console.log('Button render');
  return <Button title="Add" onPress={() => add('p1')} />;
}
```

On mount it prints `Badge render` and `Button render`. After the press it prints `Badge render` only.

`Badge` calls `useCart()` with no selector, which subscribes to the whole state object; any update produces a new state object, so `Badge` re-renders on every change in the store, including changes that do not affect `lines`. Here `lines` did change, so the re-render is justified, but if the store later gains unrelated fields, `Badge` will re-render on those too. `AddButton` selects `s.add`, a function whose reference never changes, so it does not re-render. The fix for `Badge` is a selector returning a primitive: `useCart((s) => Object.keys(s.lines).length)`.

### Q8. What is wrong with this Redux selector usage, and how do you fix it?

```tsx
function DriverList() {
  const onlineDrivers = useAppSelector((s) => s.drivers.list.filter((d) => d.online));
  return <FlatList data={onlineDrivers} renderItem={({ item }) => <DriverRow driver={item} />} />;
}
```

`filter` returns a new array on every call. React Redux runs this selector after every dispatch anywhere in the app, gets a new array reference, and re-renders `DriverList`, which hands `FlatList` new data and re-renders visible rows. In a ride-hailing app with location updates dispatched every second, the list re-renders constantly even when no driver's online status changed. React Redux also warns in development when a selector returns a different reference for the same input.

The fix is a memoised selector: `const selectOnlineDrivers = createSelector([(s: RootState) => s.drivers.list], (list) => list.filter((d) => d.online))`. It returns the same array reference until `drivers.list` changes. Better still, structure state so high-frequency location updates live in a separate slice from the driver list, or outside the store entirely (in a ref or a Reanimated shared value), so unrelated components are not notified at all.

### Q9. How do you migrate a legacy Redux app (hand-written reducers, `connect`, sagas, redux-persist) to modern patterns?

Incrementally, never as a rewrite, with a target architecture agreed first. Step one is Redux Toolkit as a drop-in: replace `createStore` with `configureStore` (same store, adds Immer, serialisability and immutability checks in development, and devtools). Existing reducers keep working; new code uses `createSlice`. Step two, one slice at a time, convert hand-written reducers to slices, with existing reducer tests as the safety net, and replace `connect` with `useSelector` and `useDispatch` hooks as screens are touched.

Step three, and usually the biggest win, move server data out: each slice that caches API responses with loading flags becomes RTK Query endpoints or TanStack Query queries, and the slice is deleted. Sagas that only fetch disappear with it; sagas that orchestrate real workflows become listener middleware or stay as sagas if they are stable. Step four, redux-persist: keep the persisted keys and versions compatible, and write a migration so users do not lose state on upgrade. Throughout, I track progress per slice in a dashboard, freeze new legacy patterns with lint rules, and measure bundle size and re-render counts before and after.

### Q10. How would you migrate from Redux to Zustand or Jotai without a big bang?

Strangler pattern by feature. Pick a feature whose state is mostly self-contained, implement its state in the new library behind the same custom hooks the screens already use (`useCart`, `useCartCount`), and switch the hook implementation. Screens do not change.

For state that both worlds need during the transition, one side owns it and the other reads through a bridge. For example, the auth token stays in Redux until the end; a Zustand store or a Jotai atom subscribes to the Redux store (`store.subscribe`) and mirrors the token read-only, or vice versa. Never let both write the same piece of state. I add a lint rule that forbids new slices, migrate feature by feature with tests on the hooks, and remove the Redux provider when the last slice is gone. Before starting I confirm the motivation is real: if the pain was server data in Redux, moving it to a server cache may remove most of the store and make the library migration unnecessary.

### Q11. How do you decide between storing derived data and computing it?

Compute it, almost always. Stored derived data must be kept in sync by every code path that changes its inputs, which is exactly where bugs come from (the cart total that did not update after removing an item). Every library here has a good derivation mechanism: `createSelector` in Redux, selectors in Zustand, derived atoms in Jotai, computed values in MobX, `select` in TanStack Query.

I store derived data only when computing it is expensive and its inputs change rarely compared with reads, and even then I prefer memoised derivation (which is effectively a cache with automatic invalidation). Or when the derived value must be persisted or sent somewhere as a snapshot, such as a frozen order total at checkout, at which point it is no longer derived: it is a new fact with its own lifecycle.

### Q12. What are the performance characteristics at scale, for example 2,000 subscribed components and frequent updates?

With Context, every consumer of the changed context re-renders: unusable at that scale for frequent updates.

With Redux or Zustand, every update runs all 2,000 selectors. If each is a cheap property read, that is fine (microseconds each); if some are expensive or return new references, it becomes the bottleneck, and re-renders multiply. Mitigations: memoised selectors, primitives, splitting stores (Zustand) so unrelated subscribers are not notified, and moving high-frequency state out of the store.

With Jotai or MobX, an update touches only the dependents of what changed; derived values compute once regardless of how many components read them. They scale better for many subscribers with frequent, local updates. The honest caveat: for per-frame updates such as gestures, scroll position or animation, none of them is the right tool, because each update goes through React rendering on the JS thread. Those values belong in Reanimated shared values on the UI thread.

### Q13. How does the choice of state library affect testing?

Redux reducers and selectors are pure functions: the easiest code in the app to unit test, no React needed. Zustand stores are plain objects with actions: create the store, call actions, assert `getState()`, and reset state between tests (Zustand documents a mock pattern for this). Jotai atoms are tested against a fresh `createStore()` per test, with `store.set` and `store.get`, also without React. MobX stores are classes with injected dependencies, which makes them easy to construct with fakes, but tests must remember that reactions are synchronous and must be disposed. Context reducers are testable as pure functions, but anything else requires rendering the provider.

In all cases, component tests render with a real store configured for the scenario, not with the library mocked, and server data is mocked at the network layer with MSW. The library that makes testing hardest is the one where state is a global singleton with no reset, which is a design choice, not a library property.

### Q14. What signals tell you a codebase's state management needs to change?

Concrete symptoms, not fashion. Loading flags and error fields duplicated in every slice, and data that does not refresh after mutations: server state is in the client store. Components re-rendering on every keystroke anywhere in the app: coarse Context or bad selectors. Bugs where two screens show different values for the same thing: duplicated sources of truth. Onboarding taking weeks because every feature does state differently: no convention. Sagas or effects chains nobody can follow: orchestration is in the wrong place. Very slow tests because every test needs the whole store: global singletons with no injection.

Each symptom has a targeted fix that may not involve changing libraries at all: moving server data to a cache, splitting contexts, memoising selectors, writing a convention, or extracting a state machine. I change libraries only when the library itself prevents the fix.

### Q15. How do you handle state shared between React Native and native code, for example a brownfield app?

The state library lives in JavaScript, so native screens cannot subscribe to it directly. The rule I use is one owner per piece of state. If native code owns it (for example a native auth SDK or a native player), JavaScript mirrors it through a Turbo Native Module that exposes getters and emits events, and the JS store updates from those events; JS never writes it directly but calls native methods. If JavaScript owns it, native reads it through a module method and subscribes to an event emitted from the store's subscription (`store.subscribe`, `store.sub`, a MobX `reaction`).

Libraries with an external store API make this easier: Zustand's `getState` and `subscribe`, Redux's `subscribe`, Jotai's `store.sub`. Context-based state cannot be reached outside the React tree at all, which is one more reason not to use it for app-wide state in brownfield apps. Brownfield integration is covered in its own topic.

### Q16. A team asks you to standardise state management across five React Native apps in a company. What do you propose?

A layered standard rather than one library for everything. Server state: TanStack Query everywhere (or RTK Query if all five are already Redux), with shared query key conventions and a shared API client package with auth refresh and error mapping. Forms: react-hook-form with zod. Client state: one recommended library, chosen by the majority's existing code and skills, with a short guide, a reference feature and lint rules; I would usually pick Zustand for its low ceremony, or Redux Toolkit if most apps already use Redux. Local state stays local.

Then the enablement: a shared package with persistence adapters (MMKV, secure storage), devtools setup, testing utilities (fresh stores and query clients per test), and an architecture decision record explaining why. Existing apps migrate opportunistically, feature by feature, not on a deadline. I measure success by consistency in code review and onboarding time, not by how quickly the old library disappears.

### Q17. How does Redux Toolkit compare with Bloc, and Zustand with Riverpod, in precise terms?

Redux Toolkit and Bloc share the event-driven, unidirectional model: actions or events go in, a pure function produces new immutable state, and devtools can log every transition. Differences: Redux typically uses one global store composed of slices, while Bloc encourages many blocs scoped to features and widgets; Redux reducers are synchronous and side effects live in thunks, listener middleware or RTK Query, while a Bloc's event handlers can be async and emit several states; and React Redux uses selectors for precise rebuilds where Bloc uses `buildWhen` and `BlocSelector`.

Zustand compared with Riverpod: a Zustand store with actions is like a Riverpod `Notifier` with methods, and `useStore(selector)` is like `ref.watch(provider.select(...))`. But Zustand stores are module-level singletons with no dependency graph, no automatic disposal and no compile-time provider overrides; dependencies between stores are manual. Jotai is the closer match to Riverpod's graph. I mention these mappings when explaining choices to mixed Flutter and React Native teams, because they shorten the learning curve.

### Q18. What are the risks of migrating state management, and how do you de-risk it?

Risks: behavioural regressions in edge cases (state that was implicitly reset by a reducer on logout and is now kept), persisted state incompatibility (users lose carts or settings after the update), performance regressions on low-end Android devices, a long period with two patterns that confuses the team, and a migration that stalls half-way and doubles the maintenance cost.

De-risking: characterisation tests on the existing behaviour before changing anything (especially logout, deep links and app restart flows); migrating behind stable custom hooks so screens do not change; persisted-state migrations tested with real snapshots from production builds; feature flags or staged rollouts with OTA updates so a problem can be rolled back quickly; profiling on a real low-end device before and after; lint rules that freeze the old pattern; and explicit milestones with an owner, so the migration either finishes or is deliberately stopped. OTA and rollout strategy are covered in the delivery topics.

## Problem solving

### Problem 1: Choose the state architecture for three apps

For each app, propose where each kind of state lives and justify the client store choice.

1. A food delivery app: menus, cart, checkout, live order tracking, 12 engineers, previously native iOS and Android developers.
2. A collaborative whiteboard: hundreds of shapes, selection, multi-select drag, undo and redo, real-time sync.
3. An internal field inspection app: offline forms, photo uploads, sync when online, 4 engineers.

#### Solution

**Food delivery.** Menus, restaurants, order history and live order status in TanStack Query (live status updated from a socket with `setQueryData`, polling as fallback). Checkout form in react-hook-form with zod. Cart in a client store, persisted with MMKV, because it must survive restarts and is shared across many screens. Store choice: Zustand, with a written convention, because the team comes from native view models and Cubit-like stores map well, ceremony is low, and the cart is a small cohesive object. Redux Toolkit is a valid alternative if the organisation wants an action log for support investigations.

**Whiteboard.** Shapes and selection form many small, interdependent pieces with lots of derived state (bounding boxes, selection handles, alignment guides). Jotai with an `atomFamily` per shape, or MobX with observable shape models; MobX with MST is attractive here because snapshots and JSON patches give undo and redo and a natural sync format. Drag positions during a gesture live in Reanimated shared values and are committed to the store on gesture end, so the store is not updated at frame rate. Sync uses a dedicated layer (CRDT or operation log) that writes into the store, not TanStack Query, because this is collaborative client state rather than cached server state.

**Field inspection.** The source of truth is a local SQLite database with an outbox for sync, because forms and photos must survive days offline and conflicts must be resolved. React reads from the database through reactive queries. TanStack Query for the few online-only reads (reference data), with persistence. Client store: little or none; local state and context for the current inspection session are enough with four engineers. Adding a store library here would add concepts without solving the hard problem, which is sync.

### Problem 2: Plan the migration of a legacy app

A 6-year-old React Native app uses Redux with hand-written reducers (40 slices), `connect` in 300 components, redux-saga for everything including simple fetches, and redux-persist for the whole store. Re-renders are high, new engineers struggle, and the team wants Zustand. Write the migration plan.

#### Solution

1. **Diagnose before choosing.** Classify the 40 slices. Typically 25 or more hold API responses with loading and error flags (server state), a handful hold real client state (session, settings, cart, onboarding progress), and a few are UI flags that should be local. Measure re-renders on key screens and find the top causes (usually unmemoised selectors in `mapStateToProps` and whole-store persistence writes).

2. **Stabilise on Redux Toolkit first.** Replace `createStore` with `configureStore`. This is low risk, gives devtools and development checks, and lets every remaining step happen incrementally. Add lint rules: no new hand-written reducers, no new `connect`.

3. **Move server state out (the biggest win).** Introduce TanStack Query with focus and online managers. Per feature, replace the slice and its fetch saga with queries and mutations, delete the slice, and remove it from the persist whitelist (persist the query cache separately, filtered). Each feature is one pull request with tests on the screens.

4. **Decide the client store with what is left.** With only 6 to 8 client slices remaining, revisit whether Zustand is still needed. If the team still wants it, migrate each remaining slice behind custom hooks, with a read-only bridge for the auth session until it moves last. Persisted state: write a one-time migration that reads the old redux-persist key and seeds the Zustand `persist` store, test it with real snapshots, and keep it for at least two releases.

5. **Replace `connect` as screens are touched**, using hooks, so the change rides on feature work.

6. **Remove sagas** whose only job was fetching. Workflows that remain (for example a multi-step payment orchestration) become explicit state machines or async functions in the store with tests.

7. **Governance.** A migration dashboard (slices remaining, `connect` count, sagas remaining), staged rollouts for releases containing persistence migrations, and a decision point after step 3: if the pain is gone, stop and avoid a migration for its own sake.

### Problem 3: Predict the renders

Using the five cart implementations from this topic, the user dismisses the promo banner (a flag stored next to `lines` in the Context reducer, the Redux slice and the Zustand store, as a separate atom in Jotai, and as a separate observable field in MobX). For each implementation, which of `ProductRow` (3 rows), `CartBadge` and `CartSummary` re-render?

#### Solution

| Implementation | Rows | Badge | Summary | Why |
| --- | --- | --- | --- | --- |
| Context + `useReducer` | Yes, all 3 | Yes | Yes | The flag lives in the reducer state, so dismissing it creates a new state object, the context value changes, and every consumer re-renders |
| Redux Toolkit | No | No | No | Every selector reruns, but each returns the same number, so nothing re-renders |
| Zustand | No | No | No | Same mechanism as Redux: selectors return unchanged primitives |
| Jotai | No | No | No | The flag is an independent atom with no dependents among cart atoms, so no cart atom is even re-evaluated |
| MobX | No | No | No | No cart component read `promoBannerVisible`, so no reaction depends on it |

The subtle difference is cost, not output: Redux and Zustand still **run** every mounted selector on the dismiss update (five in Redux; eight in Zustand, because each row also selects `add`), while Jotai and MobX do no work for cart components at all. For the Context version, the lesson is that the state shape decides the blast radius: the moment unrelated fields share a context value, every consumer pays for them. That is why the Context implementation earlier keeps only `lines` in its reducer; a banner flag belongs in its own context or in local state.

## Recap

- Classify state first: server cache, forms, navigation, local UI, and only then shared client state. Most problems are server data in the wrong place.
- Three re-render strategies: Context propagates to all consumers; Redux and Zustand run every selector per update and re-render on changed results; Jotai and MobX track dependencies and notify only dependents.
- Return primitives or memoised values from selectors; new references re-render everything (and crash with a loop in Zustand 5).
- In the cart feature, all libraries except plain Context meet the precision requirements; they differ in ceremony, devtools, access outside React and derivation cost.
- Redux Toolkit for uniformity and auditability, Zustand for low ceremony, Jotai for fine-grained derived state, MobX for rich domain models (with `"use no memo"` for observers under the React Compiler), TanStack Query for all server state.
- Per-frame values belong in Reanimated shared values, not in any store.
- Migrate incrementally: Redux Toolkit as a drop-in, server state out to a cache, then client slices behind stable hooks with a one-way bridge, persisted-state migrations tested on real snapshots.
- Decide with an architecture decision record, enforce with lint rules and a reference feature, and measure re-renders and onboarding rather than counting libraries.
