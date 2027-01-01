---
title: Jotai & Atomic State
summary: How Jotai builds state bottom-up from atoms, how the store tracks dependencies and mounts atoms, async and derived atoms, families, persistence on React Native, and how it maps to Riverpod providers.
level: advanced
tags: [react-native, state-management, jotai, atoms, recoil, riverpod, suspense]
checked: 2026-12-23
---

## Overview

Most state libraries are **top-down**: you design one store (Redux) or a few stores (Zustand), and components select slices of it. **Atomic state** is **bottom-up**: you declare many tiny independent pieces of state called **atoms**, derive new atoms from them, and let each component subscribe to exactly the atoms it reads. There is no central shape to design, and no selector to write to avoid re-renders: subscribing to an atom *is* the selector.

**Jotai** (Japanese for "state") is the dominant atomic library for React and React Native. It was created by Daishi Kato in the Poimandres collective, the same group behind Zustand. The API is tiny: `atom` to declare, `useAtom` / `useAtomValue` / `useSetAtom` to use, and a store that holds values. **Jotai 3.0** shipped in September 2026 as a modernised, ESM-only package. The core API is the same as Jotai 2.x; the breaking changes are about packaging and a few removed utilities (`atomFamily` moved to the `jotai-family` package, `loadable` was removed in favour of `unwrap`, and the `setSelf` argument to read functions was removed). Most production React Native code you will read in interviews is still 2.x, so a senior answer names both.

**Recoil**, Meta's earlier atomic library, popularised the idea but was archived at the start of 2025. Any Recoil code in a React Native app is now a migration target, and Jotai is the usual destination.

Interviewers ask about Jotai to test three things: whether you understand **why atomic state avoids re-renders without selectors**, whether you can reason about **derived and async state as a dependency graph** (including Suspense), and whether you know the operational traps: atom families that leak memory, atoms created during render, and async persistence on React Native that suspends the first frame.

> [!NOTE]
> **Coming from Flutter or iOS:** Jotai is the closest thing in React to **Riverpod**. An `atom(0)` is a `StateProvider` (or a `Notifier` with an initial value), a derived atom that calls `get(otherAtom)` is a `Provider` that calls `ref.watch(otherProvider)`, an async atom is a `FutureProvider`, `atomFamily` is the `.family` modifier, and a Jotai `<Provider>` with its own store is a `ProviderScope`. The big difference is lifetime: Riverpod's `autoDispose` destroys state when nobody listens; a Jotai atom's value stays in the store until the atom object itself is garbage collected, and module-level atoms never are. On iOS, the nearest mental model is a set of tiny `@Observable` objects with computed properties, except the dependency graph is explicit and lives outside the objects.

## How it works under the hood

### An atom is a config, not a value

The most important fact about Jotai: **`atom(0)` does not hold `0`**. It returns a plain object (an *atom config*) that describes how to read and write a value: an `init` value, a `read` function and a `write` function. The value lives in a **store**.

```typescript
import { atom } from 'jotai';

const countAtom = atom(0);
// Roughly: { init: 0, read: (get) => get(countAtom), write: (get, set, v) => set(countAtom, v), toString() {...} }
```

Because the atom is only a key, the same atom can have **different values in different stores**. That is how Jotai supports test isolation, per-screen scoping and server rendering without any extra API.

### The store: a WeakMap of atom states plus a dependency graph

A store keeps, for each atom it has seen:

- the current value (or error, or pending promise),
- the atoms it **depends on** (with the version of each dependency it last saw),
- whether it is **mounted** (has at least one subscriber, directly or through a dependent), and the listeners and dependents if so.

Atom state is held in a `WeakMap` keyed by the atom config object. When nothing references an atom config any more (it was created inside a component, or removed from an `atomFamily`), its state can be garbage collected. Atoms declared at module scope are referenced forever, so their values live as long as the store.

### Reading: dependency tracking through `get`

A derived atom's `read` function receives a `get` function. Every `get(otherAtom)` call during a read **records a dependency**. That is exactly how Riverpod's `ref.watch` works, and how MobX and SwiftUI Observation track reads, except Jotai tracks at atom granularity and only inside atom read functions, not inside components.

```mermaid
flowchart LR
  A["queryAtom"] --> C["filteredProductsAtom"]
  B["categoryAtom"] --> C
  D["productsAtom async"] --> C
  C --> E["visibleCountAtom"]
  C --> F["ProductList component"]
  E --> G["Header component"]
```

When a component reads `filteredProductsAtom`, the store computes it, recording `queryAtom`, `categoryAtom` and `productsAtom` as dependencies. The result is cached. Reading it again returns the cached value as long as no dependency changed.

### Writing: invalidate, recompute lazily, notify

When you `set(queryAtom, 'shoe')`:

1. The store updates `queryAtom`'s value and bumps its version.
2. It walks the **mounted dependents** of `queryAtom` (here `filteredProductsAtom`, then `visibleCountAtom`) and marks them for recomputation, in topological order so each atom recomputes once even in a diamond-shaped graph.
3. It recomputes each mounted dependent. If a recomputed value is identical (`Object.is`) to the previous one, propagation stops on that branch.
4. It notifies the **listeners** of atoms whose values actually changed. React components are such listeners, so only components whose atoms changed re-render.

Unmounted atoms are not recomputed eagerly; they recompute when next read, by comparing dependency versions. This lazy-plus-mounted design is why Jotai scales to thousands of atoms: work is proportional to what is on screen.

```mermaid
sequenceDiagram
  participant UI as SearchInput
  participant S as Store
  participant D as Derived atoms
  participant L as Listeners
  UI->>S: set queryAtom to shoe
  S->>D: mark mounted dependents stale in topological order
  D->>S: recompute filteredProductsAtom then visibleCountAtom
  S->>L: notify only atoms whose value changed
  L-->>UI: ProductList and Header re-render
```

### Mounting and `onMount`

An atom is **mounted** when some component (or `store.sub`) subscribes to it or to an atom that depends on it. Jotai calls the atom's optional `onMount(setAtom)` the first time it mounts and the returned cleanup when the last subscriber leaves. This is the hook for side effects tied to "someone is watching", such as opening a WebSocket subscription, the same idea as Riverpod's `ref.onDispose` and a `StreamProvider` lifecycle.

### How components subscribe

`useAtomValue(anAtom)` reads the atom's value from the nearest store (from `<Provider>` context, or the default store), subscribes with `store.sub`, and schedules a re-render when that atom's value changes. `useSetAtom(anAtom)` returns a stable setter and **does not subscribe**, so a component that only writes never re-renders because of the atom. `useAtom` is both together.

If the value is a promise, `useAtomValue` **suspends** (on React 19 it passes the promise to React's `use`, so the nearest `<Suspense>` boundary shows its fallback) and rethrows errors to the nearest error boundary.

### Provider-less mode and the default store

Without a `<Provider>`, hooks use a single **default store** (`getDefaultStore()`). That is convenient but it is a global singleton: tests share state across cases unless you reset it, and two React roots (for example two React Native surfaces in a brownfield app) share it. Wrapping the app (or a test, or a screen) in `<Provider store={store}>` gives that subtree its own store.

### Async atoms and Suspense

An atom whose `read` returns a promise is an **async atom**. Its value is the promise. Since Jotai 2, a derived atom that `get`s an async atom receives the **promise**, and must `await` it, which makes async-ness explicit in types.

```typescript
const userIdAtom = atom('u_42');

// Async atom: the read function receives an AbortSignal that fires
// when a newer read supersedes this one (for example userId changed).
const userAtom = atom(async (get, { signal }) => {
  const id = get(userIdAtom);
  const res = await fetch(`https://api.example.com/users/${id}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as User;
});

// Derived from an async atom: must await the promise.
const userNameAtom = atom(async (get) => (await get(userAtom)).name);
```

Two ways to consume async atoms:

- **Suspend**: `useAtomValue(userAtom)` inside a `<Suspense fallback={...}>`. Clean code, but every change of `userIdAtom` re-suspends and shows the fallback again unless the update is wrapped in a transition.
- **Do not suspend**: wrap with `unwrap(asyncAtom, fallback)` from `jotai/utils`, which gives a synchronous atom that returns the fallback (or the previous value) while pending. A failed request still throws when the unwrapped atom is read, so it needs an error boundary or a `try`/`catch` in a derived atom. In Jotai 2 you could also use `loadable`; it was removed from `jotai/utils` in Jotai 3, and the docs point to `unwrap`.

### What Jotai 3 changed, precisely

| Area | Jotai 2.x | Jotai 3.x (since September 2026) |
| --- | --- | --- |
| Packaging | ESM and CommonJS, UMD, SystemJS builds | ESM only, ES2020 target |
| `atomFamily` | `jotai/utils` (deprecated late in 2.x) | `jotai-family` package, same API |
| `loadable` | `jotai/utils` | Removed; use `unwrap` or a small userland loadable |
| `setSelf` in read | Available (rarely used) | Removed |
| `jotai/babel` plugin | Available | Moved to the `jotai-babel` package |
| Core hooks and `atom` | Same | Same; plus `useAtomValueRaw` and `useAtomValueRawSync` |

For React Native, the ESM-only change is invisible with Metro's default resolution in current React Native versions; it matters in Jest, where `jotai` must be added to the packages Babel transforms (`transformIgnorePatterns`), and in custom bundler setups that still force CommonJS.

## Code examples

### Primitive, derived and action atoms in a React Native screen

```tsx
// features/catalogue/atoms.ts
import { atom } from 'jotai';

export type Product = { id: string; title: string; category: 'shoes' | 'bags' | 'hats'; price: number };

// Primitive atoms: the minimal source of truth.
export const queryAtom = atom('');
export const categoryAtom = atom<Product['category'] | 'all'>('all');
export const productsAtom = atom<Product[]>([]);

// Derived read-only atom: recomputed only when one of its dependencies changes.
export const filteredProductsAtom = atom((get) => {
  const q = get(queryAtom).trim().toLowerCase();
  const category = get(categoryAtom);
  return get(productsAtom).filter(
    (p) => (category === 'all' || p.category === category) && p.title.toLowerCase().includes(q),
  );
});

export const visibleCountAtom = atom((get) => get(filteredProductsAtom).length);

// Write-only "action" atom: the first argument is null because it has no value.
// It encapsulates a multi-atom update, like a Bloc event handler or a Riverpod Notifier method.
export const resetFiltersAtom = atom(null, (_get, set) => {
  set(queryAtom, '');
  set(categoryAtom, 'all');
});
```

```tsx
// features/catalogue/CatalogueScreen.tsx
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { filteredProductsAtom, queryAtom, resetFiltersAtom, visibleCountAtom } from './atoms';

function SearchBar() {
  // Reads and writes queryAtom: re-renders on every keystroke, which is fine for an input.
  const [query, setQuery] = useAtom(queryAtom);
  return <TextInput value={query} onChangeText={setQuery} placeholder="Search" />;
}

function Header() {
  // Subscribes only to the count. Typing a query that keeps the count the same
  // does not re-render this component, because the derived value is equal.
  const count = useAtomValue(visibleCountAtom);
  const reset = useSetAtom(resetFiltersAtom); // setter only: no subscription
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text>{count} products</Text>
      <Pressable onPress={() => reset()}>
        <Text>Clear filters</Text>
      </Pressable>
    </View>
  );
}

function ProductList() {
  const products = useAtomValue(filteredProductsAtom);
  return (
    <FlatList
      data={products}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => <Text>{item.title}</Text>}
    />
  );
}

export function CatalogueScreen() {
  // No props drilled and no selectors written: each child subscribes to what it reads.
  return (
    <View style={{ flex: 1 }}>
      <SearchBar />
      <Header />
      <ProductList />
    </View>
  );
}
```

### Async atom with Suspense, refresh and a non-suspending variant

```tsx
// features/profile/atoms.ts
import { atom } from 'jotai';
import { atomWithRefresh, unwrap } from 'jotai/utils';

export type Profile = { id: string; name: string; rating: number };

export const profileIdAtom = atom<string | null>(null);

// atomWithRefresh: writing to it with no argument re-runs the read function.
export const profileAtom = atomWithRefresh(async (get, { signal }) => {
  const id = get(profileIdAtom);
  if (!id) return null;
  const res = await fetch(`https://api.example.com/profiles/${id}`, { signal });
  if (!res.ok) throw new Error(`Profile request failed with ${res.status}`);
  return (await res.json()) as Profile;
});

// Non-suspending view: keeps showing the previous profile while the next one loads,
// instead of flashing the Suspense fallback on every id change.
export const profileOrPreviousAtom = unwrap(profileAtom, (previous) => previous ?? null);
```

```tsx
// features/profile/ProfileScreen.tsx
import { Suspense, useTransition } from 'react';
import { ActivityIndicator, Button, RefreshControl, ScrollView, Text } from 'react-native';
import { useAtomValue, useSetAtom } from 'jotai';
import { profileAtom, profileOrPreviousAtom } from './atoms';
import { ErrorBoundary } from '@/ui/ErrorBoundary'; // a class error boundary, covered in the component patterns topic

function ProfileDetails() {
  const profile = useAtomValue(profileAtom); // suspends while the promise is pending
  const refresh = useSetAtom(profileAtom);   // calling refresh() re-runs the fetch
  // In a transition the current profile stays visible; without it, every refresh shows the Suspense fallback.
  const [refreshing, startRefresh] = useTransition();
  if (!profile) return <Text>No profile selected</Text>;
  return (
    <ScrollView refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => startRefresh(() => refresh())} />}>
      <Text>{profile.name}</Text>
      <Text>Rating {profile.rating.toFixed(1)}</Text>
    </ScrollView>
  );
}

export function ProfileScreen() {
  const refresh = useSetAtom(profileAtom);
  // The atom caches its rejected promise: resetting the boundary alone would show the same error again.
  return (
    <ErrorBoundary fallback={(retry: () => void) => <Button title="Retry" onPress={() => { refresh(); retry(); }} />}>
      <Suspense fallback={<ActivityIndicator />}>
        <ProfileDetails />
      </Suspense>
    </ErrorBoundary>
  );
}

// Elsewhere, a small header badge that must never show a spinner:
export function ProfileBadge() {
  const profile = useAtomValue(profileOrPreviousAtom); // never suspends, but a failed request still throws here
  return <Text>{profile?.name ?? 'Guest'}</Text>;
}
```

> [!TIP]
> Jotai is good at **client state** and **derived state**. For server data with caching, background refetch, retries and invalidation, pair it with TanStack Query (covered in the TanStack Query & Server State topic), either directly or through the `jotai-tanstack-query` integration, rather than rebuilding a cache out of async atoms.

### Per-item state with `atomFamily` and fine-grained list rows

```tsx
// features/cart/atoms.ts
import { atom } from 'jotai';
import { atomFamily } from 'jotai-family'; // Jotai 3. In Jotai 2: import { atomFamily } from 'jotai/utils'

// One atom per product id, created lazily and cached by param.
export const quantityFamily = atomFamily((_productId: string) => atom(0));

// Track which ids are in the cart so derived totals know what to sum.
export const cartIdsAtom = atom<string[]>([]);

export const cartCountAtom = atom((get) =>
  get(cartIdsAtom).reduce((sum, id) => sum + get(quantityFamily(id)), 0),
);

export const addToCartAtom = atom(null, (get, set, productId: string) => {
  if (!get(cartIdsAtom).includes(productId)) set(cartIdsAtom, (ids) => [...ids, productId]);
  set(quantityFamily(productId), (q) => q + 1);
});

export const removeFromCartAtom = atom(null, (_get, set, productId: string) => {
  set(cartIdsAtom, (ids) => ids.filter((id) => id !== productId));
  // Without this, the family keeps the atom (and its store entry) forever: a memory leak.
  // Remove only when no mounted row reads it: a mounted row would keep the detached atom.
  quantityFamily.remove(productId);
});
```

```tsx
// features/cart/CartRow.tsx
import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useAtomValue, useSetAtom } from 'jotai';
import { addToCartAtom, quantityFamily } from './atoms';

// Each row subscribes to its own quantity atom. Changing product A's quantity
// re-renders row A only, not the list and not row B.
export const CartRow = memo(function CartRow({ id, title }: { id: string; title: string }) {
  const quantity = useAtomValue(quantityFamily(id));
  const add = useSetAtom(addToCartAtom);
  return (
    <View style={{ flexDirection: 'row', padding: 12 }}>
      <Text style={{ flex: 1 }}>{title}</Text>
      <Text>{quantity}</Text>
      <Pressable onPress={() => add(id)} accessibilityRole="button">
        <Text>+</Text>
      </Pressable>
    </View>
  );
});
```

> [!WARNING]
> `atomFamily` is a `Map` from param to atom. It never forgets on its own. With an unbounded key space (message ids, search strings, map tiles), call `family.remove(param)` when the item goes away. `family.setShouldRemove((createdAt, param) => ...)` helps less than it seems: the check runs over all entries once, when you set it, and after that only for a param that is looked up again, so there is no background eviction. An entry it rejects on lookup is replaced by a fresh atom, which loses its value even if a component is using it. Params are compared with `Object.is` by default, so passing a fresh object literal each time creates a new atom on every render unless you pass a custom equality function as the second argument.

### Persistence on React Native without a first-frame flash

```typescript
// storage/jotaiStorage.ts
import { createJSONStorage } from 'jotai/utils';
import { kv } from '@/storage/kv'; // a thin synchronous wrapper over MMKV, covered in the storage topic

// A synchronous storage means the stored value can be returned during the very first read.
// The factory is generic so each atom keeps its own value type.
export function syncJSONStorage<T>() {
  return createJSONStorage<T>(() => ({
    getItem: (key) => kv.getString(key) ?? null,
    setItem: (key, value) => kv.setString(key, value),
    removeItem: (key) => kv.remove(key),
  }));
}
```

```tsx
// features/settings/atoms.ts and a settings row
import { Button } from 'react-native';
import { useSetAtom } from 'jotai';
import { atomWithStorage, RESET } from 'jotai/utils';
import { syncJSONStorage } from '@/storage/jotaiStorage';

type ThemePreference = 'system' | 'light' | 'dark';

// getOnInit: true reads storage on initialisation instead of returning the initial value first.
// With a synchronous store (MMKV) the first render already has the saved theme: no flash.
export const themeAtom = atomWithStorage<ThemePreference>(
  'settings.theme',
  'system',
  syncJSONStorage<ThemePreference>(),
  { getOnInit: true },
);

export function ResetThemeButton() {
  const setTheme = useSetAtom(themeAtom);
  // Writing RESET removes the key from storage and returns the atom to its initial value.
  return <Button title="Use system theme" onPress={() => setTheme(RESET)} />;
}
```

With `@react-native-async-storage/async-storage` instead, the atom's value becomes **async**. With `getOnInit: true` the first read returns a promise and suspends; without it, the first render shows the initial value and the atom suspends right after mounting, when the stored value is read. That is a common cause of "the whole app shows the splash fallback for a moment" bugs. Either use a synchronous store for small UI preferences, or keep the AsyncStorage atom behind its own Suspense boundary.

### Stores outside React, scoping and tests

```tsx
// app/store.ts
import { createStore } from 'jotai';
import { authTokenAtom } from '@/features/auth/atoms';

export const appStore = createStore();

// Non-React code (an API client interceptor, a push notification handler) can read and write atoms.
export function getAuthHeader(): Record<string, string> {
  const token = appStore.get(authTokenAtom);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Subscribe outside React, for example to sync analytics user id.
export const stopWatchingToken = appStore.sub(authTokenAtom, () => {
  const token = appStore.get(authTokenAtom);
  console.log('auth token changed', Boolean(token));
});
```

```tsx
// App.tsx
import { Provider } from 'jotai';
import { appStore } from './app/store';
import { RootNavigator } from './navigation/RootNavigator';

export default function App() {
  // Explicit store: the same instance the API client uses, and no hidden default-store singleton.
  return (
    <Provider store={appStore}>
      <RootNavigator />
    </Provider>
  );
}
```

```tsx
// features/cart/__tests__/cart.test.tsx
import { createStore, Provider } from 'jotai';
import { render, screen, userEvent } from '@testing-library/react-native';
import { addToCartAtom, cartCountAtom } from '../atoms';
import { CartBadgeWithButton } from '../CartBadgeWithButton';

test('pure atom logic needs no React at all', () => {
  const store = createStore();          // fresh store per test: no leakage between cases
  store.set(addToCartAtom, 'p1');
  store.set(addToCartAtom, 'p1');
  expect(store.get(cartCountAtom)).toBe(2);
});

test('component reads from the injected store', async () => {
  const store = createStore();
  store.set(addToCartAtom, 'p1');
  await render(                         // render is async in React Native Testing Library 14
    <Provider store={store}>
      <CartBadgeWithButton productId="p1" />
    </Provider>,
  );
  await userEvent.press(screen.getByRole('button', { name: 'Add' }));
  expect(screen.getByText('2')).toBeOnTheScreen();
});
```

### Splitting a list atom into item atoms

```tsx
import { atom, useAtom, useAtomValue, type PrimitiveAtom } from 'jotai';
import { splitAtom } from 'jotai/utils';
import { FlatList, Switch, Text, View } from 'react-native';

type Todo = { id: string; title: string; done: boolean };

const todosAtom = atom<Todo[]>([]);
// splitAtom turns an array atom into an atom of item atoms. Each item atom reads and
// writes its slot in the original array, so editing one todo re-renders one row.
const todoAtomsAtom = splitAtom(todosAtom, (t) => t.id);

function TodoRow({ todoAtom }: { todoAtom: PrimitiveAtom<Todo> }) {
  const [todo, setTodo] = useAtom(todoAtom);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Switch value={todo.done} onValueChange={(done) => setTodo({ ...todo, done })} />
      <Text>{todo.title}</Text>
    </View>
  );
}

export function TodoList() {
  const todoAtoms = useAtomValue(todoAtomsAtom);
  return (
    <FlatList
      data={todoAtoms}
      keyExtractor={(a) => `${a}`} // atom configs have a stable, unique toString()
      renderItem={({ item }) => <TodoRow todoAtom={item} />}
    />
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Creating an atom inside a component body.** `const a = atom(0)` inside a component creates a **new atom config on every render**, so the component reads a brand new atom each time: the value resets, effects that depend on it run again after every render (an endless loop if they set state), and the store accumulates garbage. Declare atoms at module scope, or memoise per-instance atoms with `useMemo(() => atom(0), [])` (or a `useState` initialiser) when you genuinely need component-scoped atoms.

> [!TRAP]
> **"Jotai state resets when the screen unmounts."** It does not. The value lives in the store keyed by the atom config; module-level atoms keep their values for the store's lifetime. If you expect Riverpod `autoDispose` behaviour (fresh state when you re-enter a screen), you must reset explicitly (write `RESET` to an `atomWithReset`/`atomWithDefault`, or give the screen its own `<Provider>` store so state dies with the subtree).

> [!TRAP]
> **Async storage suspends the app.** `atomWithStorage` backed by AsyncStorage makes the atom async, so the first component that reads it suspends (on the first read with `getOnInit: true`, otherwise just after mounting). If that component is near the root and the nearest Suspense boundary is the app root, users see the root fallback on every launch. Use a synchronous store with `getOnInit: true` for UI preferences, or isolate the boundary.

> [!TRAP]
> **Derived atoms that return new objects every time.** `atom((get) => ({ total: get(a) + get(b) }))` returns a fresh object on every recompute, so `Object.is` never matches and every subscriber re-renders whenever `a` or `b` changes, even if the total is the same. Return primitives, or use `selectAtom` with an equality function, or derive smaller atoms.

> [!TRAP]
> **Unbounded `atomFamily`.** Families keyed by message id or search text grow forever. Remove params when items leave; `setShouldRemove` alone does not evict in the background. In a chat app this is a real out-of-memory bug after a long session.

> [!WARNING]
> **Suspense waterfalls and flashing fallbacks.** Every time a dependency of an async atom changes, its value becomes a new pending promise and consumers suspend again. In a list filtered by an async atom this shows the fallback on each keystroke. Wrap writes that trigger refetches in `startTransition` so React keeps the old UI, or consume through `unwrap` with the previous value as fallback.

> [!WARNING]
> **The default store in tests.** Provider-less atoms share one global store across Jest test cases in the same file. Tests pass alone and fail together. Always render with `<Provider store={createStore()}>` in tests, or test atom logic directly against a fresh store.

> [!SENIOR]
> The senior point about atomic state is **graph hygiene**. Jotai makes it cheap to create atoms, so large apps end up with hundreds of them and implicit cross-feature dependencies (`checkoutAtom` reading `userAtom` reading `authAtom`). Treat atoms like a module's public API: export a few read atoms and action atoms per feature, keep primitive atoms private, and forbid cross-feature imports of primitive atoms with lint boundaries. That gives you Bloc-like encapsulation with atomic re-render granularity.

## Interview questions

### Q1. What is atomic state management, and how does it differ from a single-store approach like Redux?

Atomic state builds state bottom-up from many small independent units called atoms. Each atom holds one piece of state, derived atoms compute from other atoms, and components subscribe to individual atoms. A single store is top-down: you design one state tree, and every component selects a slice of it.

The practical difference is where re-render precision comes from. In Redux, every dispatch notifies every subscriber, and each `useSelector` reruns its selector and compares the result; precision depends on you writing good selectors and memoising derived data with reselect. In Jotai, a component that reads `visibleCountAtom` is only notified when that atom's value changes. There is nothing to memoise by hand because the dependency graph is the memoisation.

The trade-off is that a single store gives you one place to inspect, serialise, time-travel and enforce event-driven updates, while atoms can sprawl into an implicit graph across the codebase. I choose atoms for UI-heavy apps with lots of fine-grained, interdependent client state, such as editors, filters, configurators and forms spread over screens, and a store for apps where auditable, event-sourced updates matter more.

### Q2. An atom is created with `atom(0)`. Where is the `0` stored?

Not in the atom. `atom(0)` returns an atom config: an object describing the initial value and how to read and write it. The value is stored in a store, in a `WeakMap` keyed by that config object, together with its dependencies and mount state. Hooks find the store from the nearest `<Provider>`, or use the default store.

This design is why the same atom can have different values in different stores, which gives test isolation, scoped subtrees and multiple React roots for free. It also explains two classic bugs: creating an atom inside render produces a new key on every render, and module-level atoms never get garbage collected so their values persist for the store's lifetime.

### Q3. How does a derived atom know when to recompute?

Through dependency tracking in its read function. The read function receives `get`; every `get(otherAtom)` call during evaluation records that atom as a dependency, with its current version. The store caches the derived value.

When a primitive atom changes, the store bumps its version and walks its mounted dependents in topological order, recomputing each once. If a recomputed value is `Object.is` equal to the old one, propagation stops on that branch and no listener is notified. Unmounted derived atoms are not recomputed eagerly; the next read compares stored dependency versions and recomputes only if something changed. Dependencies are dynamic: if a read function only calls `get(b)` under a condition, the dependency set changes with that condition, exactly like `ref.watch` in Riverpod or reads in SwiftUI Observation.

### Q4. Compare `useAtom`, `useAtomValue` and `useSetAtom`. Why does the distinction matter for performance?

`useAtomValue` reads and subscribes; `useSetAtom` returns a stable setter and does not subscribe; `useAtom` does both and returns a tuple.

It matters because subscription drives re-renders. A button that only resets filters should use `useSetAtom(resetFiltersAtom)`; with `useAtom` it would re-render every time the filters change, for no visible reason. In large React Native screens this is the difference between one row re-rendering and a whole header tree re-rendering on each keystroke. The setter from `useSetAtom` is stable across renders, so it is also safe in dependency arrays and in memoised children's props.

### Q5. Map Jotai concepts to Riverpod. Where does the analogy break?

The mapping is close. `atom(0)` is a `StateProvider` or a `Notifier` with an initial state. A derived atom calling `get(x)` is a `Provider` calling `ref.watch(x)`. An async atom is a `FutureProvider`, and suspending on it is like reading `AsyncValue` with `when`, except React's Suspense handles the loading branch. A write-only action atom is a method on a `Notifier`. `atomFamily` is `.family`. A `<Provider store>` is a `ProviderScope`, and `useHydrateAtoms` or pre-setting a store is like provider overrides. Reading an atom inside a write function with `get` is like `ref.read`, because writes do not track dependencies.

It breaks on lifetime and on the error and loading model. Riverpod's `autoDispose` disposes state when the last listener goes; Jotai keeps values until the atom config is unreachable, and only `onMount` cleanup reflects listener count. Riverpod wraps async state in `AsyncValue` that a widget pattern-matches; Jotai's default is to suspend and throw to error boundaries, with `unwrap` as the opt-out. And Riverpod is compile-time checked with code generation available, while Jotai's graph is purely runtime.

### Q6. How do async atoms work with Suspense, and what are the user-facing problems?

An async atom's read function returns a promise, so the atom's value is that promise. `useAtomValue` on a pending promise suspends the component by throwing it to the nearest `<Suspense>` boundary; when it resolves, React retries the render and gets the value. A rejection is rethrown to the nearest error boundary.

The problems are UX ones. First, any change to a dependency creates a new promise and re-suspends, so the fallback flashes, for example on every filter change. Fix it by doing the write inside `startTransition`, which tells React to keep showing the old UI, or by consuming the atom through `unwrap(atom, prev => prev)` so the previous value stays on screen. Second, boundaries placed too high blank out large parts of the screen. Place a boundary around each independently loading region. Third, waterfalls: if a derived async atom awaits one async atom and then another, they run sequentially; `await Promise.all([get(a), get(b)])` runs them in parallel.

### Q7. What does this render, and how many times does `Header` re-render while the user types "ab"?

```tsx
const queryAtom = atom('');
const resultsAtom = atom((get) => allItems.filter((i) => i.includes(get(queryAtom))));
const hasResultsAtom = atom((get) => get(resultsAtom).length > 0);

function Header() {
  const hasResults = useAtomValue(hasResultsAtom);
  return <Text>{hasResults ? 'Results' : 'Nothing found'}</Text>;
}
```

Assume `allItems` contains "abc" and "xyz".

`Header` renders once on mount, showing "Results". Typing "a" changes `queryAtom`, which recomputes `resultsAtom` (now one item, a new array) and then `hasResultsAtom`, which is still `true`. Because `true` is `Object.is` equal to the previous `true`, `Header` is not notified. Typing "b" is the same. So `Header` does not re-render while typing. The list component reading `resultsAtom` re-renders each time, because filter returns a new array.

That is the core selling point: derived primitives cut propagation automatically, without `React.memo` or selectors.

### Q8. What is wrong with this code?

```tsx
function Counter({ start }: { start: number }) {
  const countAtom = atom(start);
  const [count, setCount] = useAtom(countAtom);
  return <Button title={`${count}`} onPress={() => setCount((c) => c + 1)} />;
}
```

`atom(start)` runs on every render, creating a new atom config each time. After the press, `setCount` writes to the old atom, the component re-renders, creates yet another atom whose initial value is `start`, and reads that one. The counter never changes. It also leaves orphan atom states in the store until garbage collection.

Fix it by declaring the atom at module scope if it is shared, or by memoising a per-instance atom: `const countAtom = useMemo(() => atom(start), [start])`. If it is truly local state, the honest fix is `useState`; Jotai earns its keep for shared or derived state, not for state owned by one component.

### Q9. How do you handle per-entity state, for example a "liked" flag per post in a feed?

With `atomFamily` (from `jotai-family` in Jotai 3, `jotai/utils` in Jotai 2): `const likedFamily = atomFamily((postId: string) => atom(false))`. Each post row reads `likedFamily(post.id)`, so liking one post re-renders one row.

Two production concerns. Memory: the family caches atoms by param forever, so in an infinite feed you call `remove` when posts leave the cache (`setShouldRemove` checks a param only when it is looked up again, so it does not bound memory by itself). Source of truth: if the liked flag comes from the server, I keep the server data in TanStack Query and use the family only for optimistic, client-only overlays, otherwise two caches disagree after a refetch. An alternative that avoids families entirely is `splitAtom` over a list atom, which gives one atom per element of an existing array.

### Q10. How do you persist atoms on React Native, and what goes wrong?

`atomWithStorage(key, initialValue, storage, options)` from `jotai/utils`, with `createJSONStorage(() => adapter)` where the adapter implements `getItem`, `setItem` and `removeItem`. On React Native that is either AsyncStorage or MMKV.

What goes wrong is the first frame. With AsyncStorage, the storage is asynchronous, so the atom's value becomes a promise and its reader suspends; if the only Suspense boundary is at the root, the whole app shows a fallback on launch. With a synchronous store like MMKV and `getOnInit: true`, the stored value is available on the first read, so a dark-mode preference applies before the first paint. Other issues: schema changes (version your keys or migrate on read), large values (do not persist big lists in one key; persist ids and refetch), and secrets (tokens belong in Keychain or Keystore via SecureStore, never in plain MMKV or AsyncStorage). Storage choices are covered in the storage topic.

### Q11. When do you need a `<Provider>`, and what is the default store?

Without a `<Provider>`, all hooks share one default store, a module-level singleton returned by `getDefaultStore()`. That works for many apps. You add a `<Provider>` when you need isolation or explicit ownership: tests (a fresh `createStore()` per test), a subtree whose state should die with it (a multi-step checkout flow that must start fresh each time), multiple React roots in a brownfield app that must not share state, and when non-React code needs the same store instance (you create it with `createStore()`, pass it to `<Provider store>`, and import it into your API client).

A senior detail: nesting providers creates independent stores, not inheritance. A component under an inner `<Provider>` cannot see atom values from the outer store. If you need "scoped some atoms, inherit the rest", that is what the third-party `jotai-scope` package provides; core Jotai does not.

### Q12. How do you read or write Jotai state outside React, for example in an Axios interceptor or a push notification handler?

Use the store API. Create the store with `createStore()`, pass it to `<Provider store={store}>`, and import the same instance elsewhere. `store.get(atom)` reads, `store.set(atom, value)` writes (including action atoms with arguments), and `store.sub(atom, listener)` subscribes and returns an unsubscribe function.

For example, the interceptor reads `store.get(authTokenAtom)`; when the server rejects the refresh token it calls `store.set(logoutAtom)`, which resets several atoms. The trap is using `getDefaultStore()` in non-React code while the app renders under a custom `<Provider>`: they are different stores, so the interceptor never sees the token.

### Q13. Jotai versus Zustand: both are from Poimandres, so when do you pick which?

Zustand is a top-down external store: one or a few store objects, components subscribe with selectors, updates are explicit `set` calls. Jotai is bottom-up: atoms and a dependency graph, components subscribe to atoms, derived state is automatic.

I pick Zustand when state is naturally a few cohesive objects (session, settings, a player) and the team wants a simple mental model close to a Bloc or a view model, with easy access outside React through `getState()`. I pick Jotai when state is many small interdependent pieces with lots of derived values, such as a form builder, a map with layers and filters, or a design tool, where writing selectors by hand becomes the main source of bugs and re-renders. Jotai's Suspense integration also fits teams that already use Suspense heavily. Many apps use both successfully, but I standardise per kind of state so reviewers do not see three patterns for the same problem.

### Q14. What happened to Recoil, and how would you migrate a Recoil codebase to Jotai?

Recoil, Meta's atomic state library, stopped receiving meaningful development and its repository was archived at the start of 2025, so it receives no fixes for newer React versions. A React Native app on React 19 should treat it as a risk.

Migration is mostly mechanical because the concepts match. `atom({ key, default })` becomes `atom(default)` (no string keys: identity is the object). `selector({ get })` becomes a derived `atom((get) => ...)`. Async selectors become async atoms. `atomFamily` and `selectorFamily` become `atomFamily` from `jotai-family`. `useRecoilState`, `useRecoilValue` and `useSetRecoilState` map to `useAtom`, `useAtomValue` and `useSetAtom`. `RecoilRoot` becomes `Provider`. Effects (`atomEffect` in Recoil) map to `onMount` or the `jotai-effect` package. I migrate feature by feature behind the same hooks API: write a small adapter hook per feature, switch its implementation, and delete Recoil once nothing imports it. The main behavioural change to test is Suspense: Recoil's loadable-based patterns become `unwrap` or Suspense boundaries.

### Q15. What changed in Jotai 3, and does it affect a React Native app?

Jotai 3.0 shipped in September 2026 and is deliberately small: the maintainers described it as modernising the package rather than changing the model. It is ESM-only (the CommonJS, UMD and SystemJS builds are gone) and targets ES2020. It raises the minimums to React 18, TypeScript 5.5 and Node 22.12, and moves the `jotai/babel` plugin to its own `jotai-babel` package. `atomFamily` moved to the `jotai-family` package with the same API, `loadable` was removed in favour of `unwrap`, and the rarely used `setSelf` argument in read functions was removed. It added `useAtomValueRaw` and `useAtomValueRawSync`, and redesigned the internal building blocks that devtools and extensions use.

For a React Native app the upgrade is usually an import swap for families and replacing `loadable` usages. The risk areas are tooling: a Jest setup whose `transformIgnorePatterns` skips `jotai`, a custom Metro setup that expects CommonJS, and third-party Jotai extensions that relied on internals. I upgrade with the Jest suite first, because that is where module format problems surface.

### Q16. How do you avoid an implicit, unmaintainable atom graph in a large team?

By treating atoms as private implementation details with a small public surface per feature. Each feature folder exports a few read-only derived atoms and action atoms, and keeps primitive atoms unexported, so other features cannot write to them directly. Cross-feature reads go through those exported atoms only, and a lint rule (import boundaries) enforces it.

I also keep server state out of atoms (TanStack Query owns it), name atoms consistently (`somethingAtom` for values, verbs for actions), avoid deep chains of async atoms that create Suspense waterfalls, and add Jotai DevTools in development to visualise the graph. In reviews I look for atoms created during render, families without a `remove` path, and derived atoms returning fresh objects. With those rules, Jotai stays as navigable as a set of Riverpod providers.

### Q17. Your team wants to replace Redux with Jotai in a 200-screen React Native app. How do you evaluate and run that?

First I check what problem we are solving. If the pain is boilerplate and re-renders in client state, Jotai can help. If most Redux state is actually server data, the bigger win is moving that to TanStack Query or RTK Query, and the remaining client state may be small enough that the library choice matters less.

If we proceed, I do not rewrite. I pick one feature with clear boundaries, implement it with Jotai behind the same hooks the screens already use, and measure: re-render counts in the React DevTools profiler, interaction latency on a low-end Android device, and bundle impact. Redux and Jotai coexist without conflict. For shared state that both need during the transition (the auth token), one side owns it and the other reads through a bridge: a Redux listener that writes to the Jotai store, or an atom whose `onMount` subscribes to the Redux store. I set a deprecation rule (no new Redux slices), track the migration in a dashboard, and stop if the measured benefit does not materialise. The decision framework is covered in the State Libraries Compared & Migration topic.

### Q18. How do you test Jotai logic and Jotai-connected components?

Logic first, without React: create a fresh store with `createStore()`, `store.set` primitive and action atoms, and `store.get` derived atoms. That is fast, deterministic, and covers most business rules because derived atoms are pure functions of other atoms.

For components, render them inside `<Provider store={store}>` with a store prepared for the scenario, or use `useHydrateAtoms` in a small test wrapper to seed values. For async atoms, mock the network (MSW or a mocked API client), wrap in `<Suspense>`, and use `findBy` queries from React Native Testing Library to wait for resolution. The anti-pattern is relying on the default store, which leaks state between tests in the same file.

## Problem solving

### Problem 1: Design the atoms for a ride booking screen

The screen has a pickup and drop-off location, a vehicle type selector, a fare estimate fetched from the server whenever the three change, and a "Book" button enabled only when a fare is available. Design the atoms so that changing the vehicle type does not re-render the location inputs, the fare request is cancelled when inputs change, and the button never shows a spinner.

#### Solution

```typescript
import { atom } from 'jotai';
import { unwrap } from 'jotai/utils';

type LatLng = { lat: number; lng: number };
type Vehicle = 'economy' | 'comfort' | 'xl';
type Fare = { amount: number; currency: string; expiresAt: string };

// Primitive, private to the feature.
const pickupAtom = atom<LatLng | null>(null);
const dropoffAtom = atom<LatLng | null>(null);
const vehicleAtom = atom<Vehicle>('economy');

// Async fare: the signal aborts the previous request when any input changes.
const fareAtom = atom(async (get, { signal }) => {
  const pickup = get(pickupAtom);
  const dropoff = get(dropoffAtom);
  const vehicle = get(vehicleAtom);
  if (!pickup || !dropoff) return null;
  const res = await fetch('https://api.example.com/fares/estimate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pickup, dropoff, vehicle }),
    signal,
  });
  if (!res.ok) throw new Error(`Fare estimate failed: ${res.status}`);
  return (await res.json()) as Fare;
});

// Non-suspending view for the button and summary: undefined while loading.
const fareOrPendingAtom = unwrap(fareAtom, () => undefined);

// Derived primitive: the button only re-renders when this boolean flips.
const canBookAtom = atom((get) => {
  try {
    const fare = get(fareOrPendingAtom);
    return fare != null && new Date(fare.expiresAt).getTime() > Date.now();
  } catch {
    return false; // the unwrapped atom throws when the estimate failed: disabled, not a crash
  }
});

// Public API of the feature.
export const bookingAtoms = {
  pickup: pickupAtom,
  dropoff: dropoffAtom,
  vehicle: vehicleAtom,
  fare: fareOrPendingAtom,
  canBook: canBookAtom,
};
```

Why it meets the requirements: the location inputs subscribe only to their own atoms, so the vehicle selector cannot re-render them. `fareAtom` depends on all three inputs, and Jotai passes an `AbortSignal` that fires when a newer read supersedes the old one, so stale requests are cancelled and cannot overwrite a newer fare. `unwrap` makes the fare synchronous, so the button never suspends; `canBookAtom` returns a boolean, so the button re-renders only when bookability flips. Two limits: the fare summary still needs an error boundary with a retry for a failed estimate, and nothing recomputes `canBookAtom` when the clock passes `expiresAt`, so the server must reject an expired fare. In a real app I would debounce location changes from a map drag before writing them to the atoms, and keep the fare in TanStack Query if it needs retries and caching across screens.

### Problem 2: Fix the memory growth in a chat screen

A chat app uses `const draftFamily = atomFamily((conversationId: string) => atom(''))` and `const messageReactionFamily = atomFamily((messageId: string) => atom<string[]>([]))`. After a long session, memory keeps growing. Explain why and fix it.

#### Solution

Both families cache one atom per param forever, and the store keeps a state entry for each atom that is still referenced. Conversation drafts are bounded (users have tens of conversations), but message ids are unbounded: every message ever rendered leaves an atom and its reactions array behind.

```typescript
import { atom } from 'jotai';
import { atomFamily } from 'jotai-family';

// Drafts: bounded key space, and we actually want them to survive navigation.
export const draftFamily = atomFamily((_conversationId: string) => atom(''));

// Reactions: unbounded, so remove them explicitly when messages leave the window.
// setShouldRemove would not do it: it runs once when set, then only when a param is looked up again.
export const messageReactionFamily = atomFamily((_messageId: string) => atom<string[]>([]));

// Called by the message list when the paged cache drops old pages.
export function evictMessages(messageIds: string[]) {
  for (const id of messageIds) messageReactionFamily.remove(id);
}
```

Better still, reactions are server data: they belong in the message query cache (TanStack Query with `gcTime`), and only the user's optimistic pending reaction might live in a small client atom. The senior point is choosing the cache that already has an eviction policy rather than adding one to a family.

### Problem 3: Migrate a Recoil selector family

Convert this Recoil code to Jotai 3 and keep components working with minimal changes.

```typescript
const productQuery = selectorFamily<Product, string>({
  key: 'productQuery',
  get: (id) => async () => api.getProduct(id),
});

const cartTotal = selector<number>({
  key: 'cartTotal',
  get: ({ get }) => get(cartItems).reduce((sum, item) => sum + get(productQuery(item.id)).price * item.qty, 0),
});
```

#### Solution

```typescript
import { atom } from 'jotai';
import { atomFamily } from 'jotai-family';

type CartItem = { id: string; qty: number };

export const cartItemsAtom = atom<CartItem[]>([]);

// selectorFamily with async get becomes an atomFamily of async atoms.
export const productFamily = atomFamily((id: string) =>
  atom(async (_get, { signal }) => api.getProduct(id, { signal })),
);

// In Recoil, get() on an async selector returned the resolved value (suspending inside).
// In Jotai 2 and 3, get() on an async atom returns the promise: await it, and fetch in parallel.
export const cartTotalAtom = atom(async (get) => {
  const items = get(cartItemsAtom);
  const products = await Promise.all(items.map((item) => get(productFamily(item.id))));
  return products.reduce((sum, product, i) => sum + product.price * items[i].qty, 0);
});

// Compatibility hooks so screens change one import, not their code.
export { useAtomValue as useRecoilValue, useSetAtom as useSetRecoilState } from 'jotai';
```

The traps: Recoil's synchronous-looking `get` on an async selector becomes an explicit `await` in Jotai, and writing `items.map` with sequential awaits would create a waterfall, so `Promise.all` keeps the requests parallel. The compatibility re-export is a temporary shim; remove it once screens are migrated. Product data is still server state, so in the final design I would move `productFamily` to TanStack Query and keep only `cartItemsAtom` in Jotai.

## Recap

- Atomic state is bottom-up: many small atoms, derived atoms, and components subscribed to exactly what they read. Subscription is the selector.
- `atom(0)` is a config, not a value. Values live in a store (`WeakMap` keyed by atom), so the same atom can have different values per store.
- Derived atoms track dependencies through `get`, recompute in topological order, and stop propagating when the value is `Object.is` equal. Return primitives to cut re-renders.
- `useSetAtom` does not subscribe; use it for write-only components.
- Async atoms suspend by default; use `startTransition` or `unwrap` to avoid flashing fallbacks. `get` on an async atom returns a promise, so `await` and parallelise with `Promise.all`.
- Jotai 3 (September 2026): ESM-only, `atomFamily` moved to `jotai-family`, `loadable` removed in favour of `unwrap`, `setSelf` removed; core API unchanged.
- `atomFamily` never forgets: call `remove` when an item leaves. Never create atoms during render.
- On React Native, persist UI preferences with a synchronous store and `getOnInit: true`; AsyncStorage makes the atom async and suspends.
- Use an explicit `createStore()` with `<Provider store>` for tests, scoped flows and non-React access.
- Riverpod map: atom to provider, derived to `ref.watch`, async atom to `FutureProvider`, family to `.family`, Provider to `ProviderScope`; lifetime differs (no autoDispose).
