---
title: Zustand
summary: "Zustand 5 in React Native from the inside out: the forty-line vanilla store, how the hook subscribes through useSyncExternalStore, selectors and useShallow, actions, persist with MMKV and versioned migrations, immer and devtools middleware, slices versus several stores, scoped stores with Context, use outside React, testing, and how it maps to Riverpod and Cubit."
level: advanced
tags: [react-native, zustand, state-management, selectors, persistence, typescript, middleware]
checked: 2026-12-23
---

## Overview

Zustand ("state" in German) is a small state library from the Poimandres collective, the same group behind Jotai and React Three Fiber. A store is created with one function call, holds both data and the functions that change it, lives outside React, and is read in components through a hook with a selector. There is no provider, no action objects and no reducer switch. The core is about forty lines of code.

It has become the default client-state library for many React Native teams because it fits the modern split of responsibilities: server data in TanStack Query, form state in react-hook-form, navigation state in the navigator, and a few small stores for the session, the cart, preferences and UI flags.

Version facts for December 2026: Zustand **5.1** is current (5.0.0 shipped in October 2024; 5.1.0 in November 2026 with typing improvements for the devtools and persist middleware). Version 5 requires React 18 or later, uses React's built-in `useSyncExternalStore`, removed the custom equality function from `create` (it moved to `zustand/traditional`), dropped default exports, and expects selectors to return stable references, which is why `useShallow` matters.

Interviewers ask about Zustand to see whether you understand:

- How the store and the hook work, and therefore exactly when a component re-renders.
- Selector discipline: atomic selectors, `useShallow`, derived values, and the version 5 infinite loop trap.
- Where actions and async logic live, and how to avoid races.
- Persistence in React Native (no `localStorage`), hydration, versioning and migration.
- How to structure stores at scale: slices or several stores, scoped stores, cross-store reactions, reset on logout, testing.

> [!NOTE]
> **Coming from Flutter or iOS:** a Zustand store is closest to a Riverpod `Notifier` or a Cubit: a single state value plus methods that replace it, read in widgets through `select`. The differences are that a Zustand store is usually a module-level singleton created at import time (no `ProviderContainer`, no `autoDispose`), stores do not depend on each other reactively the way providers `ref.watch` other providers, and change detection is by reference (`Object.is`), not Dart `==`. Compared with SwiftUI's `@Observable`, nothing is tracked automatically: you choose what to subscribe to with a selector.

## How it works under the hood

### The vanilla store

`createStore` from `zustand/vanilla` builds the store; `create` from `zustand` builds the same store and wraps it in a hook. The vanilla store is essentially this:

```typescript
// A faithful simplification of zustand/vanilla.
function createStore<T>(createState: (set: SetState<T>, get: () => T, api: StoreApi<T>) => T): StoreApi<T> {
  let state: T;
  const listeners = new Set<(state: T, prev: T) => void>();

  const setState: SetState<T> = (partial, replace) => {
    const next = typeof partial === 'function' ? (partial as (s: T) => T | Partial<T>)(state) : partial;
    if (Object.is(next, state)) return;                       // returning the same state is a no-op
    const prev = state;
    // Default: shallow merge one level deep into a NEW object. replace: true swaps it entirely.
    state = replace ? (next as T) : Object.assign({}, state, next);
    listeners.forEach((l) => l(state, prev));                  // synchronous notification
  };

  const getState = () => state;
  const subscribe = (l: (s: T, p: T) => void) => { listeners.add(l); return () => listeners.delete(l); };
  const api = { setState, getState, getInitialState: () => initialState, subscribe };
  const initialState = (state = createState(setState, getState, api));
  return api;
}

type SetState<T> = (partial: T | Partial<T> | ((s: T) => T | Partial<T>), replace?: boolean) => void;
type StoreApi<T> = { setState: SetState<T>; getState: () => T; getInitialState: () => T; subscribe: (l: (s: T, p: T) => void) => () => void };
```

Facts that follow directly from the code, and that interviewers like:

- **`set` merges only one level deep.** `set({ user: { name: 'Ana' } })` replaces the whole `user` object; other fields of `user` are lost unless you spread them.
- **`set` is synchronous.** After `set(...)`, `get()` already returns the new state, and every listener has already run. That differs from React's `setState`, where the new value appears only on the next render.
- **Every `set` that produces a new object notifies every listener**, even if nothing a component cares about changed. Selectors then decide who re-renders. `set((s) => s)` is the only way to "set" without notifying.
- **Actions are just functions in the state object.** They are created once by the initialiser, so their identity is stable for the life of the store, unless you replace them with `replace: true` or by setting them again.
- **The store does not depend on React.** You can call `getState`, `setState` and `subscribe` from an API client, a push notification handler, a background task or a test.

### The React hook

`create` returns a hook that is also the store API (`useCartStore.getState()` works). The hook is a thin wrapper:

```typescript
// Simplified from zustand's React binding (version 5).
function useStore<T, U>(api: StoreApi<T>, selector: (s: T) => U = (s) => s as unknown as U): U {
  return React.useSyncExternalStore(
    api.subscribe,
    React.useCallback(() => selector(api.getState()), [api, selector]),   // getSnapshot
    () => selector(api.getInitialState()),                                  // server snapshot
  );
}
```

```mermaid
sequenceDiagram
  participant A as Action add
  participant S as Store
  participant B as CartBadge hook
  participant T as Totals hook
  participant P as Profile hook
  A->>S: set with partial
  S->>S: Object.assign into new state
  S->>B: listener runs
  B->>B: selector gives 4, was 3, re-render
  S->>T: listener runs
  T->>T: useShallow result equal, keep old reference
  S->>P: listener runs
  P->>P: selector gives same name, skip
```

So a component re-renders only when **its selector's result changes by `Object.is`**. Calling the hook with no selector selects the whole state, which is a new object after every `set`, so that component re-renders on every change in the store.

### Why version 5 can loop, and what `useShallow` does

`useSyncExternalStore` calls `getSnapshot` during render and again to check consistency. If it returns a different reference for the same store state, React assumes the store changed while rendering and renders again, which calls `getSnapshot` again, which returns yet another new object. In development React logs "The result of getSnapshot should be cached", and the loop ends with a "Maximum update depth exceeded" error. Version 4 hid the problem because the `use-sync-external-store` with-selector helper it used remembers the selected value for each state snapshot; version 5 uses React's hook directly and exposes it.

`useShallow` fixes it by remembering the previous result and returning **the previous reference** whenever the new result is shallowly equal:

```typescript
// Essentially zustand/react/shallow.
function useShallow<S, U>(selector: (state: S) => U): (state: S) => U {
  const prev = React.useRef<U | undefined>(undefined);
  return (state) => {
    const next = selector(state);
    return shallow(prev.current, next) ? (prev.current as U) : (prev.current = next);
  };
}
```

`shallow` compares objects key by key, arrays item by item, and also `Map` and `Set` entries, all with `Object.is`. It does not look deeper. So `useShallow((s) => ({ count: s.count, total: s.total }))` is safe, and (with `lines` as an array) `useShallow((s) => s.lines.map((l) => l.id))` is safe because ids are strings, but `useShallow((s) => s.lines.map((l) => ({ ...l })))` still loops, because every item is a new object and the comparison never succeeds.

### Middleware: wrapping the initialiser

Middleware in Zustand is a function that takes a state creator and returns a new state creator, wrapping `set`, `get` or the store API. That is why they nest:

```typescript
create<State>()(devtoolsLike(persist(immer((set, get) => ({ /* ... */ })), persistOptions)));
```

The built-in middleware:

| Middleware | Import | What it does |
| --- | --- | --- |
| `persist` | `zustand/middleware` | Saves a partial state to a storage on every `set`, rehydrates on creation, supports `version`, `migrate`, `partialize`, `merge`, `skipHydration` |
| `immer` | `zustand/middleware/immer` | Lets `set` take a recipe that mutates a draft (requires the `immer` package) |
| `devtools` | `zustand/middleware` | Connects to the Redux DevTools browser extension; names actions through the third `set` argument |
| `subscribeWithSelector` | `zustand/middleware` | Adds `subscribe(selector, listener, { equalityFn, fireImmediately })` for reactions outside React |
| `combine` | `zustand/middleware` | Infers the state type from an initial object plus an actions creator |
| `redux` | `zustand/middleware` | A reducer-and-dispatch style store, for teams migrating from Redux |

Order matters. The rule of thumb: `immer` innermost (it changes how `set` is called), `persist` around it, and anything that observes all changes (devtools or a DevTools plugin) outermost, so it sees changes made by hydration. The TypeScript types encode the order through "mutators", which is why stores with middleware are declared with the curried form `create<State>()(...)`: the first call fixes `State`, and the second infers the middleware stack.

> [!WARNING]
> The `devtools` middleware talks to the Redux DevTools **browser extension**, which does not exist in a React Native app, so on device it does nothing useful. In React Native use a DevTools plugin instead: Rozenite (Callstack's plugin framework for React Native DevTools) has a Zustand plugin with an action timeline, diffs, time travel and persist status, and Reactotron has community Zustand integrations. Keep them development-only.

### Persist in React Native

`persist` defaults to `window.localStorage`, which React Native does not have. Without an explicit `storage`, creating the store looks fine, but in current 5.x the first `set` updates the state in memory and then throws a `TypeError` about `setItem` of undefined (older versions only logged that the storage is unavailable). You must pass `createJSONStorage(() => yourStorage)` with an object exposing `getItem`, `setItem` and `removeItem`.

What happens on creation:

1. Your initialiser runs and produces the default state.
2. `persist` reads the stored value. If its `version` differs from `options.version`, `migrate(persistedState, oldVersion)` runs; without `migrate`, Zustand logs an error and ignores the stored state.
3. `merge(persisted, current)` combines them, by default a **shallow** merge (`{ ...current, ...persisted }`).
4. The store is updated and `onFinishHydration` listeners run.

With a **synchronous** storage such as MMKV, all of that happens synchronously inside store creation, so the first render already sees persisted data. With an **asynchronous** storage such as AsyncStorage, the first render sees defaults and hydration lands a moment later, so screens that depend on persisted data must wait for `hasHydrated()`. A `set` made before hydration finishes is lost in memory for every persisted field, because the stored value is merged over the current state.

After hydration, `persist` writes `partialize(state)` to storage after **every** `set`. With MMKV that is a fast synchronous write; with a large state and frequent updates it is still worth partialising aggressively or debouncing in a custom storage.

## Code examples

### A typed cart store with actions grouped under `actions`

```typescript
// features/cart/cartStore.ts
import { create } from 'zustand';

export type CartLine = { productId: string; quantity: number; unitPriceCents: number };

type CartData = {
  lines: Record<string, CartLine>;
  couponCode: string | null;
};

type CartActions = {
  add: (productId: string, unitPriceCents: number) => void;
  setQuantity: (productId: string, quantity: number) => void;
  applyCoupon: (code: string) => void;
  reset: () => void;
};

// Actions live under one key: the object is created once, so selecting it never re-renders.
type CartStore = CartData & { actions: CartActions };

const initialCart: CartData = { lines: {}, couponCode: null };

export const useCartStore = create<CartStore>()((set) => ({
  ...initialCart,
  actions: {
    add: (productId, unitPriceCents) =>
      set((s) => {
        const existing = s.lines[productId];
        return {
          lines: {
            ...s.lines,                                   // set merges one level: spread nested objects yourself
            [productId]: { productId, unitPriceCents, quantity: (existing?.quantity ?? 0) + 1 },
          },
        };
      }),
    setQuantity: (productId, quantity) =>
      set((s) => {
        const line = s.lines[productId];
        if (!line || line.quantity === quantity) return s;   // returning s means no notification
        if (quantity <= 0) {
          const { [productId]: _removed, ...rest } = s.lines;
          return { lines: rest };
        }
        return { lines: { ...s.lines, [productId]: { ...line, quantity } } };
      }),
    applyCoupon: (code) => set({ couponCode: code.trim().toUpperCase() }),
    reset: () => set(initialCart),                    // merges, so actions stay in place
  },
}));

// Public API: export hooks and selectors, not the raw store, so call sites stay disciplined.
export const useCartActions = () => useCartStore((s) => s.actions);
export const useCartLine = (productId: string) => useCartStore((s) => s.lines[productId]);
export const useCartCount = () => useCartStore(selectItemCount);

// Selectors that return primitives need no memoisation.
export function selectItemCount(s: CartStore): number {
  let n = 0;
  for (const id in s.lines) n += s.lines[id].quantity;
  return n;
}

export function selectSubtotalCents(s: CartStore): number {
  let sum = 0;
  for (const id in s.lines) sum += s.lines[id].quantity * s.lines[id].unitPriceCents;
  return sum;
}
```

Grouping actions under `actions` is a popular convention: components call `useCartActions()` to get a stable object and never re-render because of it, and `persist` can exclude the key in one line. Exporting custom hooks instead of the store keeps selectors consistent and prevents `useCartStore()` without a selector from creeping into screens.

### Using it in components

```tsx
// features/cart/CartScreen.tsx
import { memo } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { selectSubtotalCents, useCartActions, useCartLine, useCartStore } from './cartStore';

export function CartScreen() {
  // Ids are strings, so a shallow comparison keeps the same array until a line is added or removed.
  const ids = useCartStore(useShallow((s) => Object.keys(s.lines)));
  const subtotal = useCartStore(selectSubtotalCents);       // a number: no useShallow needed
  return (
    <View style={{ flex: 1 }}>
      <FlatList data={ids} keyExtractor={(id) => id} renderItem={({ item }) => <CartRow productId={item} />} />
      <Text>Subtotal {(subtotal / 100).toFixed(2)}</Text>
    </View>
  );
}

// Each row subscribes to its own line object; editing one line re-renders one row.
const CartRow = memo(function CartRow({ productId }: { productId: string }) {
  const line = useCartLine(productId);
  const { setQuantity } = useCartActions();
  if (!line) return null;
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Text>{productId}</Text>
      <Pressable onPress={() => setQuantity(productId, line.quantity - 1)}><Text>-</Text></Pressable>
      <Text>{line.quantity}</Text>
      <Pressable onPress={() => setQuantity(productId, line.quantity + 1)}><Text>+</Text></Pressable>
    </View>
  );
});
```

> [!TIP]
> Prefer several atomic selectors (`const a = useStore((s) => s.a); const b = useStore((s) => s.b);`) over one object selector. Each is a primitive comparison, nothing allocates, and nothing can loop. Reach for `useShallow` when you genuinely need a derived collection or a tuple.

### Persisting to MMKV with versioning and migration

```typescript
// features/prefs/prefsStore.ts
import { createMMKV } from 'react-native-mmkv';
import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';

const mmkv = createMMKV({ id: 'zustand' });

// A StateStorage adapter: synchronous, so hydration completes during store creation.
export const mmkvStorage: StateStorage = {
  getItem: (name) => mmkv.getString(name) ?? null,
  setItem: (name, value) => mmkv.set(name, value),
  removeItem: (name) => { mmkv.remove(name); },
};

type Currency = 'USD' | 'EUR' | 'PKR';

type PrefsState = {
  currency: Currency;
  haptics: boolean;
  recentSearches: string[];
  sessionBannerDismissed: boolean;        // UI-only: deliberately not persisted
  actions: {
    setCurrency: (c: Currency) => void;
    toggleHaptics: () => void;
    addRecentSearch: (q: string) => void;
    dismissBanner: () => void;
  };
};

type PersistedPrefs = Pick<PrefsState, 'currency' | 'haptics' | 'recentSearches'>;

export const usePrefsStore = create<PrefsState>()(
  persist(
    (set) => ({
      currency: 'USD',
      haptics: true,
      recentSearches: [],
      sessionBannerDismissed: false,
      actions: {
        setCurrency: (currency) => set({ currency }),
        toggleHaptics: () => set((s) => ({ haptics: !s.haptics })),
        addRecentSearch: (q) =>
          set((s) => ({ recentSearches: [q, ...s.recentSearches.filter((x) => x !== q)].slice(0, 10) })),
        dismissBanner: () => set({ sessionBannerDismissed: true }),
      },
    }),
    {
      name: 'prefs',                                   // storage key, must be unique per store
      storage: createJSONStorage(() => mmkvStorage),
      version: 3,
      // Persist a whitelist: never actions, never transient UI flags, never secrets.
      partialize: (s): PersistedPrefs => ({ currency: s.currency, haptics: s.haptics, recentSearches: s.recentSearches }),
      migrate: (persisted, fromVersion) => {
        const old = (persisted ?? {}) as Record<string, unknown>;
        // v1 stored currency in lowercase; v3 renamed vibration to haptics and added recentSearches.
        if (fromVersion < 2) {
          old.currency = String(old.currency ?? 'usd').toUpperCase();
        }
        if (fromVersion < 3) {
          old.haptics = old.vibration ?? true;
          delete old.vibration;
          old.recentSearches = [];
        }
        return old as PersistedPrefs;
      },
      // Explicit shallow merge: stored fields win, fields missing from older data keep their defaults.
      merge: (persisted, current) => ({ ...current, ...(persisted as Partial<PersistedPrefs>) }),
      onRehydrateStorage: () => (_state, error) => {
        if (error) {
          // Corrupted or unmigratable data: drop it rather than crash on launch.
          mmkv.remove('prefs');
        }
      },
    },
  ),
);

export const usePrefsActions = () => usePrefsStore((s) => s.actions);
```

Note how `actions` survives hydration: `partialize` never wrote it, and the default shallow merge keeps the current value for keys that are not in the stored object. If you write a custom `merge` that replaces the state, you must keep the actions yourself.

### Waiting for hydration with asynchronous storage

```tsx
// shared/useHydrated.ts
import { useSyncExternalStore } from 'react';

type PersistApi = {
  persist: { hasHydrated: () => boolean; onFinishHydration: (fn: () => void) => () => void };
};

// Works for any persisted store; returns true immediately for synchronous storages like MMKV.
export function useHydrated(store: PersistApi): boolean {
  return useSyncExternalStore(
    (onChange) => store.persist.onFinishHydration(onChange),
    () => store.persist.hasHydrated(),
  );
}

// Usage with an AsyncStorage-backed store:
// const ready = useHydrated(useDraftsStore);
// If reading or migrating fails, hasHydrated() stays false: drop the bad value in
// onRehydrateStorage and call persist.rehydrate(), or this gate never opens.
// if (!ready) return <SplashPlaceholder />;
```

### Immer middleware for nested updates

```typescript
// features/editor/editorStore.ts
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';

type Block = { id: string; text: string; marks: { bold: boolean; italic: boolean } };

type EditorState = {
  doc: { title: string; blocks: Block[] };
  actions: {
    toggleBold: (blockId: string) => void;
    renameDoc: (title: string) => void;
  };
};

export const useEditorStore = create<EditorState>()(
  immer((set) => ({
    doc: { title: 'Untitled', blocks: [] },
    actions: {
      // With immer, set accepts a recipe that mutates a draft; structural sharing is preserved.
      toggleBold: (blockId) =>
        set((draft) => {
          const block = draft.doc.blocks.find((b) => b.id === blockId);
          if (block) block.marks.bold = !block.marks.bold;
        }),
      renameDoc: (title) =>
        set((draft) => {
          draft.doc.title = title;
        }),
    },
  })),
);
```

Without immer, `toggleBold` needs three levels of spreads. With it, the code is direct, and only the changed block, the `blocks` array and `doc` get new references; other blocks keep theirs, so memoised block components skip rendering. The same Immer rules as Redux Toolkit apply: mutate the draft or return a new value, never both.

### One bound store from slices

```typescript
// app/boundStore.ts
import { create, type StateCreator } from 'zustand';

type SessionSlice = {
  userId: string | null;
  signIn: (userId: string) => void;
  signOut: () => void;
};

type WishlistSlice = {
  wished: Record<string, true>;
  toggleWish: (productId: string) => void;
};

type AppState = SessionSlice & WishlistSlice;

// Each slice is typed against the whole state, so it can read and reset other slices.
const createSessionSlice: StateCreator<AppState, [], [], SessionSlice> = (set) => ({
  userId: null,
  signIn: (userId) => set({ userId }),
  // One place resets everything that belongs to the user.
  signOut: () => set({ userId: null, wished: {} }),
});

const createWishlistSlice: StateCreator<AppState, [], [], WishlistSlice> = (set) => ({
  wished: {},
  toggleWish: (productId) =>
    set((s) => {
      const { [productId]: was, ...rest } = s.wished;
      return { wished: was ? rest : { ...s.wished, [productId]: true } };
    }),
});

export const useAppStore = create<AppState>()((...a) => ({
  ...createSessionSlice(...a),
  ...createWishlistSlice(...a),
}));
```

With middleware, the second generic of `StateCreator` lists the mutators, for example `StateCreator<AppState, [['zustand/immer', never]], [], WishlistSlice>`, and middleware is applied once around the combined creator, never inside individual slices.

> [!SENIOR]
> Zustand's documentation leans towards one store split into slices, Flux style; many production teams prefer several small stores per domain. One store makes cross-slice actions (reset on sign-out) trivial and gives one persisted blob and one DevTools timeline. Several stores give better ownership boundaries, independent persistence keys and versions, and smaller blast radius, at the cost of explicit coordination for cross-store reactions. I choose by team topology: one team, one bound store; several feature teams, one store per feature with a small shared "session" store and a documented reset protocol.

### Scoped stores with Context

```tsx
// features/booking/bookingStore.tsx
import { createContext, use, useState, type ReactNode } from 'react';
import { createStore, useStore } from 'zustand';

type BookingState = {
  step: 'route' | 'vehicle' | 'confirm';
  pickupId: string | null;
  vehicleClass: 'economy' | 'comfort' | null;
  actions: {
    choosePickup: (id: string) => void;
    chooseVehicle: (v: 'economy' | 'comfort') => void;
    back: () => void;
  };
};

// A factory, not a singleton: each booking flow gets its own store.
const createBookingStore = (initial?: Partial<Pick<BookingState, 'pickupId'>>) =>
  createStore<BookingState>()((set) => ({
    step: initial?.pickupId ? 'vehicle' : 'route',
    pickupId: initial?.pickupId ?? null,
    vehicleClass: null,
    actions: {
      choosePickup: (pickupId) => set({ pickupId, step: 'vehicle' }),
      chooseVehicle: (vehicleClass) => set({ vehicleClass, step: 'confirm' }),
      back: () => set((s) => ({ step: s.step === 'confirm' ? 'vehicle' : 'route' })),
    },
  }));

type BookingStore = ReturnType<typeof createBookingStore>;
const BookingStoreContext = createContext<BookingStore | null>(null);

export function BookingProvider({ children, initialPickupId }: { children: ReactNode; initialPickupId?: string }) {
  // useState with an initialiser: the store is created once per mounted flow and never replaced.
  const [store] = useState(() => createBookingStore({ pickupId: initialPickupId }));
  return <BookingStoreContext value={store}>{children}</BookingStoreContext>;
}

export function useBooking<T>(selector: (s: BookingState) => T): T {
  const store = use(BookingStoreContext);
  if (!store) throw new Error('useBooking must be used inside <BookingProvider>');
  return useStore(store, selector);
}
```

This is the Zustand equivalent of providing a Bloc for one route, or of a Riverpod `ProviderScope` override. The store is garbage collected when the flow unmounts, two flows on the navigation stack never share state, deep links can seed the initial state, and tests can render the provider with any initial state. The context value never changes, so Context adds no re-renders.

### Reacting outside React: session changes and an API client

```typescript
// app/session.ts
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import * as SecureStore from 'expo-secure-store';
import { queryClient } from './queryClient';
import { resetCart } from '../features/cart/cartStore';

type SessionState = {
  status: 'restoring' | 'signedOut' | 'signedIn';
  userId: string | null;
  actions: {
    restore: () => Promise<void>;
    signedIn: (userId: string, tokens: { access: string; refresh: string }) => Promise<void>;
    signOut: () => Promise<void>;
  };
};

export const useSessionStore = create<SessionState>()(
  subscribeWithSelector((set, get) => ({
    status: 'restoring',
    userId: null,
    actions: {
      restore: async () => {
        // An unreadable entry counts as signed out instead of leaving the app on the splash screen.
        const userId = await SecureStore.getItemAsync('userId').catch(() => null);
        if (get().status !== 'restoring') return;     // a sign-in finished first: keep it
        set({ status: userId ? 'signedIn' : 'signedOut', userId });
      },
      // Tokens go to the Keychain or Keystore through SecureStore; the store keeps only the user id.
      signedIn: async (userId, tokens) => {
        await Promise.all([
          SecureStore.setItemAsync('accessToken', tokens.access),
          SecureStore.setItemAsync('refreshToken', tokens.refresh),
          SecureStore.setItemAsync('userId', userId),
        ]);
        set({ status: 'signedIn', userId });
      },
      signOut: async () => {
        await Promise.all(['accessToken', 'refreshToken', 'userId'].map((k) => SecureStore.deleteItemAsync(k)));
        set({ status: 'signedOut', userId: null });
      },
    },
  })),
);

// One reaction, registered once at startup: when the user changes, user data goes.
useSessionStore.subscribe(
  (s) => s.userId,
  (userId, previousUserId) => {
    if (previousUserId !== null && userId !== previousUserId) {
      resetCart();                                 // the cart module clears memory and any persisted copy
      queryClient.clear();                         // server cache of the previous user
    }
  },
);

```

The `subscribe(selector, listener)` form comes from `subscribeWithSelector`; it calls the listener only when the selected value changes. Without that middleware, `subscribe((state, prev) => ...)` receives every change and you compare yourself. Code outside React reads with `getState()`, which always returns the latest value, so an API interceptor can check `useSessionStore.getState().status` without any hook.

Note that the session module calls `resetCart()`, a function the cart module exports, rather than reaching into the cart store: the cart module alone knows whether it is persisted and how to clear it. Problem 3 below turns this into a registry so no feature can forget.

### Async actions without races

```typescript
// features/search/searchStore.ts
import { create } from 'zustand';
import { api } from '../../api/client';

type Result = { id: string; title: string };

type SearchState = {
  query: string;
  status: 'idle' | 'loading' | 'error';
  results: Result[];
  actions: { setQuery: (q: string) => void };
};

let controller: AbortController | null = null;          // module scope: one search at a time
let timer: ReturnType<typeof setTimeout> | null = null;

export const useSearchStore = create<SearchState>()((set, get) => ({
  query: '',
  status: 'idle',
  results: [],
  actions: {
    setQuery: (query) => {
      set({ query });
      if (timer) clearTimeout(timer);
      controller?.abort();                                  // cancel the previous request
      if (!query.trim()) { set({ status: 'idle', results: [] }); return; }

      timer = setTimeout(async () => {
        const mine = new AbortController();
        controller = mine;
        set({ status: 'loading' });
        try {
          const results = await api.get<Result[]>(`/search?q=${encodeURIComponent(query)}`, { signal: mine.signal });
          if (get().query !== query) return;                // a newer query was typed meanwhile
          set({ status: 'idle', results });
        } catch {
          if (mine.signal.aborted) return;
          set({ status: 'error' });
        }
      }, 300);
    },
  },
}));
```

This shows the technique: `get()` always returns the latest state, so an async action can check whether its result is still relevant after an `await`. In production, search results are server state and I would rather keep only `query` in the store (or in the screen) and use TanStack Query with the debounced query as the key, which handles cancellation, caching and deduplication.

### Transient updates without re-rendering

```tsx
// features/downloads/DownloadProgress.tsx
import { useEffect } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useDownloadStore } from './downloadStore';

// The store updates progress many times per second. Instead of re-rendering through a selector,
// subscribe imperatively and push the value into a shared value that animates on the UI thread.
export function DownloadProgress({ id }: { id: string }) {
  // getState() here only seeds the initial value; updates arrive through the subscription below.
  const progress = useSharedValue(useDownloadStore.getState().progress[id] ?? 0);

  useEffect(() => {
    const push = (state: { progress: Record<string, number> }) => {
      progress.value = withTiming(state.progress[id] ?? 0, { duration: 120 });
    };
    push(useDownloadStore.getState());                    // catch up: id changed, or a change before this effect
    return useDownloadStore.subscribe(push);              // subscribe returns the unsubscribe function
  }, [id, progress]);

  const style = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));
  return <Animated.View style={[{ height: 4, backgroundColor: '#2f80ed' }, style]} />;
}
```

`subscribe` in an effect is the escape hatch for high-frequency values: the component renders once and the store drives the native side directly. Reanimated is covered in the Reanimated and Worklets topic.

### Testing stores and components

```typescript
// features/cart/cartStore.test.ts
import { selectItemCount, useCartStore } from './cartStore';

// Module singletons keep state between tests: reset to the initial state before each one.
beforeEach(() => {
  useCartStore.setState(useCartStore.getInitialState(), true);
});

it('adds and changes quantities', () => {
  const { add, setQuantity } = useCartStore.getState().actions;
  add('p1', 500);                                // no component is rendered, so no act() is needed
  add('p1', 500);
  setQuantity('p1', 4);
  expect(useCartStore.getState().lines.p1.quantity).toBe(4);
  expect(selectItemCount(useCartStore.getState())).toBe(4);
});

it('does not notify when the quantity is unchanged', () => {
  const listener = jest.fn();
  const unsubscribe = useCartStore.subscribe(listener);
  useCartStore.getState().actions.setQuantity('missing', 3);
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});
```

Store logic is tested without rendering anything, through `getState()` and the actions. Component tests render the real store, set up state with `setState` before rendering, and wrap store updates made directly from the test in `await act(async () => { ... })` (`act` is async in React Native Testing Library 14). The Zustand docs also describe a Jest mock of `zustand` that records every store created and resets them all after each test; it is worth adopting when the app has many stores. Scoped stores are even easier: render the provider with the initial state you need.

## Pitfalls and interview traps

> [!TRAP]
> **Calling the hook without a selector.** `const { lines, actions } = useCartStore()` subscribes to the whole store, so the component re-renders after every `set` anywhere in it. Always pass a selector, and export custom hooks so screens cannot forget.

> [!TRAP]
> **Object or array selectors in version 5.** `useCartStore((s) => ({ lines: s.lines, coupon: s.couponCode }))` returns a new object every time `getSnapshot` runs, which loops with "Maximum update depth exceeded". Use atomic selectors or wrap with `useShallow`. The same happens with fallbacks that allocate: `useStore((s) => s.items ?? [])` creates a new empty array each call; hoist a constant `EMPTY` array instead.

> [!TRAP]
> **Expecting a deep merge.** `set({ settings: { theme: 'dark' } })` replaces `settings` entirely; other settings vanish. `set` merges one level only. Spread nested objects, or use the immer middleware.

> [!TRAP]
> **`persist` without storage in React Native.** The default storage is `localStorage`, which does not exist in React Native, so nothing is saved and in current versions the first `set` throws. Always pass `storage: createJSONStorage(() => mmkvStorage)` or an AsyncStorage adapter.

> [!WARNING]
> **Persisting actions, UI flags or secrets.** Without `partialize`, everything serialisable in the store is written on every `set`. Functions are dropped by JSON but transient flags (`isLoading`, `bannerDismissed`) are restored on the next launch in a wrong state, and tokens end up in plain storage. Whitelist with `partialize`; keep tokens in SecureStore.

> [!TRAP]
> **Changing the persisted shape without bumping `version`.** The next release reads last release's JSON and merges it into the new shape, silently keeping renamed or removed fields and missing new ones. Bump `version` and write `migrate` for every shape change, and test migrations from each shipped version.

> [!TRAP]
> **Module singletons across users and tests.** A store created at import time lives as long as the JavaScript runtime. Without an explicit reset on sign-out, the next user sees the previous user's cart; without a reset in `beforeEach`, tests leak state into each other. Plan a reset path from day one.

> [!WARNING]
> **Middleware order.** Putting `immer` outside `persist`, or a DevTools wrapper inside `persist`, changes what each layer sees. Keep `immer` innermost and observers outermost, and apply middleware once around the combined store, not inside each slice.

> [!TRAP]
> **Reading state in render with `getState()`.** `const count = selectItemCount(useCartStore.getState())` in a component reads once and never subscribes, so the UI goes stale. `getState()` is for event handlers, effects and non-React code; render reads go through the hook.

> [!TRAP]
> **Putting server data in Zustand.** It is the same mistake as in Redux: you lose caching, deduplication, staleness and refetching, and you get two sources of truth after mutations. Keep server data in TanStack Query and ids or selections in Zustand.

## Interview questions

### Q1. What is Zustand, and how does it differ from Redux Toolkit?

Zustand is a minimal external store with a hook-based API. You create a store with a function that returns the initial state and the functions that change it; components read it with a selector. There is no provider, no action objects, no reducers and no required middleware.

Compared with Redux Toolkit: Redux models changes as serialisable events through reducers, which gives a full action history, middleware for cross-cutting behaviour, and strong conventions for large teams. Zustand models changes as method calls that set state directly, which is faster to write and read, much smaller, and easier to use outside React, but leaves conventions to the team. Both use `useSyncExternalStore` and selectors under the hood, so render performance is comparable when selectors are written well. I pick Redux Toolkit for large teams that want traceability and RTK Query; Zustand for small to mid teams with TanStack Query and little global client state.

### Q2. How does a Zustand store work internally?

It is a closure with the current state and a `Set` of listeners. `setState` accepts a partial object or an updater function; if the result is the same reference as the current state it does nothing, otherwise it creates a new state with `Object.assign({}, state, partial)` (one level deep) or replaces it with `replace: true`, then calls every listener synchronously with the new and previous state. `getState` returns the current state, `subscribe` adds a listener and returns an unsubscribe function, and `getInitialState` returns the state produced by the initialiser.

`create` builds that store and returns a hook bound to it. The hook calls React's `useSyncExternalStore` with the store's `subscribe` and a `getSnapshot` that applies your selector to `getState()`. Middleware wraps the initialiser to intercept `set`, `get` or the store API.

### Q3. When exactly does a component using a Zustand store re-render?

When the value its selector returns changes according to `Object.is`. After every `set` that produces a new state, every subscribed hook runs its selector; if the new result is the same reference or the same primitive as before, React does not re-render that component. If it differs, it does.

Corollaries: a hook with no selector re-renders on every change because the whole state object is new; a selector returning a primitive is the cheapest and safest; a selector returning an existing nested reference (`s.lines[id]`) re-renders only when that object is replaced; a selector building a new object or array must be stabilised with `useShallow` or it re-renders every time, and in version 5 it can loop.

### Q4. Why does this component crash with "Maximum update depth exceeded" in Zustand 5?

```tsx
const { count, total } = useCartStore((s) => ({ count: selectItemCount(s), total: selectSubtotalCents(s) }));
```

`useSyncExternalStore` calls the selector to get a snapshot, then calls it again to check that the snapshot is stable. Each call returns a new object, so React believes the store changed during render and re-renders until it hits its update limit. Version 4 hid this because its `use-sync-external-store` helper cached the selected value per state snapshot; version 5 uses React's hook directly and React enforces stable snapshots.

Fixes: two atomic selectors (`const count = useCartStore(selectItemCount)` and the same for `total`), which is my default; or `useCartStore(useShallow((s) => ({ count: ..., total: ... })))`, which returns the previous object when the new one is shallowly equal; or `createWithEqualityFn` from `zustand/traditional` with `shallow` to keep version 4 behaviour during a migration.

### Q5. How does `useShallow` work, and what are its limits?

It wraps your selector in a function that keeps the previous result in a ref. Each time the selector runs, it compares the new result with the previous one using `shallow`: same keys and `Object.is`-equal values for objects, same length and `Object.is`-equal items for arrays, and entry-by-entry for `Map` and `Set`. If they are equal it returns the **previous** reference, so React sees no change.

Its limit is depth. If `lines` were an array, `useShallow((s) => s.lines.map((l) => l.productId))` works because the items are strings. `useShallow((s) => s.lines.map((l) => ({ id: l.productId, qty: l.quantity })))` does not (it still loops), because every item is a new object. For derived collections of objects, select the stable source (`s.lines`) and derive with `useMemo` in the component, or keep the derived data normalised so the selector can return existing references.

### Q6. What does this print?

```typescript
const useCounter = create<{ n: number; inc: () => void }>()((set) => ({
  n: 0,
  inc: () => set((s) => ({ n: s.n + 1 })),
}));

const { inc } = useCounter.getState();
inc();
inc();
console.log(useCounter.getState().n);
```

It prints `2`. Zustand's `set` is synchronous: the new state is stored and listeners are notified before `set` returns, so `getState()` immediately reflects both increments. Components update on their next render, which React batches, so the screen re-renders once with `2`.

That is the opposite of React's `useState`, where reading the state variable after calling the setter in the same handler still shows the old snapshot. The synchronous model is why Zustand actions can call `get()` after an `await` to see the latest state and decide whether their result is still relevant.

### Q7. What is wrong with this action?

```typescript
updateTheme: (theme: 'light' | 'dark') => set({ settings: { theme } }),
// state.settings was { theme: 'light', fontScale: 1.2, haptics: true }
```

`set` merges one level deep, so `settings` is replaced by `{ theme }` and `fontScale` and `haptics` are lost. Correct versions: `set((s) => ({ settings: { ...s.settings, theme } }))`, or with the immer middleware `set((d) => { d.settings.theme = theme; })`. This is the most common Zustand bug in code review, and TypeScript does not catch it if `fontScale` and `haptics` are optional.

### Q8. Where should actions live, and are they stable?

In the store, defined by the initialiser, because then they can use `set` and `get` and are created exactly once. Their identity is stable for the life of the store, so components can select them without causing re-renders, and you can pass them as props to memoised children. I group them under an `actions` key: one selector returns the whole stable object, `persist` excludes it with one line in `partialize`, and the data part of the state stays easy to snapshot in tests.

An alternative style defines actions as plain module functions that call `useStore.setState` directly. It works well for code splitting and keeps the state object pure data, but loses the colocation. Either is fine; mixing both in one codebase is not.

### Q9. How do you compute derived values in Zustand?

With selectors. A selector function like `selectSubtotalCents(state)` computes from the state on every store change for every subscriber, so it must be cheap. If it returns a primitive, nothing else is needed. If it returns a new collection, either stabilise it with `useShallow` when items are primitives, or select the stable inputs and derive in the component with `useMemo` (or let the React Compiler memoise it). For heavy, shared derivations, a memoised selector library such as Reselect or `proxy-memoize` works with Zustand selectors too.

I do not store derived values in the state, because every action that changes an input then has to update them, and one forgotten path makes the UI inconsistent. Zustand has no built-in computed properties; if a team needs a graph of derived values, Jotai's derived atoms or MobX computed values fit better.

### Q10. How do you persist a Zustand store in React Native?

With the `persist` middleware and an explicit storage, because the default `localStorage` does not exist in React Native. I write an MMKV adapter with `getItem`, `setItem` and `removeItem`, pass it through `createJSONStorage`, give the store a unique `name`, and use `partialize` to whitelist only durable fields: no actions, no loading flags, no secrets. I set a `version` and a `migrate` function from day one.

With MMKV, which is synchronous, hydration completes during store creation, so the first render has persisted data. With AsyncStorage it completes later, so I gate the dependent UI on `persist.hasHydrated()` and `onFinishHydration`. Tokens never go here; they go to SecureStore, and the store keeps only the signed-in user id.

> [!SENIOR]
> I treat persisted shapes like a public API: each shape change bumps the version and ships a migration with a unit test that feeds the previous versions' JSON through `migrate`. And `onRehydrateStorage` handles errors by discarding the stored value, because a launch crash caused by persisted data is the worst kind of mobile bug: users cannot recover without reinstalling.

### Q11. Why is a Zustand store with middleware declared as `create<State>()(...)`?

Because of TypeScript inference. Middleware changes the store's type (persist adds `store.persist`, immer changes what `set` accepts, subscribeWithSelector adds an overload of `subscribe`). Zustand models this with "mutators" that each middleware adds to a type-level list. If you write `create<State>(persist(...))`, TypeScript cannot infer the mutator list because you supplied one generic explicitly and partial inference of generics is not supported. The curried form fixes `State` in the first call and lets the second call infer the middleware types.

The same reason explains the `StateCreator<State, Mutators, [], Slice>` generics in the slices pattern: the slice must declare which middleware it runs inside so that its `set` has the right type.

### Q12. One store with slices or several stores?

One bound store with slices is simpler for cross-cutting actions (sign-out resets everything in one `set`), gives one persisted blob, and is what the Zustand docs lean towards. Several stores give clearer ownership in a large codebase, separate persistence keys and migration versions, and let features be developed and tested independently.

My rule is team topology. A single team or a small app: one store with slices. Several feature teams: one store per feature, plus a small session store that others react to through `subscribe`, and a written rule that every feature registers a reset on sign-out. What I avoid is the middle ground of dozens of tiny stores with ad hoc cross-store calls inside actions, because the dependency graph becomes invisible.

### Q13. When would you create a store per component or per screen instead of a global one?

When the state belongs to an instance of a flow: a booking wizard, an editor, a chat thread, a product configurator that can appear twice on the stack. A global singleton would share state between instances and leak it across navigations. I create the store with `createStore` from `zustand/vanilla` inside `useState(() => createStore(...))` in a provider component, put the instance in Context, and read it with `useStore(store, selector)`.

Benefits: the store is garbage collected with the screen; deep links and tests can inject any initial state; and two instances are isolated by construction. The context value is the store instance, which never changes, so Context adds no re-renders. It is the same idea as a Bloc provided for one route or a Riverpod `ProviderScope` override.

### Q14. How do you use Zustand state outside React components?

Through the store API that the hook also exposes: `useStore.getState()` to read the latest value, `useStore.setState()` or an action from `getState().actions` to write, and `useStore.subscribe()` to react to changes. An API client reads the session status, a push notification handler adds an item to the cart, a deep link handler seeds a store before navigation.

Things to watch: `getState()` does not subscribe, so it must not be used to read during render; subscriptions created outside React must be cleaned up or registered once at startup; and cross-store reactions written with `subscribe` should live in one well-known module, not scattered in actions. For selective reactions, the `subscribeWithSelector` middleware gives `subscribe(selector, listener, { equalityFn, fireImmediately })`.

### Q15. How do you handle async actions and races in Zustand?

Async actions are just async functions in the store: set a loading status, await the work, then set the result. The traps are the same as anywhere else: overlapping calls can finish out of order, and the screen may be gone. I guard with three tools: an `AbortController` per operation, aborting the previous one when a new one starts; a check after each `await` using `get()` to make sure the result still matches the current input (for example the current query); and a status guard to ignore duplicate submissions (`if (get().status === 'submitting') return`).

For anything that is really server state (search results, lists, details) I do not write this by hand: TanStack Query handles cancellation, deduplication and stale responses, and the Zustand store keeps only the input (the query text) or nothing at all.

### Q16. How do Zustand and TanStack Query divide responsibilities?

TanStack Query owns everything the server owns: fetching, caching, staleness, background refetch on focus and reconnect, mutations, optimistic updates, pagination, offline persistence of the cache. Zustand owns what the client owns: the session status and user id, the cart contents as ids and quantities, preferences, UI flags shared across screens, drafts.

They meet at boundaries: a mutation's `onSuccess` may call a Zustand action (clear the cart after checkout); a Zustand subscription may clear the query cache on sign-out; a query key may include a value from a Zustand store (the selected currency). What I review against is duplication: a product object copied into Zustand, or a "loading" flag in Zustand for a request TanStack Query already tracks.

### Q17. How do you test code that uses Zustand?

Store logic is tested directly: call actions through `getState().actions`, assert on `getState()` and on selectors, and use `subscribe` with a mock to assert notifications. Because stores are module singletons, I reset them before each test with `useStore.setState(useStore.getInitialState(), true)`, or adopt the Jest mock from the Zustand docs that records every created store and resets them all automatically.

Component tests render real components with the real store, seed state with `setState` before rendering, and interact through React Native Testing Library. Scoped stores are easiest: render the provider with the initial state the test needs. I avoid mocking the store hook itself, because it couples tests to selector implementation details.

### Q18. How does a Zustand store compare with a Riverpod `Notifier` and a Cubit?

All three hold one immutable state value and expose methods that replace it. A Cubit calls `emit(newState)`; a Riverpod `Notifier` assigns `state = newState`; a Zustand store calls `set(partial)`, which merges one level. Consumers select a part: `context.select` or `BlocSelector`, `ref.watch(provider.select(...))`, and a Zustand selector. Dart compares with `==`, which `freezed` or `Equatable` override for value equality; Zustand compares with `Object.is`, so selectors must return primitives or existing references.

The bigger differences are lifecycle and dependencies. Riverpod creates providers lazily inside a container, disposes them with `autoDispose`, and lets providers depend on other providers reactively; Zustand stores are created at import, live forever unless scoped, and have no dependency graph, so cross-store logic uses `subscribe` or reads with `getState()`. Cubits are scoped by where you provide them in the widget tree; Zustand achieves scoping with a vanilla store in Context. And Zustand's state object usually contains its own actions, which neither Cubit state nor Riverpod state does.

### Q19. What changed from Zustand 4 to 5, and how would you migrate?

Version 5 requires React 18 or later and TypeScript 4.5 or later, drops default exports and the deprecated APIs from version 4, uses React's native `useSyncExternalStore`, and moves custom equality functions out of `create`: `useStore(selector, shallow)` no longer works, and you use `useShallow` or `createWithEqualityFn` from `zustand/traditional` (which needs the `use-sync-external-store` package). Selectors must return stable references, otherwise React loops. `setState(state, true)` with `replace` now requires a complete state in its types. And `persist` no longer writes the initial state to storage when the store is created (also backported to 4.5.5).

Migration steps: upgrade to the latest 4.x and fix deprecation warnings; switch default imports to named ones; search for selectors that return objects, arrays, or fallbacks like `?? []`, and fix them with atomic selectors or `useShallow`; replace equality-function arguments; run the app in development with Strict Mode to surface loops; and check any code that relied on the initial state being in storage.

### Q20. When would you not choose Zustand?

When the team needs what Zustand deliberately does not give. A large organisation that wants every state change to be a named event with middleware, an action log and strict conventions is better served by Redux Toolkit. An app with a dense graph of derived values, such as a spreadsheet-like editor or a form builder, fits Jotai's atoms or MobX's computed values better than hand-written selectors. A team used to SwiftUI Observation or MobX may be more productive with automatic tracking than with manual selectors.

And sometimes the answer is no library: if, after moving server data to TanStack Query and form state to react-hook-form, the remaining global state is a theme and a user id, Context is enough.

> [!SENIOR]
> When I adopt Zustand for a team, I write the missing conventions down on day one: custom hooks instead of raw store access, actions under `actions`, no selector without a reason to allocate, persisted stores always have `version` and `migrate`, every store registers a sign-out reset, no server data. Zustand's simplicity is its strength; without those few rules, it is also how codebases end up with forty slightly different stores.

## Problem solving

### Problem 1: Fix the re-render storm

A chat screen stutters while messages stream in. Find the problems and fix them.

```tsx
const useChat = create<{
  messages: Message[];
  typingUsers: string[];
  draft: string;
  addMessage: (m: Message) => void;
  setDraft: (d: string) => void;
}>()((set) => ({
  messages: [],
  typingUsers: [],
  draft: '',
  addMessage: (m) => set((s) => ({ messages: [...s.messages, m] })),
  setDraft: (draft) => set({ draft }),
}));

function ChatScreen() {
  const { messages, typingUsers, draft, setDraft } = useChat();
  return (
    <>
      <FlatList data={messages} renderItem={({ item }) => <Bubble message={item} />} />
      {typingUsers.length > 0 && <Text>{typingUsers.join(', ')} typing</Text>}
      <TextInput value={draft} onChangeText={setDraft} />
    </>
  );
}
```

#### Solution

Problems: `useChat()` without a selector re-renders the whole screen, including the list, on every keystroke (`draft`) and every typing indicator change; the draft is form state in a global store; and appending messages one by one during a burst creates many renders.

```tsx
type ChatState = {
  ids: string[];
  byId: Record<string, Message>;
  typingUsers: string[];
  actions: { addMessages: (ms: Message[]) => void; setTyping: (users: string[]) => void };
};

const EMPTY: string[] = [];

export const useChat = create<ChatState>()((set) => ({
  ids: [],
  byId: {},
  typingUsers: EMPTY,
  actions: {
    // Batch: the socket layer buffers messages for one frame and calls this once.
    addMessages: (ms) =>
      set((s) => {
        const byId = { ...s.byId };
        const added: string[] = [];
        for (const m of ms) {
          if (!byId[m.id]) added.push(m.id);
          byId[m.id] = m;
        }
        // An edit keeps the same ids array, so the list itself does not re-render.
        return { byId, ids: added.length ? [...s.ids, ...added] : s.ids };
      }),
    setTyping: (users) => set({ typingUsers: users.length ? users : EMPTY }),
  },
}));

function ChatScreen() {
  return (
    <>
      <MessageList />
      <TypingIndicator />
      <Composer />
    </>
  );
}

function MessageList() {
  const ids = useChat((s) => s.ids);                 // new array only when messages are added
  return <FlatList data={ids} keyExtractor={(id) => id} renderItem={renderBubble} />;
}
const renderBubble = ({ item }: { item: string }) => <BubbleById id={item} />;

const BubbleById = memo(function BubbleById({ id }: { id: string }) {
  const message = useChat((s) => s.byId[id]);       // same reference unless this message changed
  return <Bubble message={message} />;
});

function TypingIndicator() {
  const typing = useChat(useShallow((s) => s.typingUsers));
  return typing.length ? <Text>{typing.join(', ')} typing</Text> : null;
}

function Composer() {
  const [draft, setDraft] = useState('');           // form state stays local
  return <TextInput value={draft} onChangeText={setDraft} />;
}

declare function Bubble(p: { message: Message }): React.JSX.Element;
type Message = { id: string; text: string; authorId: string };
```

Now a keystroke re-renders only `Composer`, a typing change only `TypingIndicator`, a new message `MessageList` once per batch, and an edited message one `BubbleById`. Since `ids` grows by copying, a very long chat would be paginated or windowed; for real chat apps the message history usually lives in a database such as SQLite with the store holding only what is on screen, covered in the chat system design case study.

### Problem 2: Auto-generated selector hooks

Write `createSelectors(store)` so that `useCart.use.couponCode()` returns the `couponCode` field with a typed, atomic selector, for every top-level key of the store.

#### Solution

```typescript
import type { StoreApi, UseBoundStore } from 'zustand';

type WithSelectors<S> = S extends { getState: () => infer T }
  ? S & { use: { [K in keyof T]: () => T[K] } }
  : never;

export function createSelectors<S extends UseBoundStore<StoreApi<object>>>(_store: S) {
  const store = _store as WithSelectors<typeof _store>;
  store.use = {} as WithSelectors<typeof _store>['use'];
  for (const key of Object.keys(store.getState()) as Array<keyof ReturnType<S['getState']>>) {
    // Each generated hook is an atomic selector: re-renders only when that key changes.
    (store.use as Record<PropertyKey, () => unknown>)[key as PropertyKey] = () =>
      store((s) => s[key as keyof typeof s]);
  }
  return store;
}

// Usage
// export const useCart = createSelectors(useCartStore);
// const coupon = useCart.use.couponCode();
// const actions = useCart.use.actions();
```

This is the pattern from the Zustand docs. It removes the risk of forgetting a selector for simple reads. Its limits: only top-level keys, keys added after creation are not covered, and derived values still need hand-written selectors.

### Problem 3: Make sign-out safe across stores

The app has a persisted cart store, a persisted preferences store, an in-memory search store, and TanStack Query. After sign-out, a second user on the same device sometimes sees the first user's cart and recent searches for a moment. Design a reset that is complete, ordered and testable.

#### Solution

The flicker comes from two sources: some stores are not reset at all, and persisted stores are reset in memory but their storage is cleared after the UI has already re-rendered with the next user's session, or not cleared at all, so a cold start rehydrates old data.

```typescript
// app/sessionReset.ts
import { queryClient } from './queryClient';
import { useSessionStore } from './session';

type Resettable = { name: string; reset: () => void | Promise<void> };

const registry: Resettable[] = [];

// Each feature registers itself when its store module is loaded.
export function registerSessionReset(entry: Resettable) {
  registry.push(entry);
}

export async function endSession() {
  // 1. Stop reads for the old user first. This cancels queries only: a mutation already sent keeps running,
  //    so its callbacks must not write to the cache once the user has changed.
  await queryClient.cancelQueries();
  // 2. Reset every registered store, in memory and in storage. One failing reset must not block sign-out.
  const results = await Promise.allSettled(registry.map(async (r) => r.reset()));
  results.forEach((r, i) => {
    if (r.status === 'rejected') console.error(`Reset failed: ${registry[i].name}`, r.reason);
  });
  // 3. Drop server cache, then flip the session last, so the next screen renders from clean stores.
  queryClient.clear();
  await useSessionStore.getState().actions.signOut();
}
```

```typescript
// features/cart/cartStore.ts (persisted with persist and MMKV)
import { registerSessionReset } from '../../app/sessionReset';

export function resetCart() {
  useCartStore.setState(useCartStore.getInitialState(), true);          // memory, actions included; persist also writes it
  useCartStore.persist.clearStorage();                                  // then remove the key it just wrote
}
registerSessionReset({ name: 'cart', reset: resetCart });
```

```typescript
// features/prefs/prefsStore.ts: device-level preferences survive sign-out; user-specific fields do not.
registerSessionReset({
  name: 'prefs.recentSearches',
  reset: () => usePrefsStore.setState({ recentSearches: [] }),           // persist writes the change
});

// features/search/searchStore.ts (in memory only)
registerSessionReset({
  name: 'search',
  reset: () => useSearchStore.getState().actions.setQuery(''),           // also cancels the timer and the request
});
```

The design points an interviewer looks for: a single `endSession` entry point used by manual sign-out and by session expiry; a registry so a new feature cannot forget to participate (a unit test can assert that every persisted store name is registered); the session status flips **last**, so no screen renders the signed-out or next-user state while old data still exists; device-level preferences (currency, haptics) are deliberately kept while user data is cleared; and `getInitialState()` with `replace: true` restores a store exactly, including its actions. It replaces the `resetCart()` subscription in the session module shown earlier, so the session module no longer imports features. The same protocol works with Redux Toolkit, where it is a `signedOut` action handled by every slice plus a listener for storage and cache.

## Recap

- A Zustand store is a closure with state and a `Set` of listeners; `set` is synchronous, merges one level deep into a new object, and notifies every listener unless you return the same state.
- The hook is `useSyncExternalStore` with your selector; a component re-renders only when its selected value changes by `Object.is`. No selector means re-render on every change.
- Version 5 requires stable selector results: use atomic selectors, `useShallow` for shallow collections, hoisted constants for fallbacks, or `createWithEqualityFn` from `zustand/traditional` during migration.
- Keep actions in the store under an `actions` key, export custom hooks, compute derived values in selectors, never store them.
- `persist` in React Native needs an explicit storage; MMKV hydrates synchronously, AsyncStorage needs a hydration gate; always `partialize`, `version` and `migrate`; secrets go to SecureStore.
- Middleware order: `immer` innermost, `persist` around it, observers outermost; use the curried `create<State>()(...)` for correct types. The `devtools` middleware needs a browser extension, so use a React Native DevTools plugin such as Rozenite's.
- Structure: one store with slices for one team, a store per feature plus a session store for many teams; scoped stores via `createStore` in Context for per-flow state.
- Outside React: `getState`, `setState`, `subscribe` (with `subscribeWithSelector` for selective reactions); never `getState()` for render reads.
- Mapping: a Zustand store is a Riverpod `Notifier` or a Cubit without automatic lifecycle or a dependency graph; selectors are `select`; scoped stores are Bloc providers or `ProviderScope` overrides.
