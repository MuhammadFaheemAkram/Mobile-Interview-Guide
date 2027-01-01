---
title: Context
summary: How React context passes values down the tree without props, why every consumer re-renders when the value changes, and how seniors split contexts, stabilise values and use context for dependency injection rather than as a state library.
level: core
tags: [react, context, use, provider, performance, dependency-injection, react-native]
checked: 2026-12-23
---

## Overview

Props flow one level at a time. When a value is needed deep in the tree (the current theme, the signed-in user, a localisation function, an API client), threading it through every intermediate component is called **prop drilling**, and it couples components that do not care about the value to those that do. **Context** solves this: a component high in the tree *provides* a value, and any component below it can *read* that value directly, however deep it sits.

Three pieces make up the API:

- `createContext(defaultValue)` creates a context object.
- The context object rendered as a component, `<ThemeContext value={theme}>`, provides a value to its subtree. Since React 19 the context itself is the provider; `<ThemeContext.Provider>` still works but is the older spelling.
- `useContext(ThemeContext)`, or since React 19 `use(ThemeContext)`, reads the value of the **nearest provider above** the calling component.

React Native apps lean on context everywhere, often without the developer noticing: React Navigation passes the navigation object and route through context, `react-native-safe-area-context` passes insets, TanStack Query passes its `QueryClient`, Redux passes its store, and `react-native-gesture-handler` and Reanimated use it internally.

Interviewers ask about context because it exposes whether you understand rendering. The classic questions are "why does my whole app re-render when I type?", "is context a state management library?", "how do I avoid re-rendering consumers that only need one field?" and "when would you choose context over Zustand or Redux?". A senior answer separates the two jobs context does well (dependency injection and low-frequency global values) from the job it does badly (high-frequency shared state read by many components).

> [!NOTE]
> **Coming from Flutter or iOS:** context is the React equivalent of Flutter's `InheritedWidget` (and the `Provider` package built on it) or SwiftUI's `@Environment` and `.environment(_:)`. The difference that matters: Flutter's `InheritedWidget.updateShouldNotify` and the Provider package's `context.select` let a dependant skip rebuilds, and SwiftUI's Observation tracks individual properties. Plain React context has neither: every consumer re-renders when the provided value changes by identity, whichever field it reads.

## How it works under the hood

### The context object

`createContext` returns a small object that holds the default value and the current value for the renderer. Nothing is stored globally per component. The default value is used **only** when a component reads the context and there is **no provider above it**. It is not a fallback for `undefined` passed as a value.

```tsx
import { createContext } from 'react';

type Theme = { mode: 'light' | 'dark'; primary: string };

// The default is used only when no <ThemeContext> sits above the reader.
export const ThemeContext = createContext<Theme>({ mode: 'light', primary: '#0A84FF' });
```

### How a provider passes the value down

When React renders `<ThemeContext value={theme}>`, it **pushes** the value onto an internal stack for that context before rendering the children, and **pops** it after the subtree completes. When a component below calls `useContext(ThemeContext)`, React reads the top of that stack, which is the nearest provider's value, and records on the component's fiber that it **depends on** this context.

This stack is why nesting works naturally: an inner provider shadows an outer one for its subtree only, and siblings outside the inner provider still see the outer value.

```mermaid
flowchart TD
  A["App: ThemeContext value=dark"] --> B["Header"]
  A --> C["Settings: ThemeContext value=light"]
  B --> D["Title reads dark"]
  C --> E["Toggle reads light"]
  A --> F["memo List"]
  F --> G["Row reads dark"]
```

### What happens when the value changes

When a provider re-renders with a value that is **not `Object.is` equal** to the previous one, React must update every component that read that context. It walks the provider's subtree, finds fibers whose dependency list includes the context, and schedules each of them to re-render, along with the path to them.

Two consequences follow, and both are interview staples:

1. **Consumers re-render even if their parent did not.** A `memo` component between the provider and the consumer does not block the update. Context updates bypass `memo` bailouts because React schedules the consumer itself, not its parent.
2. **Every consumer re-renders, whichever part of the value it uses.** React compares the whole value by identity. There is no built-in selector. A component that reads only `theme.mode` re-renders when `theme.primary` changes, because the object is new.

The comparison is `Object.is`, the same as state. So a provider that builds its value inline, `value={{ user, signOut }}`, creates a **new object on every render** of the provider's owner and forces every consumer to re-render on every such render, even when `user` did not change.

### Where the value comes from matters

Context does not store state. It only **transports** a value. The state usually lives in the component that renders the provider (`useState` or `useReducer` there), and the provider re-renders when that state changes. That is the key mental model: context is a wire, not a store.

```mermaid
sequenceDiagram
  participant P as AuthProvider
  participant R as React
  participant M as memo Screen
  participant C as Consumer
  P->>P: setUser called, provider re-renders
  P->>R: new value, Object.is differs
  R->>R: find fibers that read AuthContext
  R->>C: schedule re-render
  R-->>M: no re-render, props unchanged
  C->>R: useContext returns new value
```

### `use(Context)` in React 19

React 19 added `use`, which reads either a promise (covered in the concurrent React topic) or a context. For context it behaves like `useContext` with one difference: **`use` can be called conditionally**, inside `if` blocks and loops, because it does not occupy a slot in the hook list (see the custom hooks topic for that mechanism). It still must be called during render of a component or hook, and not inside a `try`/`catch` block.

```tsx
import { use } from 'react';

function Price({ amount, showCurrency }: { amount: number; showCurrency: boolean }) {
  if (!showCurrency) {
    return <Text>{amount.toFixed(2)}</Text>;
  }
  // Legal with use, not with useContext: we are after an early return.
  const locale = use(LocaleContext);
  return <Text>{new Intl.NumberFormat(locale.tag, { style: 'currency', currency: locale.currency }).format(amount)}</Text>;
}
```

### Provider spelling: React 18 versus React 19

| Spelling | Status in React 19 |
| --- | --- |
| `<ThemeContext value={v}>` | Preferred since React 19 |
| `<ThemeContext.Provider value={v}>` | Still works; React has said it will be deprecated in a future version |
| `<ThemeContext.Consumer>{(v) => ...}</ThemeContext.Consumer>` | Legacy render-prop reader; use `useContext` or `use` |
| `static contextType` in classes | Legacy, only for class components |

### Context and the React Compiler

The React Compiler (covered in the memoisation topic) automatically memoises the object you pass as a provider value when its inputs did not change, which removes the "inline object" problem for free. It does **not** add selectors: when the value does change, every consumer still re-renders. The compiler fixes accidental churn; it does not change the propagation model.

## Code examples

### A typed provider with a safe hook

The pattern every production codebase uses: a context with `null` as default, a provider component that owns the state, and a hook that throws a clear error when the provider is missing. This avoids inventing a fake default value that silently hides a missing provider.

```tsx
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react';

type User = { id: string; name: string };

type AuthContextValue = {
  user: User | null;
  signIn: (user: User) => void;
  signOut: () => void;
};

// null default: reading it outside a provider is a bug we want to catch loudly.
const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);

  // Stable function identities, so the memoized value below changes only with user.
  const signIn = useCallback((next: User) => setUser(next), []);
  const signOut = useCallback(() => setUser(null), []);

  // Memoize the value so a re-render of AuthProvider's parent does not
  // hand every consumer a brand new object. (The React Compiler does this for you.)
  const value = useMemo(() => ({ user, signIn, signOut }), [user, signIn, signOut]);

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const value = use(AuthContext);
  if (value === null) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return value;
}
```

### Splitting state from actions

When most consumers only *trigger* changes (a "Sign out" button, a cart "Add" button) and few *display* the state, put actions and state in separate contexts. The actions context value never changes, so its consumers never re-render because of state changes.

```tsx
import { createContext, use, useMemo, useReducer, type ReactNode } from 'react';

type CartItem = { sku: string; qty: number };
type CartAction =
  | { type: 'add'; sku: string }
  | { type: 'remove'; sku: string }
  | { type: 'clear' };

function cartReducer(items: CartItem[], action: CartAction): CartItem[] {
  switch (action.type) {
    case 'add': {
      const existing = items.find((i) => i.sku === action.sku);
      return existing
        ? items.map((i) => (i.sku === action.sku ? { ...i, qty: i.qty + 1 } : i))
        : [...items, { sku: action.sku, qty: 1 }];
    }
    case 'remove':
      return items.filter((i) => i.sku !== action.sku);
    case 'clear':
      return [];
  }
}

type CartActions = {
  add: (sku: string) => void;
  remove: (sku: string) => void;
  clear: () => void;
};

const CartStateContext = createContext<CartItem[] | null>(null);
const CartActionsContext = createContext<CartActions | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, dispatch] = useReducer(cartReducer, []);

  // dispatch is stable for the lifetime of the component, so this object is created once.
  const actions = useMemo<CartActions>(
    () => ({
      add: (sku) => dispatch({ type: 'add', sku }),
      remove: (sku) => dispatch({ type: 'remove', sku }),
      clear: () => dispatch({ type: 'clear' }),
    }),
    [],
  );

  return (
    <CartActionsContext value={actions}>
      <CartStateContext value={items}>{children}</CartStateContext>
    </CartActionsContext>
  );
}

export function useCartItems(): CartItem[] {
  const items = use(CartStateContext);
  if (items === null) throw new Error('useCartItems must be used inside <CartProvider>');
  return items;
}

export function useCartActions(): CartActions {
  const actions = use(CartActionsContext);
  if (actions === null) throw new Error('useCartActions must be used inside <CartProvider>');
  return actions;
}
```

A product card that renders an "Add to cart" `Pressable` uses only `useCartActions()` and never re-renders when the cart changes. Only the cart badge and cart screen use `useCartItems()`.

### Context for dependency injection

Context is ideal for injecting services whose **identity never changes**: an API client, an analytics tracker, a feature-flag reader, a logger. Consumers read once and never re-render because of the context. Tests and Storybook swap the implementation by rendering a different provider.

```tsx
import { createContext, use, type ReactNode } from 'react';

export interface Analytics {
  track(event: string, props?: Record<string, string | number | boolean>): void;
}

const AnalyticsContext = createContext<Analytics | null>(null);

export function AnalyticsProvider({ client, children }: { client: Analytics; children: ReactNode }) {
  // The client is created once at the app root (or in a test), so the value is stable.
  return <AnalyticsContext value={client}>{children}</AnalyticsContext>;
}

export function useAnalytics(): Analytics {
  const client = use(AnalyticsContext);
  if (!client) throw new Error('useAnalytics must be used inside <AnalyticsProvider>');
  return client;
}

// In a test:
// const fake: Analytics = { track: jest.fn() };
// await render(<AnalyticsProvider client={fake}><CheckoutScreen /></AnalyticsProvider>);
```

### A store in context with selectors

This is the pattern behind React Redux and Zustand's store-in-context recipe (Jotai's `Provider` follows the same idea with atoms): put a **stable store object** in context, and let each consumer subscribe to **just the slice it selects** with `useSyncExternalStore`. Context handles scoping and injection; the store handles fine-grained updates.

```tsx
import { createContext, use, useState, useSyncExternalStore, type ReactNode } from 'react';

type Listener = () => void;

export type Store<S> = {
  getState: () => S;
  setState: (updater: (prev: S) => S) => void;
  subscribe: (listener: Listener) => () => void;
};

export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<Listener>();
  return {
    getState: () => state,
    setState: (updater) => {
      const next = updater(state);
      if (Object.is(next, state)) return;      // no change, no notifications
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

type PlayerState = { trackId: string | null; positionMs: number; isPlaying: boolean };

const PlayerStoreContext = createContext<Store<PlayerState> | null>(null);

export function PlayerProvider({ children }: { children: ReactNode }) {
  // One store per provider instance, created lazily on first render and never replaced.
  const [store] = useState(() =>
    createStore<PlayerState>({ trackId: null, positionMs: 0, isPlaying: false }),
  );
  return <PlayerStoreContext value={store}>{children}</PlayerStoreContext>;
}

export function usePlayer<T>(selector: (s: PlayerState) => T): T {
  const store = use(PlayerStoreContext);
  if (!store) throw new Error('usePlayer must be used inside <PlayerProvider>');
  // Re-renders only when the selected value changes by Object.is.
  // The selector must return a primitive or a stable reference, not a new object each call.
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

// A progress bar re-renders every tick; the play button only when isPlaying flips.
// const position = usePlayer((s) => s.positionMs);
// const isPlaying = usePlayer((s) => s.isPlaying);
```

> [!NOTE]
> Many codebases keep the store in a ref instead: `if (storeRef.current === null) storeRef.current = createStore(...)`. The React docs allow that initialise-once pattern, but passing `storeRef.current` as the provider value then reads a ref during render, which the compiler's `refs` lint rule reports, and the compiler skips the component. `useState` with an initialiser function gives the same guarantee without the violation.

### Scoped providers: one per screen or list item

Context is not only global. A provider can wrap a single screen or a single list row so that each instance has its own value. React Navigation does exactly this to give each screen its own `route`.

```tsx
import { createContext, use } from 'react';
import { FlatList, Pressable, Text } from 'react-native';

type Message = { id: string; text: string; mine: boolean };

const MessageContext = createContext<Message | null>(null);

function useMessage(): Message {
  const m = use(MessageContext);
  if (!m) throw new Error('useMessage must be used inside a message row');
  return m;
}

function MessageText() {
  const { text, mine } = useMessage();
  return <Text style={{ textAlign: mine ? 'right' : 'left' }}>{text}</Text>;
}

function MessageRow({ message }: { message: Message }) {
  // Each row provides its own message, so deep children need no props.
  return (
    <MessageContext value={message}>
      <Pressable accessibilityRole="button">
        <MessageText />
      </Pressable>
    </MessageContext>
  );
}

export function Thread({ messages }: { messages: Message[] }) {
  return (
    <FlatList
      data={messages}
      keyExtractor={(m) => m.id}
      renderItem={({ item }) => <MessageRow message={item} />}
    />
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Wrapping consumers in `memo` stops context re-renders." It does not. `memo` only skips a re-render caused by the parent when props are equal. A context change schedules the consumer directly, so a memoised consumer still re-renders. `memo` does help the **non-consuming** components in between: they skip rendering, and only the consumers update.

> [!TRAP]
> `value={{ user, signOut }}` inline in the provider. The object is new on every render of the provider's component, so every consumer re-renders whenever that component renders for any reason, even a timer or an unrelated state update. Memoise the value with `useMemo` (or let the React Compiler do it), or lift stable parts into their own context.

> [!TRAP]
> Expecting the `createContext` default to apply when the provider passes `undefined`. The default applies only when there is **no provider** above. `<ThemeContext value={undefined}>` provides `undefined`. A missing provider is usually a bug, so default to `null` and throw from a custom hook.

> [!TRAP]
> Calling `useContext` in the same component that renders the provider and expecting the new value. A component reads the provider **above** it, not the one it returns. `function App() { const t = useContext(ThemeContext); return <ThemeContext value="dark">...` reads the outer value (or the default), not `"dark"`.

> [!WARNING]
> A single giant `AppContext` holding user, theme, cart, network status and feature flags. Any change to any field re-renders every screen that reads anything from it. On a mid-range Android phone that turns a keystroke in a search field into a full-app render and visible input lag. Split by update frequency and by audience.

> [!TRAP]
> Putting high-frequency values in context: scroll offsets, animation progress, a playback position that ticks every 250 ms, text input as you type. Context forces React renders on the JS thread for every consumer. Animation values belong in Reanimated shared values on the UI thread; high-frequency shared state belongs in a store with selectors.

> [!WARNING]
> Provider order bugs. If `AuthProvider` calls `useAnalytics()` but `AnalyticsProvider` is rendered inside `AuthProvider`, the hook throws (or silently reads the default). Order providers by dependency, and keep a single `AppProviders` component so the order is visible in one place.

> [!TRAP]
> Thinking `use(Context)` is "the new useContext" with no differences. It can be called conditionally and after early returns, which `useContext` cannot. It still cannot be called in a `try`/`catch` block, in an event handler, or outside a component or hook.

> [!WARNING]
> Modules that render in a different React root lose context. A React Native `Modal` keeps context because it is rendered by the same React tree. But a second `AppRegistry` surface in a brownfield app, or a component rendered through a native callback into a separate root, starts with no providers. Re-provide what those roots need.

## Interview questions

### Q1. What problem does context solve, and what is it not?

Context solves prop drilling: passing a value through many components that do not use it just so a deep component can read it. A provider high in the tree makes a value available to every component below it, and any of them can read it directly with `useContext` or `use`.

What it is not: a state container. Context does not store or manage state, it transports a value. The state lives in whichever component renders the provider, usually in `useState` or `useReducer`. Context also has no selectors and no fine-grained subscriptions: when the provided value changes, every consumer re-renders. So I describe it as a dependency injection and scoping mechanism, very good for values that change rarely (theme, locale, the signed-in user, service clients), and a poor fit for state that changes often and is read by many components.

### Q2. How does React find the value for a `useContext` call?

During rendering, when React enters a provider it pushes the provider's value onto an internal stack for that context, and when it finishes that subtree it pops it. A `useContext` or `use` call reads the top of the stack, which is the nearest provider above the calling component. If there is no provider, it returns the default value passed to `createContext`.

React also records on the consumer's fiber that it depends on this context. That dependency list is how React later knows which components to update when the provider's value changes. Because it is a stack, nested providers shadow outer ones only for their own subtree.

### Q3. When a provider's value changes, which components re-render?

Every component that reads that context anywhere below the provider re-renders, plus whatever those components render that is not memoised. React compares old and new values with `Object.is`. If they differ, React walks the subtree, finds every fiber with that context in its dependency list, and schedules it.

Components between the provider and the consumers that do not read the context re-render only if they would anyway, for example because their parent re-rendered and they are not memoised. If they are wrapped in `memo` and their props did not change, they skip, and React still reaches the consumers below them. That is why context updates "jump over" `memo`.

### Q4. What does this render, and how many times does `Badge` render when the button is pressed?

```tsx
const CountContext = createContext(0);

const Badge = memo(function Badge() {
  const count = useContext(CountContext);
  console.log('Badge render');
  return <Text>{count}</Text>;
});

const Toolbar = memo(function Toolbar() {
  console.log('Toolbar render');
  return <Badge />;
});

export function Screen() {
  const [count, setCount] = useState(0);
  return (
    <CountContext value={count}>
      <Toolbar />
      <Button title="Add" onPress={() => setCount((c) => c + 1)} />
    </CountContext>
  );
}
```

On mount it logs `Toolbar render` then `Badge render`, and shows `0`. On each press, `Screen` re-renders and provides a new number. `Toolbar` is memoised with no props, so it skips: no `Toolbar render` log. `Badge` is memoised too, but it reads `CountContext`, whose value changed, so React schedules it directly: one `Badge render` per press, showing the new count. In development with Strict Mode each render function may run twice, so you could see doubled logs, but the commit happens once.

### Q5. Why does an inline object as a provider value hurt performance, and how do you fix it?

`<AuthContext value={{ user, signOut }}>` builds a new object every time the component that renders the provider renders. `Object.is` sees a different reference, so every consumer re-renders, even if `user` and `signOut` are the same. If that component re-renders often (it holds a timer, a network status listener, or it is the root and re-renders on navigation state), the whole app re-renders with it.

The fixes, in order of preference: let the React Compiler memoise it if the project uses the compiler; otherwise wrap the value in `useMemo` with the real dependencies, and wrap functions in `useCallback` so they are stable; or restructure so the provider component holds only the state it provides, which keeps its renders rare. The deeper fix, when many consumers need only parts of the value, is splitting the context.

### Q6. How do you avoid re-rendering consumers that only use part of the value?

React context has no built-in selector, so there are three options.

First, split the context: by update frequency (a rarely changing `UserContext` versus a frequently changing `PresenceContext`) and by role (state versus actions). Consumers that only call actions read an actions context whose value never changes.

Second, read the context in a small parent and pass only the needed field to a memoised child. The parent re-renders, but the expensive child skips when its prop is equal.

Third, put a stable store in context and subscribe with a selector through `useSyncExternalStore`. The context value never changes, so context itself causes no re-renders; the store notifies subscribers, and each subscriber re-renders only when its selected slice changes. That is how React Redux and a Zustand store in context work. At that point I would usually just use one of those libraries rather than maintain a hand-written store.

### Q7. What is the difference between `useContext` and `use(Context)`?

Both return the nearest provider's value and subscribe the component to changes. `use`, added in React 19, can be called conditionally: inside `if` blocks, loops and after an early return. That works because `use` does not occupy a slot in the component's ordered hook list, unlike `useContext`.

`use` has its own rules: it must be called during render of a component or a custom hook, never in an event handler or effect, and never inside a `try`/`catch` block. `use` also reads promises, integrating with Suspense, which `useContext` cannot. In new React 19 code I use `use` by default, mostly for the conditional reading, but `useContext` is not deprecated and is fine.

### Q8. What is the default value of a context for, and why do many teams set it to `null`?

The default value is returned only when a component reads the context and no provider exists anywhere above it. It is useful for genuinely optional contexts with a sensible fallback, such as a default theme for components rendered in isolation, and for tests of leaf components.

For contexts that must have a provider (auth, a store, a navigation container), a realistic-looking default is dangerous: if someone forgets the provider, the app quietly reads stale fake data. So the common pattern is `createContext<T | null>(null)` plus a custom hook that throws a descriptive error when the value is `null`. That turns a silent logic bug into an immediate, obvious failure in development, and it gives callers a non-null type.

### Q9. Is context a replacement for Redux or Zustand?

For some apps, yes; for most production apps, not entirely. Context plus `useReducer` gives you a single source of truth and actions, which covers small apps and scoped features well. What it lacks is selective subscription: every consumer re-renders on every state change. It also lacks middleware, devtools time travel, persistence helpers and a way to read state outside React (in a push notification handler, a navigation listener or a native module callback).

Libraries like Zustand and Redux keep state in an external store and let each component subscribe to a slice, so a cart badge updates without re-rendering the product list. My decision rule: context for dependency injection and low-frequency values; a store library for shared client state that many components read and that changes often; TanStack Query or a similar cache for server state, which is most of what people historically put in Redux. The state management section compares the libraries in detail.

### Q10. What is wrong with this code?

```tsx
function ThemeRoot({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  const theme = useContext(ThemeContext);
  return (
    <ThemeContext value={scheme === 'dark' ? darkTheme : lightTheme}>
      <View style={{ flex: 1, backgroundColor: theme.background }}>{children}</View>
    </ThemeContext>
  );
}
```

`ThemeRoot` reads `ThemeContext` itself, but a component reads the provider **above** it, not the one it renders. So `theme` here is the outer provider's value or, at the root, the `createContext` default, which is probably the light theme. The background never turns dark even though the children see the dark theme.

The fix is to use the computed value directly in this component: `const theme = scheme === 'dark' ? darkTheme : lightTheme;` and both provide it and use it for the root `View`. If a child component needs the provided theme, it reads the context itself. This is one of the most common context bugs in code review because it looks right at a glance.

### Q11. How do you use context for dependency injection, and why is it good for testing?

I put service objects in context: the API client, the analytics tracker, a clock, a feature flag reader, a storage adapter. The app root creates the real implementations once and provides them; components and hooks call `useApi()` or `useAnalytics()`. Because the value's identity never changes, the context causes no re-renders.

For tests and Storybook, I render the component inside a provider with a fake implementation: a mock API that returns fixtures, an analytics spy, a fixed clock. No module mocking with `jest.mock` is needed, the dependency is explicit in the tree, and two tests can run with different fakes without global state. It is the same idea as constructor injection in a view model, expressed in the component tree. The dependency injection topic covers how this scales to feature modules.

### Q12. Why is putting a scroll offset or animation progress in context a bad idea in React Native?

Every context change triggers React renders of all consumers on the JS thread. A scroll offset changes on every frame, up to 120 times a second on a ProMotion iPhone. Pushing that through context means reconciling every consumer on every frame on the JS thread, competing with the rest of the app's JavaScript, and then committing the result through Fabric. You drop frames and the gesture feels laggy.

The right tools: Reanimated shared values with `useAnimatedScrollHandler` and `useAnimatedStyle`, which run on the UI thread and never re-render React; or the `Animated` API with the native driver. If several components need the value, pass the shared value itself through context: its identity is stable, so the context never changes, and each component reads the shared value on the UI thread. That combination, a stable reference in context and fast changes elsewhere, is a pattern worth naming in an interview.

### Q13. How does the React Compiler change how you write providers?

It automatically memoises values computed during render when their inputs have not changed, including the object you build for the provider value and the callbacks inside it. So `<AuthContext value={{ user, signOut }}>` no longer creates a new object on unrelated re-renders, and the manual `useMemo` and `useCallback` around provider values become unnecessary in compiled code.

What it does not change: when `user` really changes, the value really changes and every consumer re-renders. The compiler removes accidental churn but adds no selectors. Splitting contexts and using stores for high-frequency state are still design decisions. I also keep manual memoisation in shared libraries that may be consumed by apps that do not use the compiler.

### Q14. How do you structure many providers at the app root?

I keep one `AppProviders` component that composes them in dependency order: error boundary outermost, then gesture handler root view, safe area provider, then service providers that others depend on (configuration, API client, analytics), then the query client, auth, theme and localisation, then the navigation container. Having one place makes the order reviewable and gives tests a single helper to render screens with real or fake providers.

I avoid a generic `composeProviders([...])` helper that hides the order and the props. Deep JSX nesting at the root is ugly but explicit, and it is rendered once. I also make sure providers whose values change often (theme on system dark mode change, auth state) sit as deep as possible, so their updates re-render less.

### Q15. Can a context provider be used per list item or per screen? Why would you?

Yes. A provider is an ordinary component, so you can render one per row, per screen or per feature. Each instance has its own value, and the components below read the nearest one. React Navigation uses this to give each screen its own `route` and `navigation`, and design systems use it for compound components (a `Card` provides its variant to `Card.Title` and `Card.Actions`).

The benefit is that deep children of a row, such as a reaction picker inside a message bubble, read the row's data without props, and the row's subtree is the only thing that re-renders when the row's value changes. The cost is a tiny bit of memory per instance; in a virtualised list it is negligible because only visible rows exist.

### Q16. How does context interact with React Native's `Modal`, portals and multiple roots?

Context follows the **React** tree, not the native view hierarchy. A `Modal` is rendered as a child in the React tree, so its contents read the same providers even though natively they are presented separately (a presented view controller on iOS, a dialog with its own window on Android). JS portal libraries that move elements to a host elsewhere in the React tree can lose the context of the original location, because the element is now rendered under the host; native-reparenting libraries keep the element in its original React position and keep its context. The component patterns topic covers portals.

A separate root is different: in a brownfield app, each React Native surface registered with `AppRegistry` is its own root with no shared providers. If two surfaces need the same auth state or query cache, the providers must be rendered in each root and backed by a shared module-level store, not by context alone.

### Q17. A screen with a search field re-renders the entire app on each keystroke. How do you investigate and fix it?

I would start with the React DevTools Profiler in React Native DevTools, enable "Highlight updates" and record a few keystrokes. If every screen lights up, the usual culprit is the search text living in a top-level context or in a store that everyone subscribes to without a selector.

Fixes, in order: keep the text in local state in the search screen, since nothing else needs it on each keystroke; if another component needs the debounced query, publish only the debounced value; if it is in context, move it to a dedicated context consumed only by the components that need it; if it is in a store, add selectors. Finally I check the provider values for inline objects that change on every render. I then measure again on a low-end Android device in a release build, because the development build exaggerates render costs.

### Q18. Your team uses one large `AppContext` for user, theme, cart, flags and connectivity. How would you migrate it without a big-bang rewrite?

First I would measure: profile a few key interactions and count consumers, so the migration is justified with numbers rather than taste. Then I would migrate incrementally behind the existing hook API.

Step one, keep `useAppContext()` but reimplement it on top of several smaller contexts, one per concern, so nothing breaks. Step two, add focused hooks (`useUser`, `useTheme`, `useCartActions`, `useIsOnline`) and a lint rule or codemod that flags new uses of the big hook. Step three, move frequently changing concerns (cart contents, connectivity) to a store with selectors, or to TanStack Query if it is server data. Step four, delete the compatibility hook when usage reaches zero.

The team-level points: each step ships independently, nothing requires a freeze, and the profiler numbers before and after justify the work. I would also document the rule "context for injection and rare changes, store for frequent shared state" in the architecture decision records so the problem does not return.

## Problem solving

### Problem 1: Fix the theme provider

This provider makes every themed component re-render whenever `ThemeProvider`'s parent re-renders, and toggling the theme also re-renders components that only call `toggle`. Fix both problems without a state library.

```tsx
const ThemeContext = createContext<any>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [override, setOverride] = useState<'light' | 'dark' | null>(null);
  const mode = override ?? system ?? 'light';
  return (
    <ThemeContext.Provider
      value={{ theme: mode === 'dark' ? dark : light, toggle: () => setOverride(mode === 'dark' ? 'light' : 'dark') }}
    >
      {children}
    </ThemeContext.Provider>
  );
}
```

#### Solution

```tsx
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

type Theme = { background: string; text: string; primary: string };
const light: Theme = { background: '#FFFFFF', text: '#111111', primary: '#0A84FF' };
const dark: Theme = { background: '#000000', text: '#F2F2F2', primary: '#0A84FF' };

type ThemeActions = { toggle: () => void; resetToSystem: () => void };

const ThemeValueContext = createContext<Theme | null>(null);
const ThemeActionsContext = createContext<ThemeActions | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [override, setOverride] = useState<'light' | 'dark' | null>(null);
  const mode = override ?? system ?? 'light';

  // The theme objects are module constants, so the value only changes when mode changes.
  const theme = mode === 'dark' ? dark : light;

  // toggle needs the current mode; the updater form avoids depending on override,
  // so the actions object is re-created only when the system scheme changes.
  const toggle = useCallback(() => {
    setOverride((prev) => {
      const current = prev ?? system ?? 'light';
      return current === 'dark' ? 'light' : 'dark';
    });
  }, [system]);
  const resetToSystem = useCallback(() => setOverride(null), []);
  const actions = useMemo(() => ({ toggle, resetToSystem }), [toggle, resetToSystem]);

  return (
    <ThemeActionsContext value={actions}>
      <ThemeValueContext value={theme}>{children}</ThemeValueContext>
    </ThemeActionsContext>
  );
}

export function useTheme(): Theme {
  const t = use(ThemeValueContext);
  if (!t) throw new Error('useTheme must be used inside <ThemeProvider>');
  return t;
}

export function useThemeActions(): ThemeActions {
  const a = use(ThemeActionsContext);
  if (!a) throw new Error('useThemeActions must be used inside <ThemeProvider>');
  return a;
}
```

What changed and why:

- The value no longer is an inline object. The theme is a module constant selected by `mode`, so its identity changes only when the mode changes.
- Actions live in their own context. `toggle` uses the updater form so it does not capture `mode`; it depends only on `system`, which changes rarely. A settings switch that only calls `toggle` re-renders only on system appearance changes, not on every toggle.
- `any` is gone: typed contexts with `null` defaults and throwing hooks.
- The new action is called `resetToSystem`, not `useSystem`: anything named `use...` is treated as a hook by the lint rules and the React Compiler, so plain functions must never carry the prefix.

### Problem 2: A selectable store in context

Write a `createContextStore<S>()` helper that returns a `Provider` taking `initialState`, a `useStore(selector)` hook that re-renders only when the selected value changes, and a `useSetState()` hook that never causes re-renders. Use it for a "currently playing track" feature.

#### Solution

```tsx
import { createContext, use, useState, useSyncExternalStore, type ReactNode } from 'react';

export function createContextStore<S>(displayName: string) {
  type Listener = () => void;
  type Store = {
    get: () => S;
    set: (updater: (prev: S) => S) => void;
    subscribe: (l: Listener) => () => void;
  };

  const Ctx = createContext<Store | null>(null);
  Ctx.displayName = displayName;       // shows in React DevTools

  function makeStore(initial: S): Store {
    let state = initial;
    const listeners = new Set<Listener>();
    return {
      get: () => state,
      set: (updater) => {
        const next = updater(state);
        if (Object.is(next, state)) return;
        state = next;
        listeners.forEach((l) => l());
      },
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
  }

  function Provider({ initialState, children }: { initialState: S; children: ReactNode }) {
    const [store] = useState(() => makeStore(initialState));   // created once
    return <Ctx value={store}>{children}</Ctx>;
  }

  function useStoreInstance(): Store {
    const store = use(Ctx);
    if (!store) throw new Error(`${displayName}: hook used outside its Provider`);
    return store;
  }

  function useStore<T>(selector: (s: S) => T): T {
    const store = useStoreInstance();
    return useSyncExternalStore(store.subscribe, () => selector(store.get()));
  }

  function useSetState(): Store['set'] {
    // The store identity never changes, so this hook never triggers a re-render.
    return useStoreInstance().set;
  }

  return { Provider, useStore, useSetState };
}

// Usage
type Playback = { trackId: string | null; positionMs: number };
export const PlaybackStore = createContextStore<Playback>('PlaybackStore');

function NowPlayingTitle() {
  const trackId = PlaybackStore.useStore((s) => s.trackId);   // ignores position ticks
  return <Text numberOfLines={1}>{trackId ?? 'Nothing playing'}</Text>;
}
```

Key points to say out loud: the context value is the store, which never changes, so context itself never triggers renders; `useSyncExternalStore` compares the selector's result with `Object.is`, so selectors must return primitives or existing references (returning `{ a, b }` makes React render again and again until it throws "Maximum update depth exceeded"; in development it first warns that `getSnapshot` should be cached); and `initialState` is read only on the first render, the same contract as `useState`.

### Problem 3: Diagnose the stale value

A teammate reports that `useLocale()` returns English inside a bottom sheet even though the app is set to Arabic. The sheet is rendered via a portal library into a host at the app root, outside `LocaleProvider`. Explain the cause and two fixes.

#### Solution

Context resolves along the **React** tree. A JS portal library renders the sheet's children under the host component, and the host sits above `LocaleProvider` (or in a branch without it), so `useLocale()` finds no provider and returns the default, English.

Fixes:

1. Move the portal host **inside** all providers the portalled content needs, usually right inside the innermost app-level provider and above the navigation container. This is the simplest and most common fix.
2. Use a portal solution that keeps the element in its original React position, such as a native-reparenting library or React Native's own `Modal`, so the content keeps the context of where it was declared.

A defensive third step: the custom hook should throw when no provider exists instead of returning a default, which would have surfaced the bug on the first render rather than as a wrong language in production.

## Recap

- Context passes a value from a provider to any descendant without props. In React 19 the context is its own provider: `<Ctx value={v}>`.
- It is a wire, not a store: state lives in the component that renders the provider.
- Consumers read the nearest provider above them. The `createContext` default applies only when there is no provider at all.
- On a value change (`Object.is`), every consumer re-renders, even through `memo` parents, whichever field it reads. There are no built-in selectors.
- Avoid inline provider values; memoise them or let the React Compiler do it. Split contexts by update frequency and into state versus actions.
- For frequent shared state, put a stable store in context and subscribe with selectors via `useSyncExternalStore`, or use a state library.
- `use(Context)` can be called conditionally; `useContext` cannot. Neither works in event handlers.
- Context is excellent for dependency injection and tests: provide fakes, no module mocking.
- Never put per-frame values (scroll, animation) through context in React Native; use shared values on the UI thread.
