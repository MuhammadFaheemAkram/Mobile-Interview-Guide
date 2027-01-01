---
title: Redux Toolkit & RTK Query
summary: "Modern Redux in React Native with Redux Toolkit 2 and React-Redux 9: the store and middleware pipeline, slices and Immer, typed hooks, memoised selectors, thunks and the listener middleware, entity adapters, RTK Query caching, tags, optimistic updates and token refresh, persistence with MMKV, and how it all maps to Bloc."
level: advanced
tags: [react-native, redux, redux-toolkit, rtk-query, state-management, selectors, immer, typescript]
checked: 2026-12-23
---

## Overview

Redux is a predictable state container: the whole client state is one immutable value, it changes only by **dispatching actions** (plain objects describing what happened), and **reducers** (pure functions) compute the next state. Because every change is a named, serialisable event, you get a full history in DevTools, easy testing, and a single place to add cross-cutting behaviour (logging, persistence, analytics) through middleware.

Hand-written Redux earned a reputation for boilerplate: action type constants, action creators, switch statements, spread-heavy immutable updates and a separate library for async. **Redux Toolkit (RTK)** is the official, opinionated way to write Redux today and removes most of that. **RTK Query**, shipped inside RTK, is a data fetching and caching layer comparable to TanStack Query. **React-Redux** connects the store to components with hooks.

Versions at the time of writing (December 2026): Redux Toolkit **2.17**, React-Redux **9.3**, Redux core **5.0**, Reselect **5.x**, Immer **11**. RTK 2 (December 2023) removed the object syntax for `extraReducers`, made `middleware` and `enhancers` callback-only in `configureStore`, added `combineSlices` with lazy injection, slice `selectors`, `create.asyncThunk` inside slices, and switched Reselect's default memoiser to `weakMapMemoize`. Infinite query endpoints arrived in RTK Query 2.6 (February 2025). Recent 2.x releases focused on performance (listener dispatch, entity adapter `removeMany`, RTK Query internals) and added helpers such as `selectByIds` on entity adapters.

What interviewers probe:

- The data flow and middleware pipeline, and how React-Redux decides to re-render.
- How Immer makes "mutating" reducers safe, and its traps.
- Selector design and memoisation, the most common source of Redux performance bugs.
- Where async logic goes: thunks, the listener middleware, or RTK Query.
- RTK Query's cache model: keys, subscriptions, tags, invalidation, optimistic updates, and React Native specifics like refetch on focus.
- Persistence, modularisation, testing and migration from legacy Redux.

> [!NOTE]
> **Coming from Flutter or iOS:** Redux Toolkit is the closest thing in React to Bloc, and closer still to TCA. A slice is a Bloc whose event handlers must be synchronous and pure; `useSelector` is `BlocSelector` or `context.select`; the listener middleware is `BlocListener` plus Bloc's event transformers; middleware is `BlocObserver`. RTK Query is what you would get if Riverpod's `FutureProvider.family` had built-in tag-based invalidation. The detailed mapping is below.

## How it works under the hood

### The store and the data flow

A Redux store is a small object with three methods: `getState()`, `dispatch(action)` and `subscribe(listener)`. Internally it holds the current state and a root reducer.

```mermaid
flowchart LR
  A["Component or listener"] -->|"dispatch action"| M["Middleware chain"]
  M -->|"thunks, listeners, RTK Query"| M
  M --> R["Root reducer"]
  R --> S["New state tree"]
  S --> N["Notify subscribers"]
  N --> U["useSelector reruns selectors"]
  U -->|"result changed"| RR["Component re-renders"]
```

1. Something dispatches an action, `{ type: 'cart/itemAdded', payload: {...} }`.
2. The action travels through **middleware**: functions that wrap `dispatch` and can log, delay, transform, swallow, or dispatch other actions. The thunk middleware lets you dispatch functions; the listener middleware runs effects after the reducer; RTK Query's middleware manages cache lifetimes and polling.
3. The root reducer computes the next state. With slices, the root reducer delegates each key (`cart`, `auth`, `api`) to that slice's reducer. Unchanged slices return their previous object, so the new tree shares structure with the old one.
4. The store notifies subscribers once per dispatch. React-Redux has one subscription per `Provider` and re-runs the selectors of mounted `useSelector` hooks.

### What `configureStore` sets up for you

`configureStore` creates the store with good defaults:

- **Middleware**: `redux-thunk`, plus in development an **immutability check** (throws if you mutate state outside a reducer), a **serialisability check** (warns when actions or state contain non-serialisable values such as `Date`, `Map`, class instances or functions), and an **action creator check** (warns if you dispatch an action creator instead of calling it). The development checks are removed in production builds.
- **Enhancers**: `autoBatchEnhancer`, which lets RTK Query mark low-priority actions so subscribers are notified once for a burst of them, plus the Redux DevTools extension hook when one is present (it is not in React Native, so you add a DevTools enhancer yourself, shown below).
- A combined root reducer if you pass an object of slice reducers.

In RTK 2 `middleware` and `enhancers` must be callbacks that receive the defaults: `middleware: (getDefault) => getDefault().concat(api.middleware)`. RTK 1 also accepted an array, which replaced the defaults; in RTK 2 a non-callback throws "`middleware` field must be a callback" in development.

### Immer: why "mutating" reducers are safe

Slice reducers are wrapped in Immer's `produce`. Your reducer receives a **draft**: a Proxy over the current state that records every write. When the reducer returns, Immer builds a new immutable state that copies only the changed path and reuses every untouched object (structural sharing). It also deep-freezes the result, in production too, so accidental mutation later has no effect, and throws in strict mode code.

```typescript
// You write this...
itemAdded(state, action: PayloadAction<{ id: string }>) {
  state.lines[action.payload.id].quantity += 1;
}
// ...and Immer produces the equivalent of:
// { ...state, lines: { ...state.lines, [id]: { ...state.lines[id], quantity: q + 1 } } }
```

The rules:

- Either mutate the draft **or** return a new value, never both. Returning a new object after mutating the draft throws.
- Reassigning the parameter (`state = initialState`) does nothing; to replace the whole slice, `return initialState`.
- Drafts are only valid during the reducer. Do not store a draft or pass it to async code; use `current(state)` to log a snapshot.
- Immer has a cost: proxies and copying. It is negligible for typical reducers, but a reducer that touches thousands of items per action is a place to write plain immutable code or rethink the shape.

### React-Redux: how `useSelector` decides to re-render

`Provider` puts the **store** (not the state) into React context. The context value never changes, so the provider itself never re-renders consumers. Each `useSelector(selector)` call uses `useSyncExternalStoreWithSelector`:

1. On every store notification, React-Redux runs `selector(state)` for every mounted `useSelector`.
2. It compares the result with the previous result using **reference equality** (`===`) by default, or the equality function you pass, such as `shallowEqual`.
3. Only if the result changed does that component re-render.

```mermaid
sequenceDiagram
  participant D as dispatch
  participant St as Store
  participant RR as React-Redux subscription
  participant A as CartBadge selector
  participant B as ProductRow selector
  D->>St: cart itemAdded
  St->>St: root reducer builds new tree
  St->>RR: notify once
  RR->>A: run selectItemCount, 3 vs 2
  A-->>A: changed, re-render
  RR->>B: run selectQuantity for p9, 0 vs 0
  B-->>B: equal, skip
```

Consequences:

- **Every selector runs on every dispatch.** Selectors must be cheap; expensive derivations must be memoised.
- **A selector that returns a new reference re-renders on every dispatch**, even unrelated ones: `state.cart.ids.map(...)`, `{ a, b }`, `items.filter(...)`. In development React-Redux 9 runs your selector twice on first call and warns if the two results differ (`stabilityCheck`), and warns if a selector returns the entire state (`identityFunctionCheck`).
- `useSelector((state) => state)` re-renders on every action in the app. Never do this outside a debugging screen.

Batching: React 18 and 19 batch updates automatically everywhere, and React Native 0.86 made `unstable_batchedUpdates` a no-op, so React-Redux's `batch` export is now just a pass-through kept for compatibility.

### Reselect and memoised selectors

`createSelector(inputSelectors, resultFn)` returns a selector that re-runs `resultFn` only when the input selector results change by reference. Since Reselect 5 (RTK 2) the default memoiser is `weakMapMemoize`, which caches results per distinct set of arguments in a tree of `WeakMap`s, so one selector instance works for many argument values (for example `selectLinesForCategory(state, category)` with several categories on screen). The older `lruMemoize` had a cache size of 1, which is why "selector factories per component" were a common pattern before.

Reselect 5 also has a development `inputStabilityCheck`: it runs input selectors twice and warns if they return different references for the same state, because an unstable input defeats memoisation entirely.

### Thunks and the listener middleware

Reducers are synchronous, so async logic lives elsewhere:

- **Thunks** are functions dispatched like actions: `dispatch(async (dispatch, getState) => {...})`. `createAsyncThunk` wraps one in a standard lifecycle, dispatching `pending`, then `fulfilled` or `rejected`, with an `AbortSignal`, a `condition` to skip, and `unwrap()` to get the result or throw.
- **The listener middleware** (`createListenerMiddleware`) runs effects **in response to actions or state changes**, after the reducer. An effect can `await` other actions (`take`, `condition`), `delay`, cancel previous runs of itself (`cancelActiveListeners`), fork child tasks and read state before and after. It replaces most uses of redux-saga and redux-observable with plain async functions.

| Need | Tool |
| --- | --- |
| User triggers one async operation and the caller needs the result | `createAsyncThunk` and `unwrap()` |
| "When X happens, do Y" across features, debounce, cancel previous, wait for Z | Listener middleware |
| Fetching and caching server data | RTK Query |
| Long-running, complex workflows with many steps | Listener middleware, or a state machine library |

### RTK Query's cache model

RTK Query stores server data inside the Redux state under `reducerPath` (usually `api`), so it shows up in DevTools and is driven by actions.

- **Cache key**: each `query` endpoint plus its serialised argument forms a cache entry: `getProduct("p1")` and `getProduct("p2")` are separate entries.
- **Subscriptions**: every mounted hook using an entry is a subscription. Two components requesting the same entry share one request (deduplication) and one cache entry.
- **Lifetime**: when the last subscriber unmounts, the entry is kept for `keepUnusedDataFor` seconds (60 by default), then removed. This is the equivalent of TanStack Query's `gcTime`.
- **Refetching**: by default RTK Query does not refetch an entry that already has data when a new component subscribes. You opt in with `refetchOnMountOrArgChange` (always, or if older than N seconds), `refetchOnFocus`, `refetchOnReconnect` and `pollingInterval`. Focus and reconnect require `setupListeners`, which in React Native needs a custom handler for `AppState` and network status.
- **Tags**: queries declare `providesTags`; mutations declare `invalidatesTags`. When a mutation finishes, every cached query providing an invalidated tag that still has subscribers is refetched, and unsubscribed ones are removed. This happens when the server answers with an error as well; pass a function, `invalidatesTags: (result, error) => (error ? [] : [...])`, to invalidate only on success. This is RTK Query's main tool for keeping data consistent without a normalised cache.
- **Manual cache updates**: `api.util.updateQueryData` applies an Immer recipe to a cached entry and returns a patch you can `undo()`, which is how optimistic updates work. `upsertQueryData` writes an entry directly.

RTK Query is a **document cache**, not a normalised one: the same product in a list response and a details response is stored twice. Tags or manual updates keep them in sync. That trade-off keeps it simple and predictable; Apollo-style normalisation is covered in the Realtime, WebSockets and GraphQL topic.

### Mapping to Bloc, Riverpod and TCA

| Redux Toolkit | Flutter | Swift (TCA) |
| --- | --- | --- |
| Action (`{ type, payload }`), dispatched with `dispatch(itemAdded(x))` | Bloc event, `bloc.add(ItemAdded(x))` | Action enum case, `store.send(.itemAdded(x))` |
| Slice reducer (sync, pure, one state out) | `on<Event>` handler, but those may be async and emit several states | `Reduce` returning state mutation and `Effect` |
| `createAsyncThunk` lifecycle actions | An async `on<Event>` that emits loading, success, failure states | `Effect.run` that sends response actions |
| Listener middleware with `cancelActiveListeners` | Event transformer `restartable()` | `.cancellable(id:cancelInFlight: true)` |
| Thunk `condition` returning false while pending | Event transformer `droppable()` | Guard in the reducer |
| `useSelector(selector)` with `===` | `BlocSelector`, `context.select`, `buildWhen` | `store.scope` or observing a sub-state |
| Middleware | `BlocObserver` | Reducer higher-order wrappers |
| `createSelector` | Getters on state with `Equatable`, or derived providers in Riverpod | Computed properties |
| RTK Query endpoint with tags | `FutureProvider.family` plus `ref.invalidate`, with cache lifetime like `keepAlive` timers | A dependency client plus manual caching |

The key difference from Bloc: there is one store for the whole app, divided into slices, rather than many Blocs provided at different levels of the tree. Scoping is done with selectors, not with provider placement.

## Code examples

The examples build a small shop: a cart (client state), a session (client state with secrets kept outside Redux), and products, orders and a wishlist (server state in RTK Query).

### Store setup with typed hooks

```typescript
// app/store.ts
import { combineSlices, configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { useDispatch, useSelector, useStore } from 'react-redux';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { rozeniteDevToolsEnhancer } from '@rozenite/redux-devtools-plugin';
import { cartSlice } from '../features/cart/cartSlice';
import { authSlice } from '../features/auth/authSlice';
import { api } from '../services/api';
import { listenerMiddleware } from './listeners';
import { loadPersistedCart, saveCart } from '../features/cart/cartPersistence';
import { apiClient } from '../services/apiClient';

// Lazy-loaded feature slices declare themselves on this interface (see the modular example).
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface LazyLoadedSlices {}

// combineSlices accepts slices and RTK Query APIs; each mounts at its own reducerPath.
export const rootReducer = combineSlices(cartSlice, authSlice, api).withLazyLoadedSlices<LazyLoadedSlices>();

export type RootState = ReturnType<typeof rootReducer>;

export function makeStore(preloadedState?: Partial<RootState>) {
  return configureStore({
    reducer: rootReducer,
    preloadedState,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        thunk: { extraArgument: { apiClient, persistCart: saveCart } },   // dependency injection for thunks
      })
        .prepend(listenerMiddleware.middleware)      // listeners see actions first
        .concat(api.middleware),                     // required for RTK Query lifetimes
    enhancers: (getDefaultEnhancers) =>
      __DEV__
        ? getDefaultEnhancers().concat(rozeniteDevToolsEnhancer({ maxAge: 30 }))
        : getDefaultEnhancers(),
  });
}

// MMKV is synchronous, so the persisted cart is part of the very first state.
export const store = makeStore({ cart: loadPersistedCart() });

export type AppStore = typeof store;
export type AppDispatch = AppStore['dispatch'];
export type AppThunkExtra = { apiClient: typeof apiClient; persistCart: typeof saveCart };

// Pre-typed hooks: use these everywhere instead of the plain ones.
export const useAppDispatch = useDispatch.withTypes<AppDispatch>();
export const useAppSelector = useSelector.withTypes<RootState>();
export const useAppStore = useStore.withTypes<AppStore>();

// React Native has no window focus or online events, so wire them by hand.
setupListeners(store.dispatch, (dispatch, { onFocus, onFocusLost, onOnline, onOffline }) => {
  const appStateSub = AppState.addEventListener('change', (status) => {
    dispatch(status === 'active' ? onFocus() : onFocusLost());
  });
  const unsubscribeNet = NetInfo.addEventListener((net) => {
    // isConnected is null while still unknown: do not report that as offline.
    dispatch(net.isConnected === false ? onOffline() : onOnline());
  });
  return () => {
    appStateSub.remove();
    unsubscribeNet();
  };
});
```

```tsx
// App.tsx
import { Provider } from 'react-redux';
import { store } from './app/store';

export default function App() {
  return (
    <Provider store={store}>
      <RootNavigator />
    </Provider>
  );
}

declare function RootNavigator(): React.JSX.Element;
```

> [!TIP]
> Export a `makeStore` factory even if the app uses one store. Tests create a fresh store per test with real reducers and a preloaded state, which is the Redux team's recommended testing approach, and a brownfield app with several React Native surfaces can decide whether they share one store.

### A cart slice with an entity adapter and slice selectors

```typescript
// features/cart/cartSlice.ts
import { createEntityAdapter, createSelector, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../../app/store';
import { signedOut } from '../auth/authSlice';
import { checkout } from './cartThunks';

export type CartLine = { productId: string; quantity: number; unitPriceCents: number };

// Normalised storage: { ids: string[], entities: Record<string, CartLine> }.
const linesAdapter = createEntityAdapter({
  selectId: (line: CartLine) => line.productId,
});

type CheckoutState =
  | { status: 'idle' }
  | { status: 'pending'; requestId: string }
  | { status: 'failed'; message: string }
  | { status: 'succeeded'; orderId: string };

// The order as first sent. It stays until the server gives a definite answer.
export type SentOrder = { key: string; lines: { productId: string; quantity: number }[]; couponCode: string | null };

export const initialCartState = linesAdapter.getInitialState({
  couponCode: null as string | null,
  order: null as SentOrder | null,
  checkout: { status: 'idle' } as CheckoutState,
});
export type CartSliceState = typeof initialCartState;

const isCurrent = (c: CheckoutState, requestId: string) => c.status === 'pending' && c.requestId === requestId;

export const cartSlice = createSlice({
  name: 'cart',
  initialState: initialCartState,
  reducers: {
    itemAdded(state, action: PayloadAction<{ productId: string; unitPriceCents: number }>) {
      const line = state.entities[action.payload.productId];
      if (line) line.quantity += 1;                       // Immer: mutate the draft
      else linesAdapter.addOne(state, { ...action.payload, quantity: 1 });
    },
    quantityChanged(state, action: PayloadAction<{ productId: string; quantity: number }>) {
      const { productId, quantity } = action.payload;
      if (quantity <= 0) linesAdapter.removeOne(state, productId);
      else linesAdapter.updateOne(state, { id: productId, changes: { quantity } });
    },
    couponApplied: {
      // prepare normalises the payload before it reaches the reducer and DevTools.
      reducer(state, action: PayloadAction<string>) {
        state.couponCode = action.payload;
      },
      prepare(code: string) {
        return { payload: code.trim().toUpperCase() };
      },
    },
    cartCleared() {
      return initialCartState;                            // return to replace, never reassign
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(checkout.pending, (state, action) => {
        state.checkout = { status: 'pending', requestId: action.meta.requestId };
        // Freeze the order at its first send: a retry repeats the same body with the same key.
        state.order ??= {
          key: action.meta.requestId,
          lines: state.ids.map((id) => ({ productId: id, quantity: state.entities[id].quantity })),
          couponCode: state.couponCode,
        };
      })
      .addCase(checkout.fulfilled, (state, action) => {
        if (!isCurrent(state.checkout, action.meta.requestId)) return state;   // signed out meanwhile
        return { ...initialCartState, checkout: { status: 'succeeded', orderId: action.payload.orderId } };
      })
      .addCase(checkout.rejected, (state, action) => {
        if (!isCurrent(state.checkout, action.meta.requestId)) return;
        if (action.meta.aborted) { state.checkout = { status: 'idle' }; return; }
        // Declined is settled, so the next tap is a new order. Unknown keeps the order and its key.
        if (action.payload?.outcome === 'declined') state.order = null;
        state.checkout = { status: 'failed', message: action.payload?.message ?? 'Checkout failed' };
      })
      .addCase(signedOut, () => initialCartState);       // the cart belongs to the session
  },
  // Slice selectors receive this slice's state; RTK wraps them to accept RootState.
  selectors: {
    selectCouponCode: (s) => s.couponCode,
    selectCheckout: (s) => s.checkout,
    selectQuantity: (s, productId: string) => s.entities[productId]?.quantity ?? 0,
  },
});

export const { itemAdded, quantityChanged, couponApplied, cartCleared } = cartSlice.actions;
export const { selectCouponCode, selectCheckout, selectQuantity } = cartSlice.selectors;

// Adapter selectors: selectAll is memoised and returns the same array while ids and entities are unchanged.
export const lineSelectors = linesAdapter.getSelectors((state: RootState) => state.cart);

// Derived values: memoised, recomputed only when the lines array changes.
export const selectCartTotals = createSelector([lineSelectors.selectAll], (lines) => ({
  itemCount: lines.reduce((n, l) => n + l.quantity, 0),
  subtotalCents: lines.reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0),
}));
```

Points worth saying in an interview:

- The entity adapter keeps lines normalised, so updating one quantity replaces one entity object and the `entities` map, while `ids` keeps its reference. Rows subscribed to their own entity do not re-render.
- `selectQuantity` returns a number, so it needs no memoisation. `selectCartTotals` returns an object, so it must be memoised or every subscriber re-renders on every dispatch.
- `signedOut` is handled here through `extraReducers`: other slices react to an event without the auth slice knowing about the cart. That is the "actions are events, not setters" principle.

### Components using the slice

```tsx
// features/cart/CartScreen.tsx
import { memo } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { useAppDispatch, useAppSelector } from '../../app/store';
import { lineSelectors, quantityChanged, selectCartTotals, selectCheckout } from './cartSlice';
import { checkout } from './cartThunks';

export function CartScreen({ onOrderPlaced }: { onOrderPlaced: (orderId: string) => void }) {
  const ids = useAppSelector(lineSelectors.selectIds);        // stable while no line is added or removed
  const { itemCount, subtotalCents } = useAppSelector(selectCartTotals);
  const checkoutState = useAppSelector(selectCheckout);
  const dispatch = useAppDispatch();

  const onCheckout = async () => {
    try {
      // unwrap() returns the fulfilled payload or throws the rejected value.
      const { orderId } = await dispatch(checkout()).unwrap();
      onOrderPlaced(orderId);
    } catch {
      // The failure is already in state (checkout.status === 'failed'); nothing else to do here.
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <FlatList data={ids} keyExtractor={(id) => id} renderItem={({ item }) => <CartRow productId={item} />} />
      <Text>{itemCount} items, {formatMoney(subtotalCents)}</Text>
      <Pressable disabled={checkoutState.status === 'pending'} onPress={onCheckout}>
        <Text>{checkoutState.status === 'pending' ? 'Placing order...' : 'Checkout'}</Text>
      </Pressable>
      {checkoutState.status === 'failed' ? <Text>{checkoutState.message}</Text> : null}
    </View>
  );
}

// Each row subscribes to its own entity: changing one quantity re-renders one row.
const CartRow = memo(function CartRow({ productId }: { productId: string }) {
  const line = useAppSelector((s) => lineSelectors.selectById(s, productId));
  const dispatch = useAppDispatch();
  if (!line) return null;
  return (
    <View>
      <Text>{productId} x{line.quantity}</Text>
      <Pressable onPress={() => dispatch(quantityChanged({ productId, quantity: line.quantity + 1 }))}>
        <Text>+</Text>
      </Pressable>
    </View>
  );
});

declare function formatMoney(minorUnits: number): string;   // uses the currency's own fraction digits
```

### `createAsyncThunk` with typed configuration

```typescript
// features/cart/cartThunks.ts
import { createAsyncThunk } from '@reduxjs/toolkit';
import { randomUUID } from 'expo-crypto';
import type { AppDispatch, AppThunkExtra, RootState } from '../../app/store';

// One pre-typed creator for the whole app, so every thunk knows the state, dispatch and extras.
export const createAppAsyncThunk = createAsyncThunk.withTypes<{
  state: RootState;
  dispatch: AppDispatch;
  extra: AppThunkExtra;
  rejectValue: { outcome: 'declined' | 'unknown'; message: string };
}>();

export const checkout = createAppAsyncThunk(
  'cart/checkout',
  async (_: void, { getState, extra, signal, rejectWithValue }) => {
    const { cart } = getState();
    extra.persistCart(cart);                                   // synchronous: the key survives an app kill
    // The `pending` reducer has already run and frozen the order. It holds ids and quantities only;
    // the server computes prices.
    const { key, ...body } = cart.order!;
    try {
      return await extra.apiClient.post<{ orderId: string }>('/checkout', body, {
        signal,                                                // aborts if thunkPromise.abort() is called
        headers: { 'Idempotency-Key': key },
      });
    } catch (e) {
      if (signal.aborted) throw e;                             // becomes rejected with meta.aborted
      if (isDefiniteRejection(e)) {
        return rejectWithValue({ outcome: 'declined', message: e instanceof Error ? e.message : 'Checkout failed' });
      }
      // Timeout, lost connection or 5xx: the order may exist, so the next tap must check, not order again.
      return rejectWithValue({ outcome: 'unknown', message: 'Not confirmed yet. Tap again to check your order.' });
    }
  },
  {
    idGenerator: () => randomUUID(),                           // the first request id is also the idempotency key
    // Skip entirely (no pending action) when a checkout is already running: a "droppable" thunk.
    condition: (_, { getState }) => getState().cart.checkout.status !== 'pending',
  },
);

// True only for an answer that settles it: a 4xx other than 408, 409 and 429.
declare function isDefiniteRejection(e: unknown): boolean;
```

While `order` is set, make the cart read-only: edits belong to the next order. The thunk returns a promise with extra methods: `abort()` cancels it (the signal fires and `rejected` is dispatched with `meta.aborted: true`), and `unwrap()` turns the result action back into a value or a thrown error. Errors inside a thunk never throw at the `dispatch` call site unless you `unwrap()`; they become `rejected` actions.

### Auth slice: keep secrets out of Redux

```typescript
// features/auth/authSlice.ts
import { createAction, createSlice, type PayloadAction } from '@reduxjs/toolkit';

type User = { id: string; name: string };

type AuthState =
  | { status: 'restoring' }
  | { status: 'signedOut'; reason: 'manual' | 'expired' | null }
  | { status: 'signedIn'; user: User };

// An action defined outside the slice so many slices can react to it.
export const signedOut = createAction<{ reason: 'manual' | 'expired' }>('auth/signedOut');

export const authSlice = createSlice({
  name: 'auth',
  initialState: { status: 'restoring' } as AuthState,
  reducers: {
    // Tokens are stored in SecureStore by the caller; Redux only learns who is signed in.
    restored(_state, action: PayloadAction<User | null>) {
      return action.payload ? { status: 'signedIn', user: action.payload } : { status: 'signedOut', reason: null };
    },
    signedIn(_state, action: PayloadAction<User>) {
      return { status: 'signedIn', user: action.payload };
    },
  },
  extraReducers: (b) => {
    b.addCase(signedOut, (_state, action) => ({ status: 'signedOut', reason: action.payload.reason }));
  },
  selectors: {
    selectAuthStatus: (s) => s.status,
    selectUser: (s) => (s.status === 'signedIn' ? s.user : null),
  },
});

export const { restored, signedIn } = authSlice.actions;
export const { selectAuthStatus, selectUser } = authSlice.selectors;
```

> [!WARNING]
> Never put access or refresh tokens in Redux state. The state is serialised by DevTools, often persisted to plain storage, and sometimes attached to crash reports. Store tokens in SecureStore or Keychain and Keystore, read them in the API layer, and keep only the user and status in Redux.

### Listener middleware: persistence, session reset and debounced search

```typescript
// app/listeners.ts
import { createListenerMiddleware, isAnyOf } from '@reduxjs/toolkit';
import type { AppDispatch, RootState } from './store';
import { signedOut } from '../features/auth/authSlice';
import { checkout } from '../features/cart/cartThunks';
import { saveCart, clearPersistedCart } from '../features/cart/cartPersistence';
import { api } from '../services/api';
import { searchChanged, searchResultsReceived } from '../features/search/searchSlice';

export const listenerMiddleware = createListenerMiddleware();
export const startAppListening = listenerMiddleware.startListening.withTypes<RootState, AppDispatch>();

// 1. Persist the cart whenever it changes, debounced to one write per 400 ms.
startAppListening({
  predicate: (_action, current, previous) => current.cart !== previous.cart,
  effect: async (_action, listenerApi) => {
    listenerApi.cancelActiveListeners();      // a newer change cancels the pending write
    await listenerApi.delay(400);             // throws if cancelled, so the write is skipped
    saveCart(listenerApi.getState().cart);
  },
});

// 2. One "session ended" reaction: clear server cache and persisted user data.
startAppListening({
  actionCreator: signedOut,
  effect: (_action, { dispatch }) => {
    dispatch(api.util.resetApiState());       // the next user must not see cached data
    clearPersistedCart();
  },
});

// 3. After an order is placed, the orders list is stale.
startAppListening({
  matcher: isAnyOf(checkout.fulfilled),
  effect: (_action, { dispatch }) => {
    dispatch(api.util.invalidateTags([{ type: 'Order', id: 'LIST' }]));
  },
});

// 4. Search as you type: debounce, cancel the previous run, ignore stale results.
startAppListening({
  actionCreator: searchChanged,
  effect: async (action, listenerApi) => {
    listenerApi.cancelActiveListeners();      // "restartable": only the latest query runs
    await listenerApi.delay(300);
    const query = action.payload.trim();
    if (!query) return;
    // pause() throws if a newer query cancelled this run, so an old response can't overwrite new results.
    const results = await listenerApi.pause(
      listenerApi.dispatch(api.endpoints.searchProducts.initiate(query, { subscribe: false })).unwrap(),
    );
    listenerApi.dispatch(searchResultsReceived({ query, ids: results.map((r) => r.id) }));
  },
});
```

`cancelActiveListeners()` cancels other running instances of the same listener; the cancelled instance's next (or current) `delay`, `take` or `pause` throws a `TaskAbortError`, which the middleware swallows. A plain `await` is not interrupted, so wrap requests in `pause`. That is a cleaner debounce than timers stored in module variables. In real code I would usually let a search screen use an RTK Query hook with a debounced argument; the listener version shows the technique for workflows that are not tied to one component.

### Persistence with MMKV

```typescript
// features/cart/cartPersistence.ts
import { createMMKV } from 'react-native-mmkv';
import { initialCartState, type CartSliceState, type SentOrder } from './cartSlice';

const storage = createMMKV({ id: 'cart' });
const KEY = 'cart';
const VERSION = 2;

type Persisted = {
  version: number;
  ids: string[];
  entities: CartSliceState['entities'];
  couponCode: string | null;
  order?: SentOrder | null;                  // an order with no answer yet, and its idempotency key
};

export function loadPersistedCart(): CartSliceState {
  const raw = storage.getString(KEY);
  if (!raw) return initialCartState;
  try {
    const data = JSON.parse(raw) as Persisted;
    if (data.version !== VERSION) return migrate(data);
    // Transient fields (checkout status) are never restored.
    return { ...initialCartState, ids: data.ids, entities: data.entities, couponCode: data.couponCode, order: data.order ?? null };
  } catch {
    storage.remove(KEY);                     // corrupted: start clean rather than crash on launch
    return initialCartState;
  }
}

export function saveCart(cart: CartSliceState) {
  const { ids, entities, couponCode, order } = cart;
  const data: Persisted = { version: VERSION, ids, entities, couponCode, order };
  storage.set(KEY, JSON.stringify(data));
}

export function clearPersistedCart() {
  storage.remove(KEY);
}

function migrate(_old: Persisted): CartSliceState {
  // Version 1 stored prices as floats; dropping an old cart is acceptable for this app.
  return initialCartState;
}
```

This hand-rolled approach (synchronous load into `preloadedState`, listener-driven save, explicit whitelist and version) is small and transparent. The popular alternative, `redux-persist`, still works but its last release (6.0.0) was in September 2019; if you use it, add its action types to the serialisability check's `ignoredActions`, give it an MMKV-backed storage adapter, persist a whitelist, and gate rendering with `PersistGate`. Persisting the RTK Query cache is possible through `extractRehydrationInfo`, but it is rarely worth it: stale server data on launch causes more confusion than a quick refetch.

### RTK Query: the API slice

```typescript
// services/api.ts
import {
  createApi,
  fetchBaseQuery,
  type BaseQueryFn,
  type FetchArgs,
  type FetchBaseQueryError,
} from '@reduxjs/toolkit/query/react';
import { signedOut } from '../features/auth/authSlice';
import { tokenStore } from './tokenStore';           // wraps expo-secure-store

export type Product = { id: string; name: string; priceCents: number; wished: boolean };
export type ProductPage = { items: Product[]; nextCursor: string | null };
export type Order = { id: string; totalCents: number; createdAt: string };

const rawBaseQuery = fetchBaseQuery({
  baseUrl: 'https://api.example.com/v1/',
  timeout: 15_000,
  // prepareHeaders may be async: read the access token from secure storage.
  prepareHeaders: async (headers) => {
    const token = await tokenStore.getAccessToken();
    if (token) headers.set('authorization', `Bearer ${token}`);
    return headers;
  },
});

// tokenStore.refresh() resolves to 'rejected' only when the server refuses the refresh token
// (400 or 401). Offline, a timeout or a 5xx is 'failed': the user stays signed in.
type RefreshResult = 'refreshed' | 'rejected' | 'failed';

// Single-flight refresh: many requests failing with 401 at once trigger one refresh.
let refreshInFlight: Promise<RefreshResult> | null = null;

function refreshOnce(): Promise<RefreshResult> {
  if (refreshInFlight) return refreshInFlight;
  const run: Promise<RefreshResult> = tokenStore
    .refresh()
    .catch((): RefreshResult => 'failed')
    .finally(() => {
      refreshInFlight = null;
    });
  refreshInFlight = run;
  return run;
}

const baseQueryWithReauth: BaseQueryFn<string | FetchArgs, unknown, FetchBaseQueryError> = async (
  args,
  apiCtx,
  extraOptions,
) => {
  if (refreshInFlight) await refreshInFlight;       // do not send with a token being replaced
  const sentWith = await tokenStore.getAccessToken();
  let result = await rawBaseQuery(args, apiCtx, extraOptions);

  if (result.error?.status === 401) {
    const current = await tokenStore.getAccessToken();
    // A late 401 for an old token: another request already refreshed, so do not refresh again.
    const outcome = current && current !== sentWith ? 'refreshed' : await refreshOnce();
    if (outcome === 'refreshed') {
      result = await rawBaseQuery(args, apiCtx, extraOptions);  // retry once with the new token
    } else if (outcome === 'rejected') {
      apiCtx.dispatch(signedOut({ reason: 'expired' }));
    }
  }
  return result;
};

export const api = createApi({
  reducerPath: 'api',
  baseQuery: baseQueryWithReauth,
  tagTypes: ['Product', 'Order'],
  keepUnusedDataFor: 120,                           // seconds after the last subscriber leaves
  refetchOnReconnect: true,
  endpoints: (build) => ({
    getProduct: build.query<Product, string>({
      query: (id) => `products/${id}`,
      providesTags: (_result, _error, id) => [{ type: 'Product', id }],
    }),

    // Cursor pagination with an infinite query endpoint (RTK 2.6+).
    getProducts: build.infiniteQuery<ProductPage, string, string>({
      infiniteQueryOptions: {
        initialPageParam: '',                        // empty cursor means the first page
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        // maxPages would cap memory, but it also requires getPreviousPageParam (a backwards cursor).
      },
      query: ({ queryArg: category, pageParam }) => ({
        url: 'products',
        params: pageParam ? { category, cursor: pageParam } : { category },
      }),
      providesTags: (result) => [
        { type: 'Product', id: 'LIST' },
        ...(result?.pages.flatMap((p) => p.items.map((i) => ({ type: 'Product' as const, id: i.id }))) ?? []),
      ],
    }),

    searchProducts: build.query<Product[], string>({
      query: (q) => ({ url: 'products/search', params: { q } }),
      keepUnusedDataFor: 10,                         // searches are rarely revisited
    }),

    getOrders: build.query<Order[], void>({
      query: () => 'orders',
      providesTags: [{ type: 'Order', id: 'LIST' }],
    }),

    // Optimistic update with rollback.
    setWished: build.mutation<void, { productId: string; wished: boolean }>({
      query: ({ productId, wished }) => ({ url: `wishlist/${productId}`, method: wished ? 'PUT' : 'DELETE' }),
      async onQueryStarted({ productId, wished }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          api.util.updateQueryData('getProduct', productId, (draft) => {
            draft.wished = wished;                   // Immer recipe on the cached entry
          }),
        );
        try {
          await queryFulfilled;
        } catch (e) {
          const status = (e as { error?: FetchBaseQueryError }).error?.status;
          if (typeof status === 'number' && status < 500 && status !== 408 && status !== 429) {
            patch.undo();                            // server said no: roll back
          } else {
            // Timeout, offline or 5xx: it may have been saved, so ask the server instead of flipping back.
            dispatch(api.util.invalidateTags([{ type: 'Product', id: productId }]));
          }
        }
      },
      // The product also appears in list pages, which hold their own copy: refetch them.
      invalidatesTags: [{ type: 'Product', id: 'LIST' }],
    }),
  }),
});

export const {
  useGetProductQuery,
  useGetProductsInfiniteQuery,
  useSearchProductsQuery,
  useGetOrdersQuery,
  useSetWishedMutation,
} = api;
```

### Using the hooks in screens

```tsx
// features/products/ProductFeed.tsx
import { FlatList, Text } from 'react-native';
import { useGetProductsInfiniteQuery } from '../../services/api';

export function ProductFeed({ category }: { category: string }) {
  const { data, isLoading, isError, refetch, isFetching, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useGetProductsInfiniteQuery(category);

  if (isLoading) return <Text>Loading...</Text>;
  // Only when there is nothing to show: a failed next page must not replace the loaded list.
  if (isError && !data) return <Text onPress={() => void refetch()}>Could not load. Tap to retry.</Text>;

  const items = data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <FlatList
      data={items}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => <ProductCard id={item.id} name={item.name} />}
      onEndReached={() => { if (hasNextPage && !isFetching) void fetchNextPage(); }}
      onEndReachedThreshold={0.5}
      refreshing={isFetching && !isFetchingNextPage}
      onRefresh={refetch}
    />
  );
}

declare function ProductCard(p: { id: string; name: string }): React.JSX.Element;
```

```tsx
// features/products/ProductDetails.tsx
import { skipToken } from '@reduxjs/toolkit/query/react';
import { Pressable, Text } from 'react-native';
import { useGetProductQuery, useSetWishedMutation } from '../../services/api';

export function ProductDetails({ productId }: { productId: string | undefined }) {
  // skipToken: do not run the query until we have an id (no conditional hook calls).
  const { data: product, isFetching } = useGetProductQuery(productId ?? skipToken, {
    refetchOnMountOrArgChange: 30,                  // refetch if older than 30 s when the screen opens
  });
  const [setWished, { isLoading: saving }] = useSetWishedMutation();

  if (!product) return <Text>{isFetching ? 'Loading...' : 'Could not load this product'}</Text>;
  return (
    <Pressable disabled={saving} onPress={() => setWished({ productId: product.id, wished: !product.wished })}>
      <Text>{product.wished ? 'Remove from wishlist' : 'Add to wishlist'}</Text>
    </Pressable>
  );
}
```

`isLoading` is true only for the first load of an entry with no data; `isFetching` is true for any request in flight, including background refetches. Showing a full-screen spinner on `isFetching` makes the app flash on every focus refetch.

### Modular features with `combineSlices` injection

```typescript
// features/loyalty/loyaltySlice.ts
import { createSlice, type PayloadAction, type WithSlice } from '@reduxjs/toolkit';
import { rootReducer } from '../../app/store';

const loyaltySlice = createSlice({
  name: 'loyalty',
  initialState: { points: 0, tier: 'bronze' as 'bronze' | 'silver' | 'gold' },
  reducers: {
    pointsEarned(state, action: PayloadAction<number>) {
      state.points += action.payload;
    },
  },
  selectors: {
    selectPoints: (s) => s.points,
  },
});

// Make RootState aware of the lazily added key, still typed.
declare module '../../app/store' {
  export interface LazyLoadedSlices extends WithSlice<typeof loyaltySlice> {}
}

// Adds the reducer the first time this module is imported.
const injected = loyaltySlice.injectInto(rootReducer);
export const { selectPoints } = injected.selectors;  // safe before any action: uses initialState
export const { pointsEarned } = loyaltySlice.actions;
```

In a monorepo this lets each feature package own its slice and register it when its screens load, without the app shell importing every feature. Bundle splitting matters less in React Native than on the web, but the ownership boundary matters a lot for large teams and brownfield platforms.

### Testing with a real store

```typescript
// features/cart/cart.test.ts
import { makeStore } from '../../app/store';
import { itemAdded, quantityChanged, selectCartTotals, selectQuantity } from './cartSlice';
import { signedOut } from '../auth/authSlice';

describe('cart', () => {
  it('updates totals through real reducers and selectors', () => {
    const store = makeStore();
    store.dispatch(itemAdded({ productId: 'p1', unitPriceCents: 250 }));
    store.dispatch(itemAdded({ productId: 'p1', unitPriceCents: 250 }));
    store.dispatch(quantityChanged({ productId: 'p1', quantity: 5 }));

    expect(selectQuantity(store.getState(), 'p1')).toBe(5);
    expect(selectCartTotals(store.getState())).toEqual({ itemCount: 5, subtotalCents: 1250 });
  });

  it('empties the cart when the session ends', () => {
    const store = makeStore();
    store.dispatch(itemAdded({ productId: 'p1', unitPriceCents: 250 }));
    store.dispatch(signedOut({ reason: 'manual' }));
    expect(store.getState().cart.ids).toHaveLength(0);
  });
});
```

The Redux team recommends integration-style tests: real store, real reducers, real selectors, network mocked at the HTTP level (MSW) for RTK Query. Testing individual action creators or mocking `useSelector` tests implementation details and breaks on refactors. Component tests render with a `Provider` around a fresh `makeStore()`, covered in the component testing topic.

## Pitfalls and interview traps

> [!TRAP]
> **Mutating the draft and returning a new value.** `state.items.push(x); return { ...state, loading: false };` throws "An immer producer returned a new value and modified its draft". Pick one style per reducer: mutate (`state.loading = false`) or return a fresh object.

> [!TRAP]
> **Reassigning `state` to reset.** `reset(state) { state = initialState; }` changes a local variable and does nothing. Write `reset: () => initialState`.

> [!TRAP]
> **Selectors that allocate.** `useAppSelector((s) => s.cart.ids.map((id) => s.cart.entities[id]))` returns a new array on every dispatch anywhere in the app, so the component re-renders on every action. Use `lineSelectors.selectAll` (memoised) or `createSelector`. React-Redux 9 warns about this in development with its `stabilityCheck`; treat the warning as a bug.

> [!TRAP]
> **Passing an array to `middleware` in RTK 2.** `middleware: [api.middleware]` throws in development, because the field must be a callback (in RTK 1 it silently dropped thunks and the dev checks). Always use the callback: `(getDefault) => getDefault().concat(api.middleware)`. Forgetting `api.middleware` entirely throws in development on the first query, with the message "Middleware for RTK-Query API ... has not been added to the store"; without that check, nothing would clean up, poll or refetch on invalidation.

> [!TRAP]
> **Expecting `dispatch(thunk())` to throw on failure.** A rejected thunk dispatches a `rejected` action and resolves its promise. A `try/catch` around `await dispatch(thunk())` catches nothing. Use `.unwrap()` when the caller needs to branch on success or failure.

> [!WARNING]
> **Silencing the serialisability check.** Turning it off because a `Date` or a class instance triggers it hides a real problem: DevTools, persistence and time travel need plain data. Store ISO strings or timestamps, plain objects and ids. Only add precise `ignoredActions` or `ignoredPaths` for known third-party actions (for example redux-persist's).

> [!TRAP]
> **Putting fetched data in slices and in RTK Query.** Fetching products with a thunk into a `products` slice while also using RTK Query gives two caches that disagree. Pick RTK Query (or TanStack Query) for server data and keep slices for client state.

> [!TRAP]
> **`refetchOnFocus` does nothing in React Native.** `setupListeners(store.dispatch)` with no handler listens to browser `visibilitychange`, `focus` and `online` events, which do not exist in React Native. Pass a custom handler that maps `AppState` and NetInfo to `onFocus`, `onFocusLost`, `onOnline` and `onOffline`.

> [!WARNING]
> **DevTools memory on Android.** DevTools serialises the state for every action. A store with a large RTK Query cache and a high history limit can exhaust memory on a low-end Android device when the panel opens. Keep `maxAge` low and use sanitisers to strip bulky keys in development.

> [!TRAP]
> **Using `isFetching` as a loading screen.** `isFetching` is true during background refetches (focus, reconnect, invalidation), so a full-screen spinner flickers. Use `isLoading` (first load with no data) for skeletons and `isFetching` for a subtle indicator.

## Interview questions

### Q1. What problem does Redux solve, and what are its core principles?

Redux makes state changes predictable and traceable in apps where many parts of the UI read and change shared state. Its principles: one source of truth (a single state tree in one store), state is read-only (the only way to change it is to dispatch an action describing what happened), and changes are made by pure reducers that compute the next state from the previous one and the action.

What you get from that discipline: every change has a name and a payload you can log, replay and inspect in DevTools; reducers are trivially testable; cross-cutting behaviour goes in middleware once; and components read state through selectors without knowing who changed it. The cost is indirection: a change goes through an action, a reducer and a selector instead of a method call. Redux Toolkit exists to keep that cost low.

### Q2. What does Redux Toolkit add over hand-written Redux?

It removes boilerplate and builds in best practices. `configureStore` sets up thunks, development checks for mutation and non-serialisable values, and DevTools. `createSlice` generates action creators and action types from reducer functions, and uses Immer so reducers can be written as mutations. `createAsyncThunk` standardises async request lifecycles. `createEntityAdapter` provides normalised collections with CRUD reducers and memoised selectors. `createSelector` is re-exported from Reselect. The listener middleware handles reactive side effects. RTK Query adds data fetching and caching with generated hooks.

The practical result is far less code than legacy Redux, and a style guide that a large team can follow. The old `createStore` has been marked as deprecated in favour of `configureStore` since Redux 4.2 (it still works, and `legacy_createStore` is an alias without the warning).

### Q3. How can reducers in `createSlice` "mutate" state and still be pure?

They mutate an Immer **draft**, not the state. Immer passes a Proxy that records writes; when the reducer returns, Immer produces a new immutable object that copies only the changed path and reuses untouched branches, then freezes it. From the outside the reducer is pure: the input state is never modified and a new state comes out.

Rules to mention: either mutate the draft or return a new value, not both; to replace the whole slice return a value rather than assigning `state`; drafts must not escape the reducer (use `current(draft)` to log); and Immer adds overhead, which only matters for reducers touching very large collections in hot paths.

### Q4. How does a slice compare to a Bloc?

Both turn events into states. A Redux action is a Bloc event; `dispatch(itemAdded(x))` is `bloc.add(ItemAdded(x))`. The differences are important. A Bloc's `on<Event>` handler can be async and emit several states over time; a Redux reducer must be synchronous and return one state, so async work moves to thunks (which dispatch pending, fulfilled and rejected actions) or to the listener middleware. Bloc's event transformers map to Redux patterns: `restartable()` is a listener that calls `cancelActiveListeners()`, `droppable()` is a thunk with a `condition` that returns false while pending, `sequential()` is a listener that awaits a queue.

Another difference is topology: Flutter apps have many Blocs provided at different levels of the widget tree, while Redux has one store with many slices, and scoping comes from selectors. And any slice can react to any action through `extraReducers`, which in Bloc you would do with a `BlocListener` or stream subscriptions between Blocs. Cubit, with plain methods, is closer to Zustand than to Redux.

### Q5. How does `useSelector` decide whether to re-render?

React-Redux subscribes once to the store. After every dispatch it runs every mounted `useSelector`'s selector against the new state and compares the result with the previous result by reference (`===`), or with the equality function you pass. If the result is the same, the component does not re-render; if it differs, it does. The hook is built on `useSyncExternalStoreWithSelector`, so it is safe with concurrent rendering.

So two rules follow: selectors must be cheap because all of them run on every action, and they must return stable references for unchanged data. In development React-Redux 9 checks the second rule by calling the selector twice on first use and warning if the results differ.

> [!NOTE]
> **Coming from Flutter or iOS:** this is `BlocSelector` or `context.select`, with one difference: Dart uses `==`, which `Equatable` or `freezed` classes override to compare fields, so returning a new but equal object does not rebuild. JavaScript has no operator overloading, so a new object is always "different". Return primitives, existing references from state, or memoised results.

### Q6. What is wrong with this component, and how do you fix it?

```tsx
function ExpensiveList({ category }: { category: string }) {
  const items = useAppSelector((s) =>
    lineSelectors.selectAll(s).filter((l) => productCategory(l.productId) === category),
  );
  return <FlatList data={items} renderItem={renderLine} />;
}
```

`filter` creates a new array on every call, so this component re-renders after every action in the app, and the filter runs every time. The fix is a memoised selector that takes the category as an argument:

```typescript
export const selectLinesInCategory = createSelector(
  [lineSelectors.selectAll, (_s: RootState, category: string) => category],
  (lines, category) => lines.filter((l) => productCategory(l.productId) === category),
);
// In the component:
const items = useAppSelector((s) => selectLinesInCategory(s, category));
```

With Reselect 5's default `weakMapMemoize`, one selector instance caches results per argument, so several lists with different categories on screen do not evict each other's cache. Before RTK 2 you needed a selector factory per component instance for the same effect.

### Q7. Where should async logic live in Redux Toolkit?

It depends on the kind of logic. For server data, in RTK Query (or TanStack Query) and nowhere else, because caching, deduplication and invalidation are solved there. For a user-triggered operation whose caller needs the result (checkout, upload), in `createAsyncThunk`, with `unwrap()` at the call site. For reactive workflows ("when the session expires, clear the cache and show a banner", "debounce search", "when the order is placed, invalidate the orders list", "wait for both A and B"), in the listener middleware.

Redux-saga and redux-observable are still in older codebases. The listener middleware covers most of their use cases with plain async functions, which new team members can read without learning generators or RxJS. I would not introduce sagas in a new app in 2026.

### Q8. Walk through the lifecycle of a `createAsyncThunk`.

When dispatched, it first runs `condition` if provided; returning `false` skips the thunk entirely, without dispatching anything. Then it dispatches `pending` with `meta.requestId` and `meta.arg`, and calls the payload creator with the argument and a thunk API: `dispatch`, `getState`, `extra`, `signal`, `rejectWithValue`, `fulfillWithValue`. If the payload creator resolves, it dispatches `fulfilled` with the value as payload. If it throws, it dispatches `rejected` with a serialised error; if it returns `rejectWithValue(x)`, `rejected` carries `x` as payload instead. If `abort()` is called on the returned promise, the signal fires and `rejected` is dispatched with `meta.aborted: true`.

The promise returned by `dispatch` always resolves to the final action; `unwrap()` turns that into the payload or a thrown error. Slices handle the three actions in `extraReducers`. Request ids let you ignore stale responses when several calls overlap.

### Q9. What is wrong with each of these reducers?

```typescript
const slice = createSlice({
  name: 'list',
  initialState: { items: [] as string[], loading: false },
  reducers: {
    a(state, action: PayloadAction<string>) {
      state.items.push(action.payload);
      return { ...state, loading: false };
    },
    b(state) {
      state = { items: [], loading: false };
    },
    c(state, action: PayloadAction<string>) {
      fetch(`/log?item=${action.payload}`);
      state.items.push(action.payload);
    },
  },
});
```

`a` mutates the draft and returns a new object, which Immer rejects with an error. Choose one: `state.items.push(...); state.loading = false;`. `b` reassigns the local parameter and returns nothing, so the state does not change; it must `return { items: [], loading: false }`. `c` has a side effect in a reducer: it runs during dispatch, again whenever DevTools replays or recomputes the action history, and in every test that touches the reducer. Logging belongs in a listener or middleware.

### Q10. How does RTK Query's cache work?

Each query endpoint plus its serialised argument is a cache entry. Components subscribe through the generated hooks; two components asking for the same entry share one request and one entry. RTK Query counts subscriptions per entry. When the count drops to zero, a timer starts, `keepUnusedDataFor` seconds (60 by default), after which the entry is removed if nobody re-subscribed. Re-subscribing to an existing entry returns cached data immediately and does not refetch unless you ask (`refetchOnMountOrArgChange`), the data was invalidated, or a focus, reconnect or polling trigger fires.

All of this is ordinary Redux state under `state.api`, changed by actions, so DevTools shows every request, and listeners or other slices can react to RTK Query actions through `api.endpoints.x.matchFulfilled`.

### Q11. How do tags and invalidation work, and how would you tag a list?

Queries declare what they provide, mutations declare what they invalidate. A product detail query provides `{ type: 'Product', id }`. A list query provides a `LIST` tag plus a tag per item. An "update product" mutation invalidates that product's id tag, which refetches the detail and any list that contains it. A "create product" mutation invalidates `{ type: 'Product', id: 'LIST' }`, because the new item is in no existing list yet.

Invalidation only refetches entries that have active subscribers; unsubscribed entries are dropped. The trade-off compared with a normalised cache is extra requests: a single field change refetches whole lists. When that cost matters, I update caches manually with `updateQueryData` for each affected entry, or use the response of the mutation to `upsertQueryData`, and invalidate less.

### Q12. How do you implement an optimistic update with rollback in RTK Query?

In the mutation's `onQueryStarted`, dispatch `api.util.updateQueryData(endpoint, arg, recipe)` for each cache entry that should change immediately. It returns a patch result. Then `await queryFulfilled`; if the server refused, call `patch.undo()` to restore the previous data. After a timeout or a lost connection the outcome is unknown, so refetch instead of undoing. Optionally invalidate tags to resync with the server's truth.

The subtle parts: every cached copy of the item must be patched (detail entry, each list page that contains it), or the UI disagrees with itself; concurrent optimistic mutations on the same item can undo each other in the wrong order, so for toggles I either disable the control while pending or reconcile with the server response; and not everything should be optimistic. Likes, wishlist toggles and reordering are fine; payments and anything with server-side validation should be pessimistic with a clear pending state.

### Q13. Why does `refetchOnFocus` not work out of the box in React Native, and how do you fix it?

`setupListeners(dispatch)` with no second argument subscribes to browser events: `visibilitychange`, `focus`, `online` and `offline`. React Native has none of them. So focus and reconnect refetching silently never happen. The fix is the custom handler argument: subscribe to `AppState` changes and dispatch `onFocus` when the app becomes active and `onFocusLost` otherwise, and subscribe to NetInfo and dispatch `onOnline` and `onOffline`. Return a cleanup function. TanStack Query has the same requirement, solved with its `focusManager` and `onlineManager`, covered in the TanStack Query and Server State topic.

A related React Native specific: "focus" in React Navigation (a screen becoming visible) is different from app focus. For screen focus, refetch with `refetch()` in `useFocusEffect`, or rely on `refetchOnMountOrArgChange` if screens unmount.

### Q14. RTK Query or TanStack Query?

Both are excellent. RTK Query fits when the app already uses Redux: cache state is in the store, visible in DevTools, reachable from listeners and thunks, and endpoints are defined once in a central API slice with generated typed hooks. Tags give simple invalidation, and the OpenAPI codegen can generate the whole API slice.

TanStack Query fits when there is no Redux, or when you want its richer feature set: more flexible query keys and partial-key invalidation, `select` for per-component derived data, built-in persistence plugins for offline, a larger ecosystem, and first-class Suspense hooks. It is also framework agnostic, which matters if you share code with a web app that is not React.

For a team already on Redux, I pick RTK Query to keep one mental model. For a Zustand or Context app, TanStack Query. I avoid using both in one app.

### Q15. When and how do you normalise state?

Normalise when the same entity appears in several places or collections and is updated in place: cart lines, chat messages, a contact list edited from several screens. `createEntityAdapter` stores `{ ids, entities }`, gives you `addOne`, `upsertMany`, `updateOne`, `removeMany` and memoised `selectAll`, `selectById` and `selectByIds`, and optionally keeps ids sorted. Updating one entity replaces only that object, which is what makes per-row memoisation effective.

Do not normalise server responses by hand into slices when RTK Query or TanStack Query can hold them; they are document caches and you keep them consistent with tags or cache updates. Normalisation is for client-owned collections or for very large lists where you need fine-grained updates, for example messages streamed over a socket and upserted into an adapter.

### Q16. How do you handle access token refresh with RTK Query?

With a custom `baseQuery` that wraps `fetchBaseQuery`. It sends the request with the current token from secure storage. On a 401, it starts a refresh if none is in flight, shares that refresh promise with every other failing request (a single-flight lock, so ten parallel 401s cause one refresh), then retries the original request once. If the server rejects the refresh token, it dispatches a "session expired" action, which the auth slice and listeners handle: clear the cache, reset user data, navigate to sign-in.

Details that matter in production: a refresh that fails for another reason (offline, timeout, 5xx) must not sign the user out; a late 401 for an already replaced token retries with the new one instead of refreshing again; new requests wait for an in-flight refresh instead of using the old token; the refresh endpoint itself must not go through the reauth wrapper; and the refresh token lives in Keychain or Keystore, never in Redux. The Redux docs use `async-mutex` for the lock; a shared promise does the same thing without a dependency.

### Q17. How do you persist Redux state in React Native?

I persist a whitelist of client state, never server cache and never secrets. With MMKV I load synchronously before creating the store and pass the result as `preloadedState`, so there is no hydration gate or flash. I save from a listener that reacts to changes of the persisted slices, debounced with `cancelActiveListeners` and `delay`. The stored object has a version, and loading runs migrations or falls back to defaults on unknown or corrupted data.

The alternative is redux-persist with an MMKV storage adapter, `PersistGate` and ignored actions in the serialisability check. It is widely used but has not had a release since 2019, so for new apps I prefer the explicit version above, or a maintained library such as redux-remember. Whatever the tool, there must be one "session ended" path that clears persisted user data.

### Q18. Why does Redux warn about non-serialisable values, and what do you do about it?

Because Redux assumes state and actions are plain data. DevTools serialises them, persistence writes them as JSON, time travel replays them, and equality checks assume no hidden mutable state. A `Date`, `Map`, `Set`, class instance, promise or function breaks one of those, usually silently. The development check exists to catch it early.

So I store ISO strings or epoch milliseconds instead of `Date`, plain objects and arrays instead of `Map` and `Set`, ids instead of class instances, and keep callbacks and promises out of actions entirely. If a library dispatches its own non-serialisable actions (redux-persist's are the classic example), I add those exact action types to `ignoredActions` instead of disabling the check.

### Q19. How would you structure Redux in a large app with many feature teams?

Feature folders or packages, each owning its slice, selectors, thunks and listeners, and exposing a public API (actions and selectors) rather than its state shape. The app shell creates the store with `combineSlices` and core slices; features inject their reducers with `slice.injectInto(rootReducer)` when loaded, typed through a `LazyLoadedSlices` interface. RTK Query endpoints can be split with `api.injectEndpoints` so each feature adds its own endpoints to one shared API.

Cross-feature reactions go through events: the auth package exports `signedOut`, and the cart package handles it in `extraReducers`. Lint rules forbid deep imports into another feature's internals. This keeps the benefits of one store (one DevTools timeline, one middleware pipeline) without one team owning everyone's state.

> [!SENIOR]
> The governance part matters as much as the code: a short written guide (server data in RTK Query, actions named as past-tense events, selectors co-located with slices, no tokens in state, every slice handles `signedOut`), a code owner per slice, and DevTools sanitisers for sensitive fields. Without that, one store becomes a shared junk drawer within a year.

### Q20. How would you migrate a legacy Redux codebase to Redux Toolkit?

Incrementally, because RTK is compatible with existing reducers. Step one: replace `createStore` with `configureStore`, passing the existing root reducer and middleware. Nothing else changes, and you immediately get the development checks, which usually reveal a few mutation bugs worth fixing. Step two: convert one reducer at a time to `createSlice`, keeping the same action type strings if other code depends on them. Step three: replace `connect` with hooks in components as they are touched; `connect` still works in React-Redux 9. Step four: move data fetching from thunks and sagas to RTK Query feature by feature, which usually deletes the most code. Step five: replace sagas with listeners where they are simple.

I would measure progress by deleted lines and by fewer stale-data bugs, keep the test suite green at each step, and avoid a freeze. A big-bang rewrite of state management in a shipping mobile app is rarely justified.

### Q21. How do you keep Redux fast in a screen with hundreds of rows?

Subscribe at the right level. The list subscribes to the array of ids, which keeps its reference until rows are added or removed. Each memoised row subscribes to its own entity by id. Then changing one quantity re-renders one row, and the list does not re-render at all. Selectors stay cheap and allocation-free, and derived collections are memoised with `createSelector`.

Beyond that: keep high-frequency data out of Redux (typing, scroll, animation); batch bursts of socket messages into one `upsertMany` action rather than hundreds of actions; and remember that each dispatch runs every mounted selector, so a thousand mounted rows with heavy selectors cost a thousand calls per action. A virtualised list helps because unmounted rows have no subscriptions. Finally, profile with the React DevTools Profiler and check the JS frame rate on a low-end Android device, not just a simulator.

### Q22. How do you test Redux logic?

Mostly through integration tests with a real store: create a fresh store with `makeStore(preloadedState)`, dispatch actions, and assert on selectors. That covers reducers, selectors and listeners together and survives refactors of the state shape. For RTK Query and thunks, mock the network at the HTTP level with MSW rather than mocking `fetch` or the API module, then await the thunk's `unwrap()` or wait for the hook's state. Component tests render with a `Provider` around a fresh store and drive the UI with React Native Testing Library.

Pure reducers and selectors with tricky logic get small unit tests. I avoid snapshot tests of state and tests that assert which actions were dispatched, because they test implementation rather than behaviour.

## Problem solving

### Problem 1: Make a product grid re-render only the tapped card

A grid of 200 products shows a heart icon per card. The screen code is below. Tapping one heart re-renders all 200 cards. Fix it without changing the server API.

```tsx
function Grid() {
  const wished = useAppSelector((s) => s.wishlist.ids.reduce<Record<string, true>>((m, id) => ({ ...m, [id]: true }), {}));
  const products = useAppSelector((s) => s.catalog.products);
  return (
    <FlatList
      data={products}
      numColumns={2}
      renderItem={({ item }) => <Card product={item} wished={!!wished[item.id]} onToggle={() => toggle(item.id)} />}
    />
  );
}
```

#### Solution

Three problems: the `wished` selector builds a new object on every dispatch (re-rendering `Grid` on every action anywhere); `renderItem` and `onToggle` are new functions each render, so even a memoised `Card` re-renders; and the grid passes data to rows instead of letting rows subscribe to what they need. Also, `catalog.products` in a slice looks like server data that should be in RTK Query, but the task says to keep the API, so I leave the source and fix the subscriptions.

```tsx
// Both slices now also keep a Record for O(1) lookups: wishlist.byId (id to true) and catalog.byId (id to product).
export const selectIsWished = (s: RootState, id: string) => s.wishlist.byId[id] === true;
export const selectProductIds = createSelector([(s: RootState) => s.catalog.products], (ps) => ps.map((p) => p.id));

function Grid() {
  const ids = useAppSelector(selectProductIds);        // memoised: same array until products change
  return (
    <FlatList
      data={ids}
      numColumns={2}
      keyExtractor={(id) => id}
      renderItem={renderCard}                         // stable module-level function
    />
  );
}

const renderCard = ({ item }: { item: string }) => <Card productId={item} />;

const Card = memo(function Card({ productId }: { productId: string }) {
  const product = useAppSelector((s) => s.catalog.byId[productId]);   // existing reference
  const wished = useAppSelector((s) => selectIsWished(s, productId));  // boolean
  const dispatch = useAppDispatch();
  return (
    <ProductTile
      product={product}
      wished={wished}
      onToggle={() => dispatch(wishToggled(productId))}  // only this card re-renders on tap
    />
  );
});

declare const wishToggled: (id: string) => { type: string; payload: string };
declare function ProductTile(p: { product: unknown; wished: boolean; onToggle: () => void }): React.JSX.Element;
```

After a tap only the tapped card's `selectIsWished` result changes, so only that card renders. `Grid` does not re-render at all because `selectProductIds` returns the same array. If the catalog moves to RTK Query later, cards would select from the cached entry the same way (`api.endpoints.getProducts.select(arg)` composed with `createSelector`).

### Problem 2: A checkout workflow with the listener middleware

Requirements: when the user taps "Pay", create a payment intent, then wait for either a `paymentSheetCompleted` or `paymentSheetCancelled` action (dispatched by the native payment sheet bridge) with a 5 minute timeout, then confirm the order. A second tap while the flow is running must be ignored. Signing out must cancel the flow.

#### Solution

```typescript
import { createAction } from '@reduxjs/toolkit';
import { startAppListening } from '../../app/listeners';
import { signedOut } from '../auth/authSlice';

export const payTapped = createAction('checkout/payTapped');
export const paymentSheetCompleted = createAction<{ paymentIntentId: string }>('checkout/paymentSheetCompleted');
export const paymentSheetCancelled = createAction('checkout/paymentSheetCancelled');
export const checkoutStep = createAction<'creatingIntent' | 'awaitingSheet' | 'confirming' | 'done' | 'cancelled' | 'failed' | 'checkStatus'>('checkout/step');
export const presentPaymentSheet = createAction<{ clientSecret: string }>('checkout/presentPaymentSheet');

startAppListening({
  actionCreator: payTapped,
  effect: async (_action, listenerApi) => {
    // Droppable: while one flow runs, ignore further taps.
    listenerApi.unsubscribe();
    let mayHavePaid = false;
    try {
      // Cancel this flow if the user signs out meanwhile.
      const signOutWatcher = listenerApi.fork(async (forkApi) => {
        await forkApi.pause(listenerApi.take((a) => signedOut.match(a)));
        listenerApi.cancel();                                    // cancels the parent effect
      });

      listenerApi.dispatch(checkoutStep('creatingIntent'));
      const intent = await listenerApi.pause(listenerApi.extra.apiClient.post<{ clientSecret: string }>('/payment-intents', {}));

      listenerApi.dispatch(checkoutStep('awaitingSheet'));
      listenerApi.dispatch(presentPaymentSheet({ clientSecret: intent.clientSecret })); // handled by a native bridge listener

      // Wait for either outcome, or time out after five minutes.
      const outcome = await listenerApi.take(
        (a) => paymentSheetCompleted.match(a) || paymentSheetCancelled.match(a),
        5 * 60_000,
      );
      if (outcome === null) {
        listenerApi.dispatch(checkoutStep('checkStatus'));        // no answer is not "cancelled": ask the server
        return;
      }
      if (paymentSheetCancelled.match(outcome[0])) {
        listenerApi.dispatch(checkoutStep('cancelled'));
        return;
      }
      mayHavePaid = true;

      listenerApi.dispatch(checkoutStep('confirming'));
      const [completed] = outcome;
      if (paymentSheetCompleted.match(completed)) {
        await listenerApi.pause(listenerApi.extra.apiClient.post('/orders/confirm', { paymentIntentId: completed.payload.paymentIntentId }));
      }
      listenerApi.dispatch(checkoutStep('done'));
      signOutWatcher.cancel();
    } catch (e) {
      // TaskAbortError on cancellation is expected. After the sheet completed, an error in confirming
      // does not mean "failed": the money may have moved, so show "checking your order".
      if (!listenerApi.signal.aborted) listenerApi.dispatch(checkoutStep(mayHavePaid ? 'checkStatus' : 'failed'));
    } finally {
      listenerApi.subscribe();                                   // accept the next tap
    }
  },
});
```

This assumes the listener middleware was created with `createListenerMiddleware({ extra: { apiClient } })` and typed accordingly (`startListening.withTypes<RootState, AppDispatch, { apiClient: typeof apiClient }>()`). The server must not depend on the confirm call: the payment provider's webhook is what completes the order if the app dies or the user signs out after paying. Key techniques: `unsubscribe()`/`subscribe()` for "ignore while running", `take` with a timeout to wait for another action, `pause` so cancellation interrupts awaits, and `fork` for a child task watching sign-out. In Bloc terms this is a `droppable()` handler that awaits other events, which Bloc expresses less directly. A state machine library is the next step if the flow grows more branches.

### Problem 3: Convert a legacy reducer and a `connect`ed component

Convert this to RTK and hooks, preserving behaviour.

```javascript
const ADD_TODO = 'todos/ADD';
const TOGGLE_TODO = 'todos/TOGGLE';
export const addTodo = (text) => ({ type: ADD_TODO, payload: { id: Date.now().toString(), text } });
export const toggleTodo = (id) => ({ type: TOGGLE_TODO, payload: id });

export default function todos(state = [], action) {
  switch (action.type) {
    case ADD_TODO: return [...state, { ...action.payload, done: false }];
    case TOGGLE_TODO: return state.map((t) => (t.id === action.payload ? { ...t, done: !t.done } : t));
    default: return state;
  }
}

const mapState = (state) => ({ open: state.todos.filter((t) => !t.done) });
export default connect(mapState, { toggleTodo })(TodoList);
```

#### Solution

```typescript
import { createSelector, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';

type Todo = { id: string; text: string; done: boolean };

export const todosSlice = createSlice({
  name: 'todos',
  initialState: [] as Todo[],
  reducers: {
    // Keep the old action type names ('todos/ADD') if other code or persisted analytics depend on them;
    // here the slice generates 'todos/added' and 'todos/toggled'.
    added: {
      reducer(state, action: PayloadAction<Todo>) {
        state.push(action.payload);
      },
      // prepare keeps the reducer pure: the id is generated in the action creator, not the reducer.
      prepare(text: string) {
        return { payload: { id: nanoid(), text, done: false } };
      },
    },
    toggled(state, action: PayloadAction<string>) {
      const todo = state.find((t) => t.id === action.payload);
      if (todo) todo.done = !todo.done;
    },
  },
  selectors: {
    selectTodos: (s) => s,
  },
});

export const { added, toggled } = todosSlice.actions;
export const selectOpenTodos = createSelector([todosSlice.selectors.selectTodos], (todos) => todos.filter((t) => !t.done));
```

```tsx
export function TodoList() {
  const open = useAppSelector(selectOpenTodos);   // memoised: the old mapState re-rendered on every action
  const dispatch = useAppDispatch();
  return (
    <FlatList
      data={open}
      keyExtractor={(t) => t.id}
      renderItem={({ item }) => <TodoRow todo={item} onToggle={() => dispatch(toggled(item.id))} />}
    />
  );
}

declare function TodoRow(p: { todo: { id: string; text: string }; onToggle: () => void }): React.JSX.Element;
```

Notes for the interviewer: the old `mapState` returned a new filtered array each time, so `connect`'s shallow comparison saw a new `open` prop on every action; the memoised selector fixes a performance bug as a side effect. `Date.now()` ids collide when two todos are added in the same millisecond, so `nanoid` replaces it. If the action type strings must stay identical for a transition period, `createAction(ADD_TODO, prepare)` plus `createReducer` keeps them.

## Recap

- Redux: one store, actions describe what happened, pure reducers compute the next state, middleware wraps dispatch, subscribers re-run selectors.
- Redux Toolkit 2 with React-Redux 9 is the only sensible way to write Redux in 2026: `configureStore` (callback-style `middleware`), `createSlice` with Immer, slice `selectors`, `combineSlices` injection, `createEntityAdapter`, typed hooks via `.withTypes()`.
- Immer: mutate the draft or return a value, never both; never reassign `state`; no side effects in reducers.
- `useSelector` re-runs every selector on every dispatch and compares by `===`; keep selectors cheap and allocation-free, memoise derived data with `createSelector` (Reselect 5 `weakMapMemoize` caches per argument).
- Async: RTK Query for server data, `createAsyncThunk` plus `unwrap()` for one-off operations, listener middleware for reactive workflows (debounce, cancel, wait for actions).
- RTK Query: cache key is endpoint plus argument, subscriptions and `keepUnusedDataFor` control lifetime, tags drive invalidation, `updateQueryData` with `undo()` for optimistic updates, infinite queries since 2.6.
- React Native specifics: wire `setupListeners` to `AppState` and NetInfo, add a DevTools enhancer such as Rozenite's, persist with MMKV synchronously into `preloadedState`, keep tokens in secure storage.
- Mapping: actions are Bloc events, reducers are synchronous `on<Event>` handlers, listeners are transformers and `BlocListener`, selectors are `BlocSelector`; TCA is the closest Swift analogue.
- At scale: feature-owned slices, events over setters, one session-end reset, integration tests with a real store and MSW, incremental migration from legacy Redux.
