---
title: Context & useReducer at Scale
summary: Reducers, typed actions and discriminated unions, how useReducer and Context propagate updates inside React 19, the performance limits of context-based global state, and the splitting and store-in-context patterns that keep it fast.
level: advanced
tags: [react-native, react, state-management, context, usereducer, typescript, performance]
checked: 2026-12-23
---

## Overview

`useReducer` and Context are React's built-in tools for state that is more complex than a boolean and shared by more than one component. Together they look like a tiny Redux with no dependency: a reducer describes how state changes in response to actions, and a provider makes the state and `dispatch` available to the tree. Many teams start there, and many interviews probe whether you know **where that approach stops scaling** and what to do about it.

What interviewers want to hear:

- How a reducer works, why it must be pure, and how to type actions with discriminated unions so the compiler catches missing cases.
- What React does on `dispatch`: queueing, bailing out on identical state, batching, and Strict Mode's double invocation.
- How Context propagates a change, why every consumer re-renders, and why `React.memo` does not stop it.
- The patterns that keep it fast: splitting state from dispatch, splitting by domain and update frequency, memoising the value, and putting a store instance (not state) in context.
- When to stop and adopt a store library.

React 19 changed some surface API: `<Context value={...}>` is the provider (no `.Provider`), `use(Context)` can be called conditionally, and the `@types/react` 19 typings for `useReducer` infer types from the reducer instead of taking explicit generics. A senior answer names those.

The concepts of Context itself (creating, consuming, default values) are covered in the Context topic of the React fundamentals section; this topic is about using it with reducers for app state, at scale.

> [!NOTE]
> **Coming from Flutter or iOS:** a reducer with typed actions is a Bloc without streams: actions are events, the reducer is the `on<Event>` handler table, and the returned value is the new state. It is even closer to TCA's `Reducer`, minus effects. Context is `InheritedWidget` (and therefore Provider) or SwiftUI's `@Environment`. The important difference: `InheritedWidget` has `updateShouldNotify` and `InheritedModel` has aspects, so a dependant can opt out of some changes. React Context has neither. Every reader of a context re-renders when its value changes.

## How it works under the hood

### The reducer contract

A reducer is a pure function `(state, action) => newState`:

- **Pure**: same inputs, same output; no network calls, no storage writes, no `Date.now()` or random numbers inside (pass them in the action), no mutation of the input.
- **Immutable updates**: return a new object for anything that changed and reuse references for anything that did not. React decides whether to re-render by comparing the old and new state with `Object.is`. Mutating and returning the same object means React sees "no change" and skips the render.
- **Total**: handle every action type, or return the state unchanged for actions it does not own.

Purity is what makes reducers trivially testable (call them with plain objects) and what lets React call them more than once. Strict Mode calls your reducer twice in development, with the same inputs, and uses one result, precisely to surface impure reducers.

### What happens on `dispatch`

```mermaid
sequenceDiagram
  participant H as Press handler
  participant D as dispatch
  participant Q as Update queue on the fiber
  participant R as Render of CartProvider
  participant C as Context consumers
  H->>D: dispatch add item
  D->>Q: enqueue action, schedule render
  H->>D: dispatch apply coupon
  D->>Q: enqueue action, same batch
  Q->>R: render runs reducer for each queued action
  R->>R: compare new state with old using Object.is
  R->>C: new value, schedule every reader
  C->>C: re-render, even below memoised parents
```

Step by step:

1. `dispatch(action)` does not run the reducer immediately in most cases. It appends the action to an update queue on the component's fiber and schedules a render.
2. Several dispatches in the same event (or, since React 18, in the same task, promise callback or timeout) are **batched** into one render. In React Native 0.86 and later `unstable_batchedUpdates` is a no-op because batching is automatic everywhere.
3. During the next render, React processes the queue: it calls `reducer(state, action)` for each queued action in order.
4. If the final state is `Object.is` equal to the previous one, React bails out: it does not re-render the children. (It may still have to call the component function before it can know, which is why a reducer that returns `state` unchanged is cheap but not free.)
5. If the state changed, the component re-renders. If it renders a context provider whose `value` changed, every reader of that context is scheduled.

The `dispatch` function itself has a **stable identity** for the life of the component, so it is safe to pass down and to omit from effect dependencies (the lint rule knows this).

> [!TRAP]
> Reading state right after dispatching: `dispatch({ type: 'add' }); console.log(state.items.length)` logs the old length. `state` is the snapshot from this render; the new state exists only in the next render. Compute the next value yourself if you need it now, or react to it in the next render.

### Lazy initialisation

`useReducer(reducer, initialArg, init)` calls `init(initialArg)` once, on mount. Use it when the initial state is expensive or comes from synchronous storage such as MMKV. Writing `useReducer(reducer, readFromStorage())` instead calls `readFromStorage` on **every render** and throws the result away after the first.

### How Context propagates a change

A provider is a fiber that holds the current value. When a component reads it with `useContext(Ctx)` or `use(Ctx)`, React records a dependency on that fiber. When the provider re-renders with a new value (by `Object.is`), React walks the subtree below the provider looking for fibers that depend on that context and marks them for update, **including those below memoised components**. There is no selector and no per-field tracking: reading `ctx.user.name` and reading `ctx.cart` are the same dependency.

That gives two cost sources:

- **Consumer re-renders**: every reader re-renders on every value change. With one big `AppContext` that holds the session, cart, theme and a frequently changing value like "unread count", every reader re-renders whenever anything changes.
- **Accidental new values**: `<AppContext value={{ state, dispatch }}>` creates a new object on every render of the provider, so every consumer re-renders whenever the provider's parent re-renders, even when `state` did not change.

The React Compiler (1.0 since October 2025) automatically memoises the `{ state, dispatch }` object in the second case, because it can see the inputs did not change. It does **not** fix the first case: a real change still re-renders every reader. So the compiler removes accidental cost, not structural cost.

### React 19 API changes

- **`<Context value={x}>`** renders a provider directly. `<Context.Provider>` still works and will be deprecated in a future version.
- **`use(Context)`** reads a context like `useContext`, but can be called inside conditions and loops, after early returns. The re-render behaviour is identical.
- **Typing `useReducer`**: in `@types/react` 19 the signature infers state and action types from the reducer function. The React 18 style `useReducer<Reducer<State, Action>>(...)` explicit generic no longer type-checks. Type the reducer's parameters and let inference do the rest.

### When context-based state stops scaling

| Signal | Why it hurts | Usual fix |
| --- | --- | --- |
| A context value changes several times per second | Every consumer re-renders each time | Move that value to a store with selectors, or to local state |
| Many unrelated consumers of one big context | Changes in one domain re-render all domains | Split by domain and by update frequency |
| Components need one field of a large object | No selectors in Context | Store-in-context with `useSyncExternalStore` selectors, or a library |
| Logic needs async workflows, cancellation, cross-domain reactions | Reducers are synchronous; effects scattered in components | A store library with thunks or listeners, or a state machine |
| State must be read outside React (API client, push handler) | Context exists only inside the tree | An external store |

> [!SENIOR]
> The scaling limit of Context is not the number of providers; it is "frequency of change multiplied by number of readers". A theme context read by 500 components that changes once a day is perfect. A "now playing progress" context read by 20 components that changes 4 times a second is a performance bug. Design contexts by update frequency first, domain second.

## Code examples

### A typed cart reducer with discriminated unions

```typescript
// cart/cartReducer.ts
export type CartLine = { productId: string; quantity: number; unitPriceCents: number };

export type CartState = {
  lines: Record<string, CartLine>;     // keyed by productId for O(1) updates
  couponCode: string | null;
  status: 'idle' | 'checkingOut' | 'failed';
  error: string | null;
};

// A discriminated union: `type` is the tag; TypeScript narrows `action` in each case.
export type CartAction =
  | { type: 'itemAdded'; productId: string; unitPriceCents: number }
  | { type: 'quantityChanged'; productId: string; quantity: number }
  | { type: 'itemRemoved'; productId: string }
  | { type: 'couponApplied'; code: string }
  | { type: 'checkoutStarted' }
  | { type: 'checkoutSucceeded' }
  | { type: 'checkoutFailed'; message: string }
  | { type: 'cartCleared' };

export const initialCartState: CartState = {
  lines: {},
  couponCode: null,
  status: 'idle',
  error: null,
};

// Fails to compile if a new action type is added and not handled below.
function assertNever(x: never): never {
  throw new Error(`Unhandled action: ${JSON.stringify(x)}`);
}

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case 'itemAdded': {
      const existing = state.lines[action.productId];
      const quantity = (existing?.quantity ?? 0) + 1;
      return {
        ...state,
        lines: {
          ...state.lines,
          [action.productId]: { productId: action.productId, unitPriceCents: action.unitPriceCents, quantity },
        },
      };
    }
    case 'quantityChanged': {
      const line = state.lines[action.productId];
      if (!line || line.quantity === action.quantity) return state;   // no-op keeps the same reference
      if (action.quantity <= 0) {
        const { [action.productId]: _removed, ...rest } = state.lines;
        return { ...state, lines: rest };
      }
      return { ...state, lines: { ...state.lines, [action.productId]: { ...line, quantity: action.quantity } } };
    }
    case 'itemRemoved': {
      if (!(action.productId in state.lines)) return state;
      const { [action.productId]: _removed, ...rest } = state.lines;
      return { ...state, lines: rest };
    }
    case 'couponApplied':
      return { ...state, couponCode: action.code.trim().toUpperCase() };
    case 'checkoutStarted':
      // Guard illegal transitions inside the reducer: a second tap does nothing.
      return state.status === 'checkingOut' ? state : { ...state, status: 'checkingOut', error: null };
    case 'checkoutSucceeded':
      return initialCartState;
    case 'checkoutFailed':
      return { ...state, status: 'failed', error: action.message };
    case 'cartCleared':
      return initialCartState;
    default:
      return assertNever(action);
  }
}

// Derived values are functions of state, not stored fields.
export const selectItemCount = (s: CartState) =>
  Object.values(s.lines).reduce((n, l) => n + l.quantity, 0);

export const selectSubtotalCents = (s: CartState) =>
  Object.values(s.lines).reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);
```

Naming actions as past-tense events (`itemAdded`) rather than commands (`addItem`) follows the Redux style guide and reads well in logs: the reducer decides what an event means.

### Splitting state and dispatch into two contexts

```tsx
// cart/CartProvider.tsx
import { createContext, use, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import { createMMKV } from 'react-native-mmkv';
import { cartReducer, initialCartState, type CartAction, type CartState } from './cartReducer';

const storage = createMMKV({ id: 'cart' });

// Two contexts: components that only dispatch never re-render on state changes.
const CartStateContext = createContext<CartState | null>(null);
const CartDispatchContext = createContext<Dispatch<CartAction> | null>(null);

// Lazy init: runs once on mount. MMKV is synchronous, so there is no loading flash.
function initCart(fallback: CartState): CartState {
  const raw = storage.getString('cart.v1');
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Pick<CartState, 'lines' | 'couponCode'>;
    return { ...fallback, lines: parsed.lines ?? {}, couponCode: parsed.couponCode ?? null };
  } catch {
    return fallback;                       // corrupted data must never crash launch
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  // React 19 types infer CartState and CartAction from cartReducer; no generics needed.
  const [state, dispatch] = useReducer(cartReducer, initialCartState, initCart);

  // Persist only the durable part, and only when it actually changes.
  const durable = useMemo(() => ({ lines: state.lines, couponCode: state.couponCode }), [state.lines, state.couponCode]);
  usePersist('cart.v1', durable);

  return (
    // dispatch is stable forever, so readers of the outer context never re-render because of it.
    <CartDispatchContext value={dispatch}>
      <CartStateContext value={state}>{children}</CartStateContext>
    </CartDispatchContext>
  );
}

// Custom hooks hide the contexts and fail loudly when the provider is missing.
export function useCartState(): CartState {
  const ctx = use(CartStateContext);
  if (ctx === null) throw new Error('useCartState must be used inside <CartProvider>');
  return ctx;
}

export function useCartDispatch(): Dispatch<CartAction> {
  const ctx = use(CartDispatchContext);
  if (ctx === null) throw new Error('useCartDispatch must be used inside <CartProvider>');
  return ctx;
}

// Small persistence hook: write after commit, never inside the reducer.
function usePersist(key: string, value: unknown) {
  useEffect(() => {
    storage.set(key, JSON.stringify(value));
  }, [key, value]);
}
```

Now an "Add to cart" button that only calls `useCartDispatch()` never re-renders when the cart changes, while the cart badge that reads `useCartState()` does.

> [!TIP]
> Use `null` as the default value and throw in the hook. A non-null default (`createContext(initialCartState)`) hides a missing provider: the component silently reads a frozen default and dispatches into nothing. That bug usually appears in a modal or a second navigator rendered outside the provider.

### Async work belongs outside the reducer

```tsx
// cart/useCheckout.ts
import { useCallback, useLayoutEffect, useRef } from 'react';
import { randomUUID } from 'expo-crypto';
import { useCartDispatch, useCartState } from './CartProvider';
import { api } from '../api/client';

type Order = { key: string; lines: { productId: string; quantity: number }[]; couponCode: string | null };

// The reducer stays pure; this hook orchestrates the side effects and dispatches events.
export function useCheckout() {
  const state = useCartState();
  const dispatch = useCartDispatch();
  const running = useRef(false);
  const order = useRef<Order | null>(null);          // production code also saves this to disk before sending

  // Keep the latest state in a ref so the callback can stay stable.
  const latest = useRef(state);
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);

  return useCallback(async () => {
    if (running.current) return;                     // set synchronously: a double tap beats the re-render
    running.current = true;
    const s = latest.current;
    // Frozen at the first send. A retry repeats the same order with the same key.
    order.current ??= {
      key: randomUUID(),
      lines: Object.values(s.lines).map(({ productId, quantity }) => ({ productId, quantity })),
      couponCode: s.couponCode,
    };
    const { key, ...body } = order.current;

    dispatch({ type: 'checkoutStarted' });
    try {
      await api.post('/checkout', body, { headers: { 'Idempotency-Key': key } });
      order.current = null;
      dispatch({ type: 'checkoutSucceeded' });
    } catch (e) {
      if (isDefiniteRejection(e)) {
        order.current = null;                        // the server said no: the next tap is a new order
        dispatch({ type: 'checkoutFailed', message: e instanceof Error ? e.message : 'Checkout failed' });
      } else {
        // Timeout, lost connection or 5xx: the order may exist, so never say "failed" here.
        dispatch({ type: 'checkoutFailed', message: 'Not confirmed yet. Tap again to check your order.' });
      }
    } finally {
      running.current = false;
    }
  }, [dispatch]);
}

// True only for an answer that settles it: a 4xx other than 408, 409 and 429.
declare function isDefiniteRejection(e: unknown): boolean;
```

The guard is a ref, not `state.status`: two quick taps can both run before the next render, when `status` is still `'idle'`. The latest-state ref is updated in a layout effect because writing a ref during render breaks the rules of React (and the compiler's lint rule reports it). React 19.2's `useEffectEvent` covers the same need for effects, but it is not meant for event handlers passed as props, so the ref remains the common choice here. Both patterns are covered in the useEffect and Custom Hooks topics.

### An auth state machine with a reducer

Reducers shine when state is a set of **mutually exclusive phases**. Modelling them as a discriminated union makes impossible states unrepresentable.

```typescript
// auth/authReducer.ts
type User = { id: string; name: string };

export type AuthState =
  | { status: 'restoring' }                         // reading the token at launch
  | { status: 'signedOut'; reason?: 'expired' | 'manual' }
  | { status: 'signingIn' }
  | { status: 'signedIn'; user: User };

export type AuthEvent =
  | { type: 'restoreFinished'; user: User | null }
  | { type: 'signInRequested' }
  | { type: 'signInSucceeded'; user: User }
  | { type: 'signInFailed' }
  | { type: 'sessionExpired' }
  | { type: 'signedOut' };

export function authReducer(state: AuthState, event: AuthEvent): AuthState {
  switch (state.status) {
    case 'restoring':
      if (event.type === 'restoreFinished') {
        return event.user ? { status: 'signedIn', user: event.user } : { status: 'signedOut' };
      }
      return state;                                  // ignore everything else while restoring
    case 'signedOut':
      return event.type === 'signInRequested' ? { status: 'signingIn' } : state;
    case 'signingIn':
      if (event.type === 'signInSucceeded') return { status: 'signedIn', user: event.user };
      if (event.type === 'signInFailed') return { status: 'signedOut' };
      return state;
    case 'signedIn':
      if (event.type === 'sessionExpired') return { status: 'signedOut', reason: 'expired' };
      if (event.type === 'signedOut') return { status: 'signedOut', reason: 'manual' };
      return state;
  }
}
```

Switching on the **current state first** and then the event is how state machines are usually written: each phase lists only the events it accepts. `user` exists only when `status` is `'signedIn'`, so a component cannot read `state.user` without narrowing first. The navigation side (rendering an auth stack or the app stack from `status`) is covered in the Deep Links, Auth Flows and Navigation State topic. For larger machines with timers, parallel states and guards, XState is covered in the design patterns topic.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the sealed-class state of a Bloc (`sealed class AuthState` with `AuthRestoring`, `AuthSignedIn(user)`) or a Swift `enum AuthState { case signedIn(User) }`. TypeScript's discriminated unions give the same exhaustiveness checking through `never`, but they are structural: there are no classes, the `status` string literal is the tag.

### Splitting by domain and frequency

```tsx
// app/AppProviders.tsx
import type { ReactNode } from 'react';

// Ordered from rarely changing (outside) to frequently changing (inside), and split by domain.
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    // Theme changes with the system setting, auth on sign-in and sign-out,
    // flags once after the fetch, the cart on every edit.
    <ThemeProvider>
      <AuthProvider>
        <FeatureFlagsProvider>
          <CartProvider>
            {children}
          </CartProvider>
        </FeatureFlagsProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

declare function ThemeProvider(p: { children: ReactNode }): React.JSX.Element;
declare function AuthProvider(p: { children: ReactNode }): React.JSX.Element;
declare function FeatureFlagsProvider(p: { children: ReactNode }): React.JSX.Element;
declare function CartProvider(p: { children: ReactNode }): React.JSX.Element;
```

Order matters only for dependencies (the cart may need the user id). It does not matter for performance: a provider re-rendering does not re-render its `children` prop, because those elements were created by the parent and their props did not change. Only consumers of the changed context re-render.

### Store in context: selectors without a library

When a context's value changes often and consumers need different slices, keep the **state outside React** and put a stable store object in context. Components subscribe with `useSyncExternalStore` and a selector. This is the pattern Redux, Zustand's scoped stores and Jotai's `Provider` all use internally.

```tsx
// cart/cartStore.tsx
import { createContext, use, useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { cartReducer, initialCartState, type CartAction, type CartState } from './cartReducer';

function createCartStore(initial: CartState) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action: CartAction) {
      const next = cartReducer(state, action);      // same pure reducer as before
      if (next === state) return;
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
  };
}
type CartStore = ReturnType<typeof createCartStore>;

const CartStoreContext = createContext<CartStore | null>(null);

export function CartStoreProvider({ children, initial = initialCartState }: { children: ReactNode; initial?: CartState }) {
  // The initialiser runs once per provider instance; the context value never changes.
  const [store] = useState(() => createCartStore(initial));
  return <CartStoreContext value={store}>{children}</CartStoreContext>;
}

function useCartStore(): CartStore {
  const store = use(CartStoreContext);
  if (!store) throw new Error('Missing <CartStoreProvider>');
  return store;
}

// Re-renders only when the selected value changes. The selector must return a stable value.
export function useCartSelector<T>(selector: (s: CartState) => T): T {
  const store = useCartStore();
  const getSnapshot = useCallback(() => selector(store.getState()), [store, selector]);
  return useSyncExternalStore(store.subscribe, getSnapshot);
}

export function useCartDispatch() {
  return useCartStore().dispatch;                  // stable: belongs to the store object
}

// Usage: a row re-renders only when its own quantity changes.
export function CartQuantity({ productId }: { productId: string }) {
  const qty = useCartSelector(useCallback((s: CartState) => s.lines[productId]?.quantity ?? 0, [productId]));
  return <QuantityText value={qty} />;
}

declare function QuantityText(p: { value: number }): React.JSX.Element;
```

At this point you have written a small Zustand. That is the honest answer to "when do you adopt a library?": when you find yourself adding selectors with shallow equality, middleware for logging and persistence, DevTools and test utilities, the library is cheaper than your version.

### Testing reducers and providers

```tsx
// cart/cartReducer.test.ts
import { cartReducer, initialCartState, selectItemCount } from './cartReducer';

describe('cartReducer', () => {
  it('adds and increments lines', () => {
    const s1 = cartReducer(initialCartState, { type: 'itemAdded', productId: 'p1', unitPriceCents: 500 });
    const s2 = cartReducer(s1, { type: 'itemAdded', productId: 'p1', unitPriceCents: 500 });
    expect(s2.lines.p1.quantity).toBe(2);
    expect(selectItemCount(s2)).toBe(2);
    expect(s1.lines.p1.quantity).toBe(1);           // the previous state was not mutated
  });

  it('returns the same reference for no-op actions', () => {
    const s = cartReducer(initialCartState, { type: 'itemRemoved', productId: 'missing' });
    expect(s).toBe(initialCartState);               // lets React bail out of rendering
  });

  it('ignores a second checkout while one is in flight', () => {
    const started = cartReducer(initialCartState, { type: 'checkoutStarted' });
    expect(cartReducer(started, { type: 'checkoutStarted' })).toBe(started);
  });
});
```

Reducer tests are plain Jest with no rendering. Provider and hook tests use React Native Testing Library with a wrapper that renders the provider, covered in the Component Testing with React Native Testing Library topic.

## Pitfalls and interview traps

> [!TRAP]
> **Mutating state in a reducer.** `state.lines[id].quantity++; return state;` returns the same reference, so React bails out and the UI does not update. Worse, with Strict Mode's double call the quantity increments twice in development. Always return new objects along the changed path. (Redux Toolkit and Zustand's immer middleware let you write mutating code safely because Immer produces a new immutable state; plain `useReducer` does not.)

> [!TRAP]
> **Side effects in the reducer.** Calling `fetch`, writing to MMKV, or navigating inside a reducer runs them during render, possibly twice in development, and possibly for a render that React discards. Reducers compute; effects, event handlers, thunks or listeners act.

> [!TRAP]
> **A new context value on every render.** `<Ctx value={{ state, dispatch }}>` re-renders every consumer whenever the provider's parent re-renders. Pass `state` and `dispatch` in separate contexts, or memoise the object with `useMemo` (or let the React Compiler do it). Remember that memoising only removes accidental renders; real changes still reach every consumer.

> [!TRAP]
> **"`React.memo` will stop context re-renders."** It will not. Memo compares props; a component that reads a context re-renders when that context changes regardless of props or memoised parents. The only way to avoid it is to not read that context in that component (split contexts, or read a stable store and subscribe with a selector).

> [!TRAP]
> **Explicit generics on `useReducer` in React 19.** `useReducer<React.Reducer<State, Action>>(reducer, init)` was the React 18 typing idiom and fails to compile with `@types/react` 19. Type the reducer function's parameters and return type, and let `useReducer` infer.

> [!WARNING]
> **Calling the initialiser instead of passing it.** `useReducer(reducer, loadFromStorage())` reads storage on every render. Pass the function: `useReducer(reducer, fallback, loadFromStorage)`.

> [!TRAP]
> **One `AppContext` for everything.** It starts small and becomes a god object: session, cart, theme, unread counts and a toast queue. Every reader re-renders on every change, and every feature imports it. Split by domain and by update frequency from the start, and move high-frequency values to a store with selectors.

> [!WARNING]
> **Reading context outside React.** An API interceptor that needs the access token, a push notification handler that needs to add to the cart, or a navigation listener cannot call hooks. Context cannot serve them. Either pass values in explicitly or keep that state in an external store that both React and plain modules can use.

> [!TRAP]
> **Assuming `dispatch` returns the new state.** It returns `undefined`. If the caller needs the result, compute it with the reducer (`const next = reducer(state, action)`) or design the flow so the next render handles it.

## Interview questions

### Q1. What is a reducer and why must it be pure?

A reducer is a function from the current state and an action to the next state. It describes every possible state transition in one place, which makes the transitions easy to read, test and log.

It must be pure for three reasons. React compares the returned state with `Object.is` to decide whether to render, so returning a mutated input hides changes. React may call it more than once: Strict Mode calls it twice in development on purpose, and concurrent rendering can discard a render and redo it, so side effects inside would run an unpredictable number of times. And purity is what makes reducers testable with plain objects and makes time-travel debugging possible in Redux DevTools. Anything impure, like the current time, a generated id or a network response, comes in through the action.

### Q2. What happens between calling `dispatch` and the screen updating?

`dispatch` puts the action on an update queue attached to the component's fiber and schedules a render with a priority based on where it came from, for example a discrete user event. Multiple dispatches in the same task are batched. During the render, React runs the reducer over the queued actions to compute the new state. If the result is `Object.is` equal to the old state, React bails out and does not render children. Otherwise the component renders, React reconciles its output, and the commit phase applies changes through Fabric to native views. If the component renders a context provider and the value changed, every consumer of that context is scheduled in the same render pass.

In React Native the reducer and render run on the JS thread; Fabric then builds the shadow tree, Yoga computes layout, and the UI thread mounts the changes. So a slow reducer or a large re-render shows up as JS frame drops.

### Q3. How do you type actions so that a missing case is a compile error?

I use a discriminated union where each action has a literal `type`, and in the reducer's `switch` I end with a `default` branch that passes the action to a function taking `never`. If someone adds `{ type: 'giftWrapToggled' }` to the union and forgets the case, the `default` branch receives that type instead of `never` and the build fails.

The same trick works for state machines: a union of states keyed by `status`, so data that only exists in one phase (the `user` in `signedIn`) can only be read after narrowing. In React 19 I type the reducer's parameters and let `useReducer` infer the rest, because the old explicit generic form no longer type-checks.

### Q4. When would you choose `useReducer` over `useState`?

When the next state depends on the previous state in more than trivial ways, when several values change together, or when there are named transitions worth testing. A form wizard, a cart, an auth flow, an undoable editor, or anything modelled as a state machine reads better as a reducer. Other benefits: the logic moves out of the component into a pure function, `dispatch` is stable so passing it down does not break memoisation, and event names document intent.

For one or two independent values, `useState` is simpler. `useState` is in fact implemented as a `useReducer` with a built-in reducer that either replaces the value or calls your updater function.

### Q5. Does `React.memo` prevent a component from re-rendering when a context it reads changes?

No. `React.memo` only skips a render caused by the parent re-rendering with equal props. A context change schedules every reader directly, regardless of props and regardless of memoised components between the provider and the reader. So if `ProductRow` is memoised but calls `useCartState()`, every cart change re-renders every row.

The fix is structural: rows should not read the whole cart. Either pass the one value they need as a prop from a parent that reads the context, split the context, or subscribe with a selector from an external store.

### Q6. What is wrong with this provider?

```tsx
function SessionProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(sessionReducer, initialSession);
  return <SessionContext value={{ state, dispatch, isAdmin: state.user?.role === 'admin' }}>{children}</SessionContext>;
}
```

Every render of `SessionProvider` creates a new value object, so every consumer re-renders whenever the provider renders, even if `state` did not change. The provider renders when its own state changes, and also whenever its parent re-renders. Components that only need `dispatch` also re-render on every state change because state and dispatch share one context.

I would split it into a state context and a dispatch context, compute `isAdmin` in a custom hook (`useIsAdmin`) from the state rather than putting a derived value into the context, and if a combined value is really needed, memoise it with `useMemo([state])`. With the React Compiler the accidental object identity problem goes away, but the coupling of state and dispatch remains a design issue.

### Q7. How do you scale Context for app-wide state without performance problems?

Four patterns, in order of how often I use them. Split state from dispatch, because most components that change state do not need to read it. Split by domain and by update frequency, so a cart change does not re-render theme readers. Keep values stable with memoisation or the compiler. And for frequently changing or broadly read state, put a **store instance** in context instead of the state: the value never changes, and components subscribe with `useSyncExternalStore` and a selector.

The fourth pattern is effectively building a store library. When I find myself adding shallow equality, middleware and DevTools on top of it, I switch to Zustand or Redux Toolkit, which give me the same model with tooling. Context stays for dependency injection: the store instance, the API client, the theme.

### Q8. What does this log when the button is pressed?

```tsx
function Counter() {
  const [state, dispatch] = useReducer((s: { n: number }, a: { type: 'inc' }) => ({ n: s.n + 1 }), { n: 0 });
  return (
    <Button
      title="Add"
      onPress={() => {
        dispatch({ type: 'inc' });
        dispatch({ type: 'inc' });
        console.log(state.n);
      }}
    />
  );
}
```

It logs `0`, and after the render `state.n` is `2`. `state` is the snapshot captured by this render's closure; dispatches only enqueue actions. Unlike `setN(n + 1)` twice, which would give `1` because both read the same snapshot, a reducer receives the latest queued state for each action, so two `inc` actions really produce `2`. That is one practical advantage of reducers and updater functions over passing computed values.

### Q9. Where should side effects go when you use `useReducer`?

Outside the reducer. User-triggered effects go in event handlers or in custom hooks that wrap the handler: `useCheckout` dispatches `checkoutStarted`, awaits the API, then dispatches success or failure. Effects that synchronise with an external system after a state change go in `useEffect`, for example persisting the cart to MMKV after commit. For longer workflows that react to actions, like "when the session expires, clear the cart and show a banner", a plain reducer has no answer; that is where Redux's listener middleware, a state machine library or a store with actions is a better fit.

The guarantee I want is that the reducer can be called any number of times with the same input and nothing happens outside it.

### Q10. How would you initialise a reducer from persisted storage?

Pass an initialiser function as the third argument: `useReducer(cartReducer, initialCartState, initCart)`. React calls it once on mount. With MMKV, which is synchronous through JSI, the stored cart is in the first render, so there is no flash of an empty cart. `initCart` parses defensively: unknown versions or corrupted JSON fall back to the initial state instead of crashing on launch.

With an asynchronous store like AsyncStorage, the first render cannot have the data. Then I either render a loading or splash state until a `hydrated` action arrives, or keep the provider out of the tree until the data is loaded. Writing back happens in an effect after commit, limited to the durable fields, and ideally debounced.

### Q11. What is the difference between `useContext` and `use` for reading context in React 19?

They read the same value and cause the same re-renders. `use` is a more general API that can also unwrap a promise, and it is not bound by the usual rules for calling hooks at the top level: you can call `use(ThemeContext)` inside an `if` or after an early return. That lets a component skip reading a context in branches where it does not need it, for example reading a permissions context only when rendering an admin action.

The rule that remains is that `use` must still be called during render, inside a component or a hook, not in an event handler or effect.

### Q12. Why does the order of providers matter, and does a provider re-render its children?

Order matters for dependencies: a provider can only read contexts above it, so the cart provider that needs the user id must be inside the auth provider. It does not matter for performance in the way people often assume. When a provider's own state changes, it re-renders and returns `children`, but `children` is a prop holding elements that the parent created earlier. React sees the same element references and does not re-render them. Only components that read the changed context are re-rendered. So wrapping the whole app in a provider is not, by itself, a reason for the whole app to re-render.

### Q13. How do you model mutually exclusive UI phases?

With a discriminated union for state and a reducer that switches on the current status first. For a checkout: `idle`, `validating`, `awaitingPayment` with a payment intent id, `confirmed` with an order id, and `failed` with an error. Each phase carries only the data that exists in it, so `orderId` cannot be read in `idle`. The reducer lists which events each phase accepts and ignores the rest, which removes whole classes of bugs, like a late network response from a cancelled attempt moving the UI back to a previous phase.

It is the same idea as a sealed class hierarchy in a Bloc or a Swift enum with associated values. When the machine grows timers, retries and parallel regions, I move it to XState so it can be visualised and tested as a statechart.

### Q14. Can state in Context be used by an API client or a push notification handler?

Not directly. Context lives inside the React tree and is read with hooks during render. An Axios interceptor, a notification handler registered at app start, or a background task are plain functions with no render. Options: pass the value explicitly when calling them; register a callback from a component (`apiClient.setTokenProvider(() => tokenRef.current)`), which is fragile; or, better, keep that state in an external store that both React (through selectors) and plain modules (through `getState` and `subscribe`) can use. That requirement alone is often what pushes a team from Context to Zustand or Redux.

### Q15. How do you prevent the whole cart screen from re-rendering when one quantity changes?

With Context, the screen that reads the cart state will re-render on every change. The question is how much below it re-renders. I make rows memoised and pass each row only its own line object; since the reducer reuses references for unchanged lines, unchanged rows skip rendering. If even the screen-level render is too expensive, I switch to the store-in-context pattern so each row subscribes to `lines[productId]` and the list only subscribes to the list of ids.

The key enabler in both cases is the reducer: updating `lines[p1]` creates a new `lines` object and a new `p1` line but keeps the `p2` and `p3` line objects identical. Structural sharing is what makes memoisation work.

### Q16. A team uses Context and `useReducer` for all global state. When would you recommend moving to a library?

When I see the symptoms of rebuilding one: custom selector hooks with equality functions; complaints that typing in one field re-renders unrelated screens; effects in providers that react to other providers' state; state needed in non-React code; hand-written logging and persistence middleware; no way to inspect state in DevTools. Also when the team grows and needs conventions, because ten engineers writing ten slightly different context patterns is a maintenance cost.

I would not migrate everything at once. The reducers are pure functions and move almost unchanged into Redux Toolkit slices or into Zustand actions. I would start with the domain that hurts most, keep Context for DI and theme, and move server data to a query cache in the same effort since it is usually the bulk of the state.

> [!SENIOR]
> I frame the recommendation in cost terms for the team: how many hours a month go into re-render investigations and context plumbing, versus the one-off cost of adopting a library everyone can learn in a day. Reducer logic is portable, so the migration risk is low; that makes it an easy decision to defend.

### Q17. How does the React Compiler change the advice about Context and reducers?

The compiler automatically memoises components, hooks' return values and JSX based on their inputs. For context, that means `<Ctx value={{ state, dispatch }}>` no longer creates a new object when `state` is unchanged, and child components that receive unchanged props skip rendering without `React.memo`. So the accidental re-render problems go away.

What it does not change: a real context value change still re-renders every consumer, because the compiler cannot add selectors to Context. Reducers must still be pure and immutable, and the compiler actually assumes they are; code that mutates state or props can behave incorrectly once memoised. So the structural advice (split contexts, store-in-context for hot state, immutable reducers) stays, and the micro-advice (wrap everything in `useMemo` and `useCallback`) mostly disappears.

### Q18. How would you implement undo for a reducer-based editor?

Wrap the reducer in a higher-order reducer that keeps `past`, `present` and `future`. Normal actions push the old `present` onto `past`, compute the new `present` with the inner reducer, and clear `future`. `undo` pops from `past` into `present` and pushes the old present onto `future`; `redo` does the reverse. Because states are immutable and structurally shared, keeping history is cheap: each snapshot shares unchanged branches with its neighbours.

Production details: cap the history length, group rapid actions (typing) into one undo step by time or by action type, exclude non-undoable actions like "saved", and do not put server responses into the undoable state. The full code is in the React Hooks Coding Problems topic.

## Problem solving

### Problem 1: Fix the slow settings screen

A settings screen re-renders all 40 rows on every keystroke in a "display name" field at the top. The app has one context:

```tsx
const AppContext = createContext<{
  state: { user: User; theme: Theme; draftName: string; notifications: NotificationPrefs };
  dispatch: React.Dispatch<AppAction>;
} | null>(null);
```

Every row reads `useContext(AppContext)` to get `theme` and `dispatch`. Propose a fix with code for the provider and one row.

#### Solution

The draft name is form state that changes on every keystroke, and it lives in the same context as values every row reads. Every keystroke creates a new state, so every reader re-renders.

1. Move `draftName` out of global state entirely: it is form state, so it belongs in the form (local `useState` or react-hook-form). Dispatch only when the user saves.
2. Split the remaining context by update frequency and separate dispatch.

```tsx
const ThemeContext = createContext<Theme | null>(null);
const SettingsStateContext = createContext<SettingsState | null>(null);
const SettingsDispatchContext = createContext<React.Dispatch<AppAction> | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(settingsReducer, initialSettings);
  return (
    <SettingsDispatchContext value={dispatch}>
      <SettingsStateContext value={state}>{children}</SettingsStateContext>
    </SettingsDispatchContext>
  );
}

// A row reads the theme (rarely changes) and dispatch (never changes).
// It receives its own value as a prop from the list, so it is memoisable.
export const ToggleRow = memo(function ToggleRow({ id, label, value }: { id: keyof NotificationPrefs; label: string; value: boolean }) {
  const theme = use(ThemeContext)!;
  const dispatch = use(SettingsDispatchContext)!;
  return (
    <View style={{ backgroundColor: theme.surface }}>
      <Text>{label}</Text>
      <Switch value={value} onValueChange={(v) => dispatch({ type: 'notificationToggled', id, value: v })} />
    </View>
  );
});

// The name field owns its draft locally and dispatches once on save.
function DisplayNameField({ initial }: { initial: string }) {
  const [draft, setDraft] = useState(initial);
  const dispatch = use(SettingsDispatchContext)!;
  return (
    <TextInput
      value={draft}
      onChangeText={setDraft}
      onEndEditing={() => dispatch({ type: 'displayNameSaved', name: draft.trim() })}
    />
  );
}
```

Now a keystroke re-renders only `DisplayNameField`. Toggling one switch re-renders the list (which reads settings state) and the one row whose `value` prop changed. With the React Compiler, the `memo` wrapper is unnecessary.

### Problem 2: A typed context factory

Write `createSafeContext<T>(name)` that returns a provider component and a hook. The hook must throw a helpful error when the provider is missing, and the returned types must be inferred (no `!` or casts at call sites).

#### Solution

```tsx
import { createContext, use, type ReactNode } from 'react';

export function createSafeContext<T>(name: string) {
  // A unique sentinel distinguishes "no provider" from a legitimate undefined or null value.
  const Missing = Symbol(`${name}.missing`);
  const Ctx = createContext<T | typeof Missing>(Missing);
  Ctx.displayName = name;                        // shows in React DevTools

  function Provider({ value, children }: { value: T; children: ReactNode }) {
    return <Ctx value={value}>{children}</Ctx>;
  }

  function useSafeContext(): T {
    const v = use(Ctx);
    if (v === Missing) {
      throw new Error(`use${name} must be called inside <${name}Provider>. Check that this screen is not rendered in a separate navigator or modal root.`);
    }
    return v;
  }

  return [Provider, useSafeContext] as const;
}

// Usage
type Session = { userId: string; locale: string };
export const [SessionProvider, useSession] = createSafeContext<Session>('Session');
// const { userId } = useSession();   // typed as Session, no non-null assertion needed
```

The sentinel matters: using `null` as the "missing" marker would make `createSafeContext<User | null>` impossible to use correctly. `displayName` makes the provider readable in DevTools. Returning a tuple with `as const` keeps the two types separate.

### Problem 3: A reducer for a paginated, refreshable list

Write a reducer for a list screen that supports initial load, pull to refresh, load more, and errors, where a late "page loaded" response for a previous refresh must not overwrite newer data. Assume the screen generates a request id for each fetch.

#### Solution

```typescript
type Item = { id: string; title: string };

type ListState = {
  items: Item[];
  nextCursor: string | null;
  phase: 'idle' | 'loading' | 'refreshing' | 'loadingMore' | 'error';
  error: string | null;
  activeRequestId: string | null;               // only the latest request may land
};

type ListEvent =
  | { type: 'loadRequested'; requestId: string; kind: 'initial' | 'refresh' | 'more' }
  | { type: 'pageLoaded'; requestId: string; kind: 'initial' | 'refresh' | 'more'; items: Item[]; nextCursor: string | null }
  | { type: 'loadFailed'; requestId: string; message: string };

export const initialList: ListState = { items: [], nextCursor: null, phase: 'idle', error: null, activeRequestId: null };

export function listReducer(state: ListState, e: ListEvent): ListState {
  switch (e.type) {
    case 'loadRequested': {
      if (e.kind === 'more' && (state.phase !== 'idle' || state.nextCursor === null)) return state; // nothing to load or busy
      const phase = e.kind === 'initial' ? 'loading' : e.kind === 'refresh' ? 'refreshing' : 'loadingMore';
      return { ...state, phase, error: null, activeRequestId: e.requestId };
    }
    case 'pageLoaded': {
      if (e.requestId !== state.activeRequestId) return state;                     // stale response, drop it
      const items = e.kind === 'more' ? dedupe([...state.items, ...e.items]) : e.items;
      return { items, nextCursor: e.nextCursor, phase: 'idle', error: null, activeRequestId: null };
    }
    case 'loadFailed':
      if (e.requestId !== state.activeRequestId) return state;
      return { ...state, phase: state.items.length ? 'idle' : 'error', error: e.message, activeRequestId: null };
  }
}

function dedupe(items: Item[]): Item[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
}
```

The request id is the key idea: the reducer, not the component, decides whether a response is still relevant, so races between refresh and load more cannot corrupt the list. In production I would use TanStack Query's infinite queries or RTK Query's infinite query endpoints for exactly this, which handle the same race internally; writing it once by hand is a good interview exercise and explains what those libraries do.

## Recap

- A reducer is a pure `(state, action) => state` function; return new objects along changed paths and the same reference for no-ops so React can bail out.
- Type actions and states as discriminated unions and end the switch with an `assertNever` to make missing cases compile errors; in React 19 let `useReducer` infer types from the reducer.
- `dispatch` enqueues and batches; it is stable, returns nothing, and the current render's `state` is a snapshot.
- Use the third `init` argument for lazy initialisation from MMKV; never call the loader inline.
- Context re-renders every consumer on any value change, through memoised parents, with no selectors.
- Scale it by splitting state from dispatch, splitting by domain and update frequency, keeping values stable, and putting a store instance in context for hot state.
- React 19: `<Context value>` is the provider, `use(Context)` can be conditional; the React Compiler removes accidental re-renders but not structural ones.
- Keep effects out of reducers: handlers and hooks orchestrate, reducers compute.
- Move to a library when you start writing selectors, middleware, DevTools and non-React access yourself; the pure reducers port almost unchanged.
