---
title: Design Patterns in TypeScript & React
summary: Creational, structural and behavioural patterns as they really appear in a React Native app (factories, module singletons, adapters, facades, decorators and HOCs, observers with useSyncExternalStore, strategies, commands, middleware chains and XState machines), each with a realistic example and when not to use it.
level: senior
tags: [architecture, design-patterns, typescript, react, factory, singleton, adapter, facade, decorator, observer, strategy, command, state-machine, xstate]
checked: 2026-12-23
---

## Overview

The Gang of Four catalogue was written for C++ and Smalltalk in 1994. Most of its patterns exist in a React Native codebase, but they look different because TypeScript has **first-class functions, closures, structural types and ES modules**, and React has **components, hooks and context**. A pattern that needs three classes in Java is often one function in TypeScript. Some patterns disappear into the language (Iterator is `for...of` and generators; Strategy is passing a function), some disappear into React (Composite is the component tree; Observer is built into state and `useSyncExternalStore`), and a few become more important (Adapter and Facade around native SDKs, Command for offline queues, State machines for complex flows).

Interviewers at senior level do not want the catalogue recited. They want to hear:

- **the problem** the pattern solves in a mobile app;
- **the idiomatic TypeScript and React shape** of it, not a Java transliteration;
- **when not to use it**, and what it costs (indirection, testability, bundle size, re-renders).

| Family | Pattern | Typical React Native use |
| --- | --- | --- |
| Creational | Factory function | Build an API client per environment; build a service from its dependencies |
| Creational | Abstract factory | A family of platform or vendor implementations (maps, payments, analytics) |
| Creational | Builder | Test data builders; complex request or notification payloads |
| Creational | Singleton (module) | One HTTP client, one WebSocket connection, one analytics queue |
| Structural | Adapter | Wrap a native module or SDK behind an app-owned interface |
| Structural | Facade | One simple API over a multi-step SDK flow (payments, auth) |
| Structural | Decorator | `withRetry(fn)`, `withTiming(fn)`; HOCs that add behaviour to components |
| Structural | Proxy | Caching, lazy loading or access control in front of a service |
| Structural | Composite | The component tree; server-driven UI rendered recursively |
| Behavioural | Observer | Event emitters, external stores read with `useSyncExternalStore` |
| Behavioural | Strategy | Pricing, validation, retry backoff, sorting chosen at runtime |
| Behavioural | Command | Undo and redo; offline outbox of serialisable actions |
| Behavioural | State | Discriminated union reducers; XState machines for ride or checkout lifecycles |
| Behavioural | Chain of responsibility | HTTP middleware: auth, refresh, retry, logging |
| Behavioural | Iterator | Async generators for paginated APIs |

> [!NOTE]
> **Coming from Flutter or iOS:** most of these map one to one. A Swift protocol plus a struct becomes a TypeScript interface plus a factory function returning an object literal. `NotificationCenter` and Combine publishers become event emitters and external stores. A Flutter `Bloc` is a reducer plus effects, which is the State and Command patterns together. Riverpod providers and Swift's `@Environment` are the nearest relatives of React context used as a dependency container.

## How it works under the hood

### Why many patterns shrink in TypeScript

Three language features do most of the work:

1. **Functions are values.** Strategy, Command (in its simplest form), Template Method and Factory often reduce to "pass a function" or "return a function". No interface with one method is needed.
2. **Closures hold private state.** A factory function that returns an object literal with methods that close over local variables gives you encapsulation without classes or `this`. That avoids the detached-method bug where `const { log } = logger` loses `this`.
3. **Modules are evaluated once.** Metro wraps each module in a function and caches its exports after the first `require`. Module-level state is therefore shared by every importer for the life of the JavaScript runtime, which is a free singleton.

```typescript
// A complete "class" with private state, using only a closure.
export function createCounter(start = 0) {
  let value = start; // private: nothing outside can touch it
  return {
    increment: () => ++value,
    get current() {
      return value;
    },
  };
}
```

### Why some patterns move into React itself

React's model already implements several patterns:

```mermaid
flowchart LR
  Composite["Composite"] --> Tree["Component tree and children"]
  Observer["Observer"] --> State["setState and useSyncExternalStore"]
  Strategy["Strategy"] --> Props["Function props such as renderItem"]
  Decorator["Decorator"] --> HOC["Higher-order components and wrappers"]
  Template["Template method"] --> Hooks["Custom hooks composed together"]
  Provider["Service locator or DI"] --> Context["Context providers"]
```

So when an interviewer asks "where do you use the Observer pattern in React Native?", a strong answer starts with "React itself is an observer system: components subscribe to state and re-render; for state outside React I use `useSyncExternalStore`", and then gives an example of a custom store.

### Where patterns matter most in React Native

The JavaScript layer talks to native code and third-party SDKs constantly: location, push notifications, payments, analytics, maps, biometrics. Each comes with its own API style, threading model and failure modes, and each changes on its own schedule (an SDK major release, a library abandoned, a move from one vendor to another). The **boundary** patterns, Adapter and Facade, are therefore the highest-value patterns in a React Native app. They let the app talk to `LocationSource` and `Payments` rather than to `expo-location` or a vendor SDK directly, so swapping vendors or mocking in tests touches one file.

The second high-value area is **flow control**: ride lifecycles, checkout with 3-D Secure, onboarding with permissions, offline sync. These are where boolean flags multiply into impossible states, and where the State pattern (unions and state machines) and Command pattern (queues of serialisable actions) pay for themselves.

## Code examples

### Creational patterns

#### Factory function

A factory is a function that builds an object from its dependencies and configuration. In TypeScript it is the default way to build services, because it gives you injection, encapsulation and easy fakes.

```typescript
// data/http.ts
export interface Http {
  get<T>(path: string, init?: { signal?: AbortSignal }): Promise<T>;
  post<T>(path: string, body: unknown, init?: { signal?: AbortSignal }): Promise<T>;
}

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
  }
}

export function createHttp(config: {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch; // injectable for tests
}): Http {
  const { baseUrl, getToken, timeoutMs = 15_000, fetchImpl = fetch } = config;

  async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    // One controller per attempt: aborted by our timeout or by the caller's signal.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onCallerAbort = () => controller.abort();
    if (signal?.aborted) controller.abort(); // an aborted signal never fires the event again
    signal?.addEventListener('abort', onCallerAbort);

    try {
      const token = await getToken();
      const res = await fetchImpl(`${baseUrl}${path}`, {
        method,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        // An error body may be empty or HTML from a proxy: the status still has to reach the caller.
        throw new HttpError(res.status, await res.json().catch(() => undefined));
      }
      const json = res.status === 204 ? undefined : await res.json();
      return json as T;
    } finally {
      clearTimeout(timer); // never leave a timer running after the request settles
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  return {
    get: (path, init) => request('GET', path, undefined, init?.signal),
    post: (path, body, init) => request('POST', path, body, init?.signal),
  };
}
```

> [!TIP]
> Since React Native 0.87, core includes `AbortSignal.timeout()` and `AbortSignal.any()`, so `AbortSignal.any([signal, AbortSignal.timeout(15_000)])` replaces the controller, timer and listener, and `signal.reason` tells a timeout from a cancellation. On older versions use the hand-written controller above. The Networking & API Layer topic covers timeouts and cancellation in depth.

When not to use a factory: for plain data. A `Quote` is an object literal typed by an interface; wrapping it in `createQuote()` adds nothing unless there is validation or derived data to compute.

#### Abstract factory: a family of related implementations

An abstract factory produces a **family** of objects that must match. A typical React Native case is a mapping vendor: the map view component, the geocoder and the route renderer all have to come from the same vendor, because a Google route polyline format does not fit an Apple Maps overlay.

```tsx
// maps/MapKit.ts: the family the app depends on.
import type { ComponentType } from 'react';

export interface MapViewProps {
  center: LatLng;
  markers: Array<{ id: string; position: LatLng; kind: 'pickup' | 'dropoff' | 'driver' }>;
  route?: LatLng[];
  onRegionChange?: (center: LatLng) => void;
}

export interface Geocoder {
  reverse(position: LatLng, signal?: AbortSignal): Promise<{ label: string } | null>;
}

export interface MapKit {
  MapView: ComponentType<MapViewProps>;
  geocoder: Geocoder;
  attribution: string;
}
```

```tsx
// maps/createMapKit.ts: chooses the whole family once, in one place.
import { Platform } from 'react-native';
import type { MapKit } from './MapKit';

export function createMapKit(config: { vendor: 'google' | 'apple' | 'osm'; apiKey?: string }): MapKit {
  // require() inside the branch keeps the unused vendor's module from being evaluated at startup.
  if (config.vendor === 'apple' && Platform.OS === 'ios') {
    return require('./apple').createAppleMapKit();
  }
  if (config.vendor === 'osm') {
    return require('./osm').createOsmMapKit();
  }
  return require('./google').createGoogleMapKit(config.apiKey!);
}
```

Metro's own platform resolution is a built-in abstract factory: `Storage.ios.ts` and `Storage.android.ts` are two members of a family chosen at bundle time. Prefer it for platform differences, and use a runtime factory only when the choice depends on configuration, market or a remote flag.

> [!TIP]
> Inline `require` defers evaluation but does not remove the module from the bundle; Metro still includes every branch. If bundle size matters (for example an SDK used in one market only), the real fix is build-time configuration such as an environment-specific entry file or excluding the package with a config plugin.

#### Builder: mostly a testing pattern

TypeScript's object literals, optional properties and spread make the classic Builder unnecessary for most production objects. Where Builder earns its place is **test data**: a builder with sensible defaults lets each test state only what matters to it.

```typescript
// test/builders/quoteBuilder.ts
import type { RideQuote } from '../../features/booking/types';

const defaults: RideQuote = {
  id: 'q_1',
  vehicle: 'economy',
  fareMinor: 45_000,
  currency: 'PKR',
  etaMinutes: 4,
  surge: 1,
  expiresAt: '2026-12-19T10:00:00Z',
};

export function aQuote(overrides: Partial<RideQuote> = {}): RideQuote {
  return { ...defaults, ...overrides };
}

// Fluent variant when tests read better as a sentence.
export class QuoteBuilder {
  #quote: RideQuote = { ...defaults };
  surged(multiplier: number) {
    this.#quote.surge = multiplier;
    return this;
  }
  premium() {
    this.#quote.vehicle = 'premium';
    return this;
  }
  expired() {
    this.#quote.expiresAt = '2000-01-01T00:00:00Z';
    return this;
  }
  build(): RideQuote {
    return { ...this.#quote };
  }
}

// In a test: new QuoteBuilder().premium().surged(1.5).build()
```

#### Singleton: module singletons, and why they hurt

Because modules are evaluated once, this is a singleton:

```typescript
// analytics/queue.ts
const pending: Array<{ name: string; props: object }> = [];
export function enqueue(name: string, props: object = {}) {
  pending.push({ name, props });
}
export function drain() {
  return pending.splice(0, pending.length);
}
```

Singletons are reasonable for **process-wide resources that really are unique**: one HTTP connection pool, one WebSocket to the dispatch server, one analytics queue, one MMKV instance per file. The problems show up elsewhere:

| Problem | Why it happens in React Native | Mitigation |
| --- | --- | --- |
| State leaks across users | Module state survives logout; the next user sees the previous user's cache | Scope per session: create services in a session provider and drop them on logout |
| Tests interfere | Jest caches modules per test file; state leaks between tests in the same file | Export a `reset` for tests, use `jest.isolateModules`, or inject instances instead |
| Fast Refresh surprises | Editing a module re-evaluates it and creates a new instance while old references stay alive | Keep singletons in files that rarely change, or store them on a stable registry |
| Duplicate instances | Two copies of a package in `node_modules` (version mismatch in a monorepo) mean two "singletons" | Deduplicate with workspace resolutions; check with `npm ls` or `yarn why` |
| Hidden dependencies | Code calls `analytics.track` without declaring it, so it cannot be substituted | Inject the instance through context or parameters; keep the module singleton only as the default |

A good compromise is a **singleton by composition**: create the instance once in the composition root and pass it down. It is still one instance at runtime, but nothing imports it directly.

### Structural patterns

#### Adapter: wrap native modules and SDKs behind app-owned interfaces

An adapter converts one interface into another that the client expects. In React Native it is the most important pattern, because every native capability arrives with a vendor-specific API.

```typescript
// features/booking/ports.ts: what the feature wants, in its own words.
export interface LocationSource {
  current(): Promise<LatLng>;
  watch(onChange: (position: LatLng) => void, onError?: (error: unknown) => void): () => void; // returns unsubscribe
  permission(): Promise<'granted' | 'denied' | 'blocked'>;
}
```

```typescript
// platform/expoLocationAdapter.ts: adapts expo-location to the port.
import * as Location from 'expo-location';
import type { LocationSource } from '../features/booking/ports';

export function createExpoLocationSource(): LocationSource {
  return {
    async current() {
      const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      return { lat: coords.latitude, lng: coords.longitude };
    },

    watch(onChange, onError) {
      let subscription: Location.LocationSubscription | null = null;
      let cancelled = false;
      Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 10 },
        ({ coords }) => onChange({ lat: coords.latitude, lng: coords.longitude }),
      ).then((sub) => {
        // The subscription arrives asynchronously; if the caller already unsubscribed, remove it now.
        if (cancelled) sub.remove();
        else subscription = sub;
      }).catch((error) => {
        if (!cancelled) onError?.(error); // rejects without permission or with location off
      });
      return () => {
        cancelled = true;
        subscription?.remove();
      };
    },

    async permission() {
      const { status, canAskAgain } = await Location.getForegroundPermissionsAsync();
      if (status === 'granted') return 'granted';
      return canAskAgain ? 'denied' : 'blocked';
    },
  };
}
```

The adapter hides three vendor details: the coordinate field names, the asynchronous subscription object, and the two-field permission model. A fake for tests or Storybook is ten lines:

```typescript
export function createFakeLocationSource(start: LatLng): LocationSource & { move(to: LatLng): void } {
  const listeners = new Set<(p: LatLng) => void>();
  let position = start;
  return {
    current: async () => position,
    watch(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    permission: async () => 'granted',
    move(to) {
      position = to;
      listeners.forEach((fn) => fn(to));
    },
  };
}
```

When not to use it: for a library that is already the app's vocabulary and is stable, such as React Navigation or TanStack Query. Wrapping them adds a layer that every engineer must learn and that lags behind the library's features. Adapt **volatile** and **vendor-specific** things; use stable frameworks directly.

#### Facade: one simple API over a multi-step flow

A facade gives a simple interface to a complex subsystem. Card payments are the textbook case: create an intent on your backend, present the vendor's payment sheet, handle 3-D Secure, confirm, then reconcile with your backend, with cancellation and errors at each step.

```typescript
// payments/Payments.ts: what screens see.
export type PayResult =
  | { status: 'paid'; receiptId: string }
  | { status: 'cancelled' }
  | { status: 'pending'; paymentId: string } // outcome unknown: check the status, never charge again
  | { status: 'failed'; reason: 'declined' | 'network'; retryable: boolean };

export interface Payments {
  payForRide(rideId: string, amountMinor: number, currency: string): Promise<PayResult>;
}
```

```typescript
// payments/createPayments.ts: the facade orchestrates backend and SDK.
import type { Http } from '../data/http';
import type { Payments, PayResult } from './Payments';

// The SDK is itself behind an adapter so the facade can be tested.
export interface PaymentSheet {
  init(clientSecret: string): Promise<void>;
  present(): Promise<'completed' | 'cancelled' | { error: 'declined' | 'unknown' }>;
}

export function createPayments(deps: { http: Http; sheet: PaymentSheet; track: (e: string, p?: object) => void }): Payments {
  const { http, sheet, track } = deps;

  return {
    async payForRide(rideId, amountMinor, currency): Promise<PayResult> {
      let intent: { clientSecret: string; paymentId: string };
      try {
        // One intent per ride: a retry gets the same intent back, never a second charge.
        intent = await http.post('/payments/intents', { rideId, amountMinor, currency, idempotencyKey: `ride:${rideId}` });
        await sheet.init(intent.clientSecret);
      } catch {
        return { status: 'failed', reason: 'network', retryable: true }; // nothing was charged yet
      }

      const outcome = await sheet.present();

      if (outcome === 'cancelled') {
        track('payment_cancelled', { rideId });
        return { status: 'cancelled' };
      }
      if (typeof outcome === 'object' && outcome.error === 'declined') {
        track('payment_failed', { rideId, reason: 'declined' });
        return { status: 'failed', reason: 'declined', retryable: false };
      }

      // Completed, or an unknown error after the card was submitted: only the backend knows.
      const pending: PayResult = { status: 'pending', paymentId: intent.paymentId };
      try {
        const { receiptId } = await http.post<{ receiptId: string | null }>(`/payments/${intent.paymentId}/confirm`, {});
        if (receiptId === null) return pending;
        track('payment_succeeded', { rideId });
        return { status: 'paid', receiptId };
      } catch {
        return pending; // the charge may have gone through
      }
    },
  };
}
```

The screen calls `payments.payForRide(...)` and switches on a four-case union. It does not know the vendor, the intent API or 3-D Secure.

> [!TRAP]
> "A facade is just a wrapper." A facade **reduces** an interface: it hides steps and choices. A wrapper that exposes every SDK method one to one is an adapter at best, and at worst a pass-through layer that adds nothing. If your `PaymentsFacade` has 25 methods mirroring the SDK, it is not a facade.

#### Decorator: wrap functions and components

A decorator adds behaviour to an object without changing its interface. In TypeScript, the cleanest form is a **higher-order function**:

```typescript
// lib/decorators.ts
export function withRetry<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  options: { attempts: number; baseDelayMs: number; shouldRetry: (error: unknown) => boolean },
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    let lastError: unknown;
    for (let attempt = 0; attempt < options.attempts; attempt++) {
      try {
        return await fn(...args);
      } catch (error) {
        lastError = error;
        if (!options.shouldRetry(error) || attempt === options.attempts - 1) break;
        // Exponential backoff with full jitter to avoid synchronised retries from many phones.
        const delay = Math.random() * Math.min(30_000, options.baseDelayMs * 2 ** attempt); // capped
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError;
  };
}

export function withTiming<A extends unknown[], R>(
  name: string,
  fn: (...args: A) => Promise<R>,
  report: (name: string, ms: number, ok: boolean) => void,
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    const start = performance.now();
    try {
      const result = await fn(...args);
      report(name, performance.now() - start, true);
      return result;
    } catch (error) {
      report(name, performance.now() - start, false);
      throw error;
    }
  };
}
```

```typescript
// Decorators stack, and each one is independently testable.
// fetch reports a network failure as a TypeError (Expo's fetch as a FetchError); an abort is neither.
const isTransient = (e: unknown) =>
  e instanceof HttpError ? e.status >= 500 || e.status === 408 || e.status === 429 : e instanceof TypeError;

const fetchQuotes = withTiming(
  'quotes.fetch',
  withRetry(quoteSource.quotesFor, { attempts: 3, baseDelayMs: 300, shouldRetry: isTransient }),
  reportTiming,
);
```

For **components**, the decorator is a higher-order component (HOC): a function that takes a component and returns a component with added behaviour and the same props.

```tsx
// ui/withScreenTracking.tsx
import { useEffect, type ComponentType } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { useDependencies } from '../app/AppDependencies';

export function withScreenTracking<P extends object>(Screen: ComponentType<P>, screenName: string) {
  function Tracked(props: P) {
    const focused = useIsFocused();
    const { track } = useDependencies();
    useEffect(() => {
      if (focused) track('screen_view', { screenName });
    }, [focused, track]);
    return <Screen {...props} />;
  }
  Tracked.displayName = `withScreenTracking(${Screen.displayName ?? Screen.name ?? 'Screen'})`;
  return Tracked;
}
```

Since hooks arrived, most HOCs are better written as hooks (`useScreenTracking('Checkout')`) because hooks do not add a wrapper layer, do not hide props, and compose without nesting. HOCs still make sense when you must wrap **every** screen uniformly from outside, for example in a navigation registry, or when wrapping third-party components you cannot edit.

> [!NOTE]
> TypeScript 5 supports the standard ECMAScript decorator syntax (`@logged method() {}`) for classes. React Native's default Babel preset does not enable decorators, and almost no idiomatic React Native code uses them. In an interview, describe the Decorator **pattern** through higher-order functions and HOCs, and mention syntax decorators only if asked.

#### Proxy: control access to a service

A proxy has the same interface as the real object and controls access to it: caching, lazy creation, permission checks or logging.

```typescript
// A caching proxy for reverse geocoding: same interface, fewer network calls.
import type { Geocoder } from '../maps/MapKit';

export function cachingGeocoder(inner: Geocoder, options = { maxEntries: 200, precision: 4 }): Geocoder {
  const cache = new Map<string, { label: string } | null>();
  // Round coordinates so nearby points share an entry (4 decimals is about 11 metres).
  const keyOf = (p: LatLng) => `${p.lat.toFixed(options.precision)},${p.lng.toFixed(options.precision)}`;

  return {
    async reverse(position, signal) {
      const key = keyOf(position);
      if (cache.has(key)) {
        const value = cache.get(key) ?? null; // null is a valid cached answer: no address here
        cache.delete(key);
        cache.set(key, value); // refresh recency: Map keeps insertion order
        return value;
      }
      const value = await inner.reverse(position, signal);
      cache.set(key, value);
      if (cache.size > options.maxEntries) cache.delete(cache.keys().next().value!); // evict the oldest
      return value;
    },
  };
}
```

JavaScript also has a built-in `Proxy` object that intercepts property access. It is powerful (MobX and Immer rely on it) but hard to debug and has a measurable cost on hot paths. Use the pattern with an ordinary object, as above, and reach for `Proxy` only in library code.

#### Composite: trees of components and server-driven UI

The component tree is a Composite: a `View` with children and a `Text` leaf are both "nodes" you render the same way. The pattern becomes explicit in **server-driven UI**, where the backend sends a tree of nodes and the client renders it recursively.

```tsx
// sdui/render.tsx
import { Image, Pressable, Text, View } from 'react-native';

type Node =
  | { type: 'stack'; direction: 'row' | 'column'; gap?: number; children: Node[] }
  | { type: 'text'; value: string; variant: 'title' | 'body' | 'caption' }
  | { type: 'image'; uri: string; aspectRatio: number }
  | { type: 'button'; label: string; action: { kind: 'deeplink'; url: string } };

export function renderNode(node: Node, onAction: (url: string) => void, key?: string | number) {
  switch (node.type) {
    case 'stack':
      return (
        <View key={key} style={{ flexDirection: node.direction, gap: node.gap ?? 0 }}>
          {node.children.map((child, i) => renderNode(child, onAction, i))}
        </View>
      );
    case 'text':
      return <Text key={key} style={textStyles[node.variant]}>{node.value}</Text>;
    case 'image':
      return <Image key={key} source={{ uri: node.uri }} style={{ width: '100%', aspectRatio: node.aspectRatio }} />;
    case 'button':
      return (
        <Pressable key={key} role="button" onPress={() => onAction(node.action.url)}>
          <Text>{node.label}</Text>
        </Pressable>
      );
  }
}
```

In production, the payload is validated at the boundary (a zod schema), unknown node types render nothing instead of crashing, recursion depth is capped, and actions are limited to an allow-list of deep links. Server-driven UI trades App Store review latency for client complexity and harder testing; it suits promotional surfaces and home feeds, not core flows like checkout.

### Behavioural patterns

#### Observer: emitters and external stores

React is already an observer system for state that lives inside React. For state that lives **outside** React (a WebSocket connection, network reachability, a native module's events), you need your own observable and a safe way to read it during render. `useSyncExternalStore` is that way: it subscribes, reads a snapshot, and guarantees that concurrent rendering never shows two different values in one commit (tearing).

```typescript
// lib/createStore.ts: a minimal observable store.
export interface ReadableStore<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

export function createStore<T>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: T | ((prev: T) => T)) {
      const value = typeof next === 'function' ? (next as (prev: T) => T)(state) : next;
      if (Object.is(value, state)) return; // no change, no notification
      state = value;
      listeners.forEach((l) => l());
    },
  };
}
```

```typescript
// realtime/connectionStore.ts: observes a socket and exposes a snapshot.
import { createStore } from '../lib/createStore';

export type ConnectionState = { status: 'connecting' | 'online' | 'offline'; lastMessageAt: number | null };

export function createConnection(url: string) {
  const store = createStore<ConnectionState>({ status: 'connecting', lastMessageAt: null });
  let socket: WebSocket | null = null;

  function open() {
    if (socket) return; // never two sockets; reconnecting with backoff is left out here
    store.set((s) => ({ ...s, status: 'connecting' }));
    socket = new WebSocket(url);
    socket.onopen = () => store.set((s) => ({ ...s, status: 'online' }));
    socket.onmessage = () => store.set((s) => ({ ...s, lastMessageAt: Date.now() }));
    socket.onclose = () => {
      socket = null;
      store.set((s) => ({ ...s, status: 'offline' }));
    };
  }

  return { store, open, close: () => socket?.close() };
}
```

```tsx
// realtime/useConnection.ts
import { useSyncExternalStore } from 'react';
import type { ReadableStore } from '../lib/createStore';

export function useStoreValue<T>(store: ReadableStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

// In a component: const { status } = useStoreValue(connection.store);
```

> [!TRAP]
> `getSnapshot` must return the **same reference** when nothing changed. A `getSnapshot` that builds a new object on every call (`() => ({ status })`) makes React think the store changed on every check, which causes an infinite re-render loop or a warning. Return stored state, and derive new objects only when the underlying state changes.

This is exactly how Zustand works internally, which is why the State Management section can treat Zustand as "an observable store plus `useSyncExternalStore` plus selectors".

#### Strategy: choose an algorithm at runtime

A strategy is an interchangeable algorithm behind a common signature. In TypeScript, a strategy is usually just a function type, chosen from a map.

```typescript
// pricing/strategies.ts
export interface PricingInput {
  distanceKm: number;
  durationMin: number;
  demandRatio: number;   // open requests divided by available drivers
  offerMinor?: number;   // rider's proposed fare, for bid-based markets
}

export type PricingStrategy = (input: PricingInput) => { fareMinor: number; explanation: string };

const metered: PricingStrategy = ({ distanceKm, durationMin }) => ({
  fareMinor: Math.round(15_000 + distanceKm * 4_000 + durationMin * 500),
  explanation: 'Base fare plus distance and time',
});

const surge: PricingStrategy = (input) => {
  const base = metered(input).fareMinor;
  const multiplier = Math.min(Math.max(input.demandRatio, 1), 2.5); // capped
  return { fareMinor: Math.round(base * multiplier), explanation: `High demand x${multiplier.toFixed(1)}` };
};

const riderOffer: PricingStrategy = (input) => {
  const floor = Math.round(metered(input).fareMinor * 0.7);
  const fare = Math.max(input.offerMinor ?? floor, floor);
  return { fareMinor: fare, explanation: 'Your offer, at least the minimum fare' };
};

export const pricingStrategies = { metered, surge, riderOffer } satisfies Record<string, PricingStrategy>;
export type PricingModel = keyof typeof pricingStrategies;

export function priceFor(model: PricingModel, input: PricingInput) {
  return pricingStrategies[model](input);
}
```

The `satisfies` operator checks that every entry matches `PricingStrategy` while keeping the literal keys, so `PricingModel` is `'metered' | 'surge' | 'riderOffer'`. The market configuration (often a remote config value) picks the model. Each strategy is a pure function with its own tests.

React uses Strategy everywhere through **function props**: `renderItem` in `FlatList`, `keyExtractor`, a `compare` function passed to a sorted list, or a `validate` function passed to a form field.

#### Command: undo stacks and offline outboxes

A command packages a request as an object, so it can be queued, logged, retried, undone or sent later. Two React Native uses stand out.

**An offline outbox.** The rider rates the driver in a tunnel. Instead of failing, the app stores a serialisable command and sends it when the network returns. Commands must be **plain data** (so they survive an app restart) and carry an **idempotency key** (so a retry after a timeout does not apply twice).

```typescript
// outbox/commands.ts
export type OutboxCommand =
  | { type: 'rateDriver'; id: string; createdAt: number; rideId: string; stars: 1 | 2 | 3 | 4 | 5; comment?: string }
  | { type: 'addTip'; id: string; createdAt: number; rideId: string; amountMinor: number }
  | { type: 'reportLostItem'; id: string; createdAt: number; rideId: string; description: string };

type Handler<C> = (command: C, http: Http) => Promise<void>;
type Handlers = { [K in OutboxCommand['type']]: Handler<Extract<OutboxCommand, { type: K }>> };

// One handler per command type, checked exhaustively by the mapped type above.
export const handlers: Handlers = {
  rateDriver: (c, http) => http.post(`/rides/${c.rideId}/rating`, { stars: c.stars, comment: c.comment, idempotencyKey: c.id }),
  addTip: (c, http) => http.post(`/rides/${c.rideId}/tip`, { amountMinor: c.amountMinor, idempotencyKey: c.id }),
  reportLostItem: (c, http) => http.post(`/rides/${c.rideId}/lost-items`, { description: c.description, idempotencyKey: c.id }),
};
```

```typescript
// outbox/createOutbox.ts
import { handlers, type OutboxCommand } from './commands';

export function createOutbox(deps: {
  http: Http;
  load: () => OutboxCommand[];             // e.g. from MMKV
  save: (commands: OutboxCommand[]) => void;
  isPermanentFailure: (error: unknown) => boolean; // e.g. HTTP 4xx other than 408 and 429
}) {
  let queue = deps.load();
  let flushing: Promise<void> | null = null;
  let kicked = false;

  async function flushOnce() {
    while (queue.length > 0) {
      const command = queue[0];
      try {
        // Exhaustive dispatch without a switch: the handler type matches the command type.
        await (handlers[command.type] as (c: OutboxCommand, h: Http) => Promise<void>)(command, deps.http);
      } catch (error) {
        if (!deps.isPermanentFailure(error)) return; // keep it, try again on the next trigger
        // Permanent failure: drop it so it does not block the queue forever (and report it).
      }
      queue = queue.slice(1);
      deps.save(queue);
    }
  }

  return {
    enqueue(command: OutboxCommand) {
      queue = [...queue, command];
      deps.save(queue);
    },
    // Single-flight: concurrent triggers (reconnect, foreground, enqueue) share one flush.
    flush(): Promise<void> {
      kicked = true; // a trigger that arrives during a run must not be lost
      flushing ??= (async () => {
        try {
          while (kicked) {
            kicked = false;
            await flushOnce();
          }
        } finally {
          flushing = null;
        }
      })();
      return flushing;
    },
    size: () => queue.length,
  };
}
```

The flush is triggered by reconnect events, app foreground and enqueue. The Databases & Offline-First Sync topic covers ordering, conflicts and background execution.

**Undo and redo.** In an editor (a route planner where the user reorders stops), each change is a command with `apply` and `invert`:

```typescript
type Stop = { id: string; name: string };
type EditCommand = { apply(stops: Stop[]): Stop[]; invert(stops: Stop[]): Stop[]; label: string };

export const moveStop = (from: number, to: number): EditCommand => ({
  label: 'Move stop',
  apply: (stops) => {
    const next = [...stops];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
  },
  invert: (stops) => moveStop(to, from).apply(stops),
});

type History = { stops: Stop[]; done: EditCommand[]; undone: EditCommand[] };

export function historyReducer(h: History, action: { type: 'do'; command: EditCommand } | { type: 'undo' } | { type: 'redo' }): History {
  switch (action.type) {
    case 'do':
      return { stops: action.command.apply(h.stops), done: [...h.done, action.command], undone: [] };
    case 'undo': {
      const last = h.done.at(-1);
      if (!last) return h;
      return { stops: last.invert(h.stops), done: h.done.slice(0, -1), undone: [...h.undone, last] };
    }
    case 'redo': {
      const next = h.undone.at(-1);
      if (!next) return h;
      return { stops: next.apply(h.stops), done: [...h.done, next], undone: h.undone.slice(0, -1) };
    }
  }
}
```

Note that a Redux action is also a command: a serialisable description of an intent, applied by a reducer. That is why Redux DevTools can replay and time-travel.

#### State: unions first, machines when it gets complex

The State pattern lets an object change behaviour when its internal state changes. In TypeScript the first tool is a **discriminated union** plus a reducer, which makes impossible states unrepresentable:

```typescript
// Before: four booleans, sixteen combinations, most of them invalid.
type Bad = { isLoading: boolean; hasError: boolean; isBooked: boolean; isCancelled: boolean };

// After: exactly the states that can exist, each with only its own data.
type RideState =
  | { status: 'idle' }
  | { status: 'requesting'; quoteId: string }
  | { status: 'searching'; rideId: string; since: number }
  | { status: 'driverEnRoute'; rideId: string; driver: Driver; etaMinutes: number }
  | { status: 'onTrip'; rideId: string; driver: Driver }
  | { status: 'completed'; rideId: string; fareMinor: number }
  | { status: 'cancelled'; rideId?: string; by: 'rider' | 'driver' | 'system' }
  | { status: 'failed'; reason: 'noDrivers' | 'network' | 'paymentDeclined' };
```

A union and a reducer handle "which states exist" well. They handle **transitions with timers, async work, guards and cancellation** less well: you end up writing ad hoc effects that check `status` before acting. That is where a state machine library such as **XState** pays off. XState v5 models states, events, guards, delayed transitions and invoked async work ("actors") declaratively, and the machine can be visualised and tested without React.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> requesting: REQUEST
  requesting --> searching: request accepted
  requesting --> failed: request error
  searching --> driverEnRoute: DRIVER_ASSIGNED
  searching --> failed: no driver after 2 minutes
  searching --> cancelled: CANCEL
  driverEnRoute --> onTrip: TRIP_STARTED
  driverEnRoute --> cancelled: CANCEL
  onTrip --> completed: TRIP_ENDED
  failed --> requesting: RETRY
```

```typescript
// rides/rideMachine.ts (XState v5)
import { assign, fromPromise, setup } from 'xstate';

type RideContext = {
  quoteId: string | null;
  rideId: string | null;
  driver: Driver | null;
  failure: 'noDrivers' | 'network' | null;
};

type RideEvent =
  | { type: 'REQUEST'; quoteId: string }
  | { type: 'DRIVER_ASSIGNED'; driver: Driver }
  | { type: 'TRIP_STARTED' }
  | { type: 'TRIP_ENDED' }
  | { type: 'CANCEL' }
  | { type: 'RETRY' };

export const rideMachine = setup({
  types: {
    context: {} as RideContext,
    events: {} as RideEvent,
  },
  actors: {
    // Placeholder implementation; the app provides the real one with .provide().
    // The server keeps one active ride per quoteId, so RETRY after a timeout cannot book twice.
    requestRide: fromPromise<{ rideId: string }, { quoteId: string }>(async () => {
      throw new Error('requestRide not provided');
    }),
    // The real one saves the cancel in the outbox before sending, so it survives a network error.
    cancelRide: fromPromise<void, { rideId: string }>(async () => {}),
  },
}).createMachine({
  id: 'ride',
  initial: 'idle',
  context: { quoteId: null, rideId: null, driver: null, failure: null },
  states: {
    idle: {
      on: {
        REQUEST: { target: 'requesting', actions: assign({ quoteId: ({ event }) => event.quoteId }) },
      },
    },
    requesting: {
      invoke: {
        src: 'requestRide',
        input: ({ context }) => ({ quoteId: context.quoteId! }),
        onDone: { target: 'searching', actions: assign({ rideId: ({ event }) => event.output.rideId }) },
        onError: { target: 'failed', actions: assign({ failure: 'network' }) },
      },
    },
    searching: {
      after: {
        // The server ends its own search at the same limit. The timer is cancelled on exit.
        120_000: { target: 'failed', actions: assign({ failure: 'noDrivers' }) },
      },
      on: {
        DRIVER_ASSIGNED: { target: 'driverEnRoute', actions: assign({ driver: ({ event }) => event.driver }) },
        CANCEL: 'cancelling',
      },
    },
    driverEnRoute: {
      on: { TRIP_STARTED: 'onTrip', CANCEL: 'cancelling' },
    },
    cancelling: {
      invoke: {
        src: 'cancelRide',
        input: ({ context }) => ({ rideId: context.rideId! }),
        onDone: 'cancelled',
        onError: 'cancelled', // the outbox delivers the cancel later; the rider is not stuck
      },
    },
    onTrip: { on: { TRIP_ENDED: 'completed' } },
    completed: { type: 'final' },
    cancelled: { type: 'final' },
    failed: {
      on: { RETRY: { target: 'requesting', actions: assign({ failure: null }) } },
    },
  },
});
```

```tsx
// rides/RideScreen.tsx
import { useMachine } from '@xstate/react';
import { fromPromise } from 'xstate';
import { rideMachine } from './rideMachine';
import { useDependencies } from '../app/AppDependencies';

export function RideScreen({ quoteId }: { quoteId: string }) {
  const { rides } = useDependencies();
  // Provide the real side effects; tests provide fakes the same way.
  // useMachine creates one actor on mount and keeps it; later renders only refresh these implementations.
  const [snapshot, send] = useMachine(
    rideMachine.provide({
      actors: {
        requestRide: fromPromise(({ input }: { input: { quoteId: string } }) => rides.request(input.quoteId)),
        cancelRide: fromPromise(({ input }: { input: { rideId: string } }) => rides.cancel(input.rideId)),
      },
    }),
  );

  if (snapshot.matches('idle')) return <ConfirmButton onPress={() => send({ type: 'REQUEST', quoteId })} />;
  if (snapshot.matches('searching')) return <Searching onCancel={() => send({ type: 'CANCEL' })} />;
  if (snapshot.matches('driverEnRoute')) return <DriverCard driver={snapshot.context.driver!} onCancel={() => send({ type: 'CANCEL' })} />;
  if (snapshot.matches('failed')) return <Failure reason={snapshot.context.failure} onRetry={() => send({ type: 'RETRY' })} />;
  return <TripStatus state={snapshot.value as string} />;
}
```

Driver assignment would arrive from a WebSocket; a small effect forwards those messages as `send({ type: 'DRIVER_ASSIGNED', driver })`. Events that are not valid in the current state, such as `TRIP_STARTED` while `searching`, are ignored by the machine, which removes a whole class of race bugs.

> [!SENIOR]
> Use the escalation ladder and say it out loud: **union plus reducer** for most screens; **XState** when a flow has several async steps, timers, cancellation and guards that interact (ride lifecycle, checkout with 3-D Secure, a video call, onboarding with permissions); **a backend-driven state** when the server is the source of truth and the client only mirrors it. XState adds a dependency, a learning curve and a different mental model for the team, so it should earn its place on the flows where bugs actually happen.

#### Chain of responsibility: HTTP middleware

Each handler in a chain either handles a request or passes it on. HTTP interceptors are the canonical example: logging, auth headers, token refresh, retry, offline detection.

```mermaid
sequenceDiagram
  participant Hook as Screen hook
  participant Log as Logging
  participant Auth as Auth refresh
  participant Retry as Retry
  participant Net as fetch
  Hook->>Log: request
  Log->>Auth: next
  Auth->>Retry: next with token
  Retry->>Net: next
  Net-->>Retry: 401
  Retry-->>Auth: 401, not retryable here
  Auth->>Auth: refresh token once
  Auth->>Retry: next with new token
  Retry->>Net: next
  Net-->>Hook: 200 back through the chain
```

```typescript
// http/middleware.ts
export type HttpRequest = { url: string; method: string; headers: Record<string, string>; body?: string };
export type Next = (req: HttpRequest) => Promise<Response>;
export type Middleware = (req: HttpRequest, next: Next) => Promise<Response>;

export function compose(middlewares: Middleware[], terminal: Next): Next {
  // Build from the end so the first middleware runs first.
  return middlewares.reduceRight<Next>((next, mw) => (req) => mw(req, next), terminal);
}

export function authMiddleware(
  tokens: {
    access(): Promise<string | null>;
    refresh(): Promise<string | null>; // must be single-flight inside
  },
  apiBase: string, // with a trailing slash, so a look-alike host cannot match
): Middleware {
  const withToken = (req: HttpRequest, token: string): HttpRequest => ({
    ...req,
    headers: { ...req.headers, Authorization: `Bearer ${token}` },
  });
  return async (req, next) => {
    const token = await tokens.access();
    if (!token || !req.url.startsWith(apiBase)) return next(req); // never send the token to another host
    const first = await next(withToken(req, token));
    if (first.status !== 401) return first;

    // Another request may have refreshed meanwhile; if not, every concurrent 401 shares one refresh.
    const latest = await tokens.access();
    const fresh = latest && latest !== token ? latest : await tokens.refresh();
    if (!fresh) return first; // no new token: the session layer decides whether to sign out
    return next(withToken(req, fresh));
  };
}

export const loggingMiddleware =
  (log: (line: string) => void): Middleware =>
  async (req, next) => {
    const start = performance.now();
    const res = await next(req);
    log(`${req.method} ${req.url} ${res.status} ${Math.round(performance.now() - start)}ms`);
    return res;
  };

// Usage
const send = compose(
  [loggingMiddleware(console.log), authMiddleware(tokenStore, 'https://api.example.com/')],
  (req) => fetch(req.url, { method: req.method, headers: req.headers, body: req.body }),
);
```

Order matters: logging outside auth logs the final status once; retry sits inside auth so that its attempts carry the current token, and it must hand a 401 back to auth instead of repeating it. Apollo Link and urql exchanges are chains of the same kind; Axios interceptors do the same job with separate request and response hooks.

#### Iterator: async generators for pagination

Iterator is built into JavaScript. Async generators are a neat fit for cursor-paginated APIs, because the consumer pulls pages and can stop early:

```typescript
export async function* ridesHistory(http: Http, signal?: AbortSignal) {
  let cursor: string | null = null;
  do {
    const page: { items: RideSummary[]; next: string | null } = await http.get(
      `/rides/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      { signal },
    );
    yield page.items;
    cursor = page.next;
  } while (cursor);
}

// Export rides for a receipt PDF, stopping at 500 items. Metro has no top-level await, hence the function.
export async function collectRides(http: Http): Promise<RideSummary[]> {
  const all: RideSummary[] = [];
  for await (const items of ridesHistory(http)) {
    all.push(...items);
    if (all.length >= 500) break; // break calls the generator's return(), so no more pages load
  }
  return all.slice(0, 500);
}
```

For infinite scroll in a list, prefer an infinite query from TanStack Query, which adds caching, refetching and de-duplication; the generator is better for one-off batch work.

### React-specific patterns, briefly

React has its own pattern vocabulary. Compound components, render props, controlled and uncontrolled components, container and presentational components and error boundaries are covered in the Component Patterns & Error Boundaries topic. Two more matter for architecture:

- **Provider pattern**: context supplies a value (a theme, the current user, a dependency container) to a subtree without prop drilling. It is the React Native equivalent of SwiftUI's `@Environment` or Flutter's `InheritedWidget` and `Provider`.
- **Headless components and hooks**: a hook owns behaviour and state (`useCombobox`, `useBottomSheet`), and the caller supplies all rendering. This is Strategy plus Template Method for UI, and it is how design systems keep behaviour consistent while allowing different looks.

## Pitfalls and interview traps

> [!TRAP]
> "I would create a `QuoteServiceFactory` class with a `create` method." In TypeScript a factory is a function. Class-based factories, `AbstractFactoryImpl` naming and one-method interfaces read as Java transliteration and add files without adding flexibility.

> [!TRAP]
> "A module singleton is fine because there is only one user." There is one user **at a time**. Module state survives logout, so caches, WebSocket subscriptions and analytics identities leak into the next session unless something explicitly resets them. Scope user-bound services to a session provider that is recreated on login.

> [!TRAP]
> "Observer via an event bus decouples everything." A global event bus hides control flow: nobody can see who reacts to `RIDE_UPDATED`, ordering is implicit, and listeners leak if not removed in effect cleanups. Prefer explicit subscriptions to a typed store, and keep event buses for genuinely cross-cutting, fire-and-forget notifications.

> [!WARNING]
> Every listener registered in `useEffect` must be removed in the cleanup function. Missing cleanups in an emitter-based design are the most common source of memory leaks and "setState on unmounted component"-style bugs in React Native, and Strict Mode's double effect run in development exists to expose them.

> [!TRAP]
> "HOCs and hooks are interchangeable." HOCs add a component layer, can hide or collide props, make the tree deeper in DevTools, and are harder to type with generics. Hooks compose without nesting. Prefer hooks; use HOCs when you must wrap components from outside, such as a screen registry or third-party components.

> [!TRAP]
> "Commands in the outbox can hold functions or class instances." They must survive an app kill and restart, so they must be plain JSON data with a type tag. Behaviour lives in handlers keyed by type, and each command needs an idempotency key so a retry after a timeout does not double-apply.

> [!WARNING]
> A state machine that duplicates server state goes stale. If the backend decides that a ride is cancelled, the client machine must accept that as an event (`SERVER_STATE_CHANGED`) and move, not argue. Model the client machine as a projection of server truth plus local UI states.

## Interview questions

### Q1. Which design patterns do you actually use in a React Native codebase, and which ones disappear?

The ones I use deliberately are the **boundary** and **flow** patterns. Adapter wraps every native module and vendor SDK behind an interface the app owns, which keeps vendors swappable and tests simple. Facade gives screens a one-call API over multi-step flows like payments. Strategy picks pricing, validation or retry policies at runtime, usually as a map of functions. Command gives me offline outboxes and undo stacks. State, as discriminated unions and sometimes XState machines, keeps complex lifecycles honest. Chain of responsibility is my HTTP middleware.

Several patterns dissolve into the language or into React. Iterator is `for...of` and generators. Template Method is mostly replaced by composing hooks. Composite is the component tree. Observer is built into React state and `useSyncExternalStore`. Factory and Strategy are often "pass or return a function". Singleton is a module. Naming those dissolutions is part of a good answer, because it shows I understand the problem each pattern solves rather than the class diagram.

### Q2. How do you implement a factory in idiomatic TypeScript, and why prefer it to a class?

A factory function takes dependencies and configuration and returns a plain object whose methods close over them: `createHttp({ baseUrl, getToken })` returns `{ get, post }`. I prefer it to a class for services because there is no `this`, so methods can be destructured or passed as callbacks without binding bugs; private state is truly private through the closure; the return type can be an interface the consumer owns; and a test fake is just an object literal with the same shape.

Classes still have a place when I want `instanceof` checks (error types), many instances with shared methods on the prototype for memory reasons, or `#private` fields with clear lifecycle methods. But for the 20 or so services in a typical app, factories are simpler and fit hooks and context naturally.

### Q3. Are singletons acceptable in React Native? What are the risks?

A module-level instance is effectively a singleton because Metro evaluates each module once per JavaScript runtime. That is acceptable for resources that are genuinely unique and user-independent, like the HTTP connection layer or an analytics batching queue.

The risks are specific. **Session leakage**: module state survives logout, so a cached profile or a WebSocket subscribed to the previous user's channel carries over. **Test pollution**: tests in the same file share module state unless you reset it. **Fast Refresh**: editing the module re-creates the instance while old references remain. **Duplicate copies**: two versions of a package in a monorepo give you two "singletons" that do not see each other's state. **Hidden dependencies**: code that imports the singleton cannot be given a fake without `jest.mock`.

My approach is to create the instance once in the composition root and inject it, and to put user-bound services into a session scope that is created on login and discarded on logout.

### Q4. Explain the Adapter pattern with a React Native example, and when you would not use it.

An adapter converts a vendor API into the interface my code wants. For location, the feature declares `LocationSource` with `current()`, `watch(onChange)` returning an unsubscribe function, and `permission()` returning `'granted' | 'denied' | 'blocked'`. An `expo-location` adapter maps coordinate field names, turns the asynchronously returned subscription into a synchronous unsubscribe function (handling the case where the caller unsubscribes before the subscription arrives), and collapses the two-field permission model into one union. Tests and Storybook use a fake with a `move(to)` method to simulate driving.

I would not adapt stable framework-level libraries that are the team's shared vocabulary, such as React Navigation or TanStack Query. Wrapping them hides features, lags behind upgrades and forces every new hire to learn a home-made API. I adapt what is volatile or vendor-specific: native SDKs, payments, maps, analytics, push, storage engines.

### Q5. What is the difference between an Adapter, a Facade, a Proxy and a Decorator?

They all wrap something; the difference is the intent and the interface. An **adapter** changes the interface to the one the client expects, one-to-one in behaviour: `expo-location` to `LocationSource`. A **facade** simplifies a subsystem behind a smaller interface, hiding steps and choices: `payForRide()` over intent creation, the payment sheet, 3-D Secure and confirmation. A **proxy** keeps the same interface and controls access: a caching geocoder, a lazy loader, a permission check. A **decorator** keeps the same interface and adds behaviour, and decorators stack: `withTiming(withRetry(fetchQuotes))`.

A quick test: if the interface changes, it is an adapter or facade (facade if it gets smaller); if it stays the same, it is a proxy or decorator (proxy if it controls access, decorator if it adds behaviour).

### Q6. How do you implement the Decorator pattern in TypeScript and React? What about the `@decorator` syntax?

For functions, I use higher-order functions that take a function and return one with the same signature: `withRetry(fn, options)`, `withTiming(name, fn, report)`. Generics with a rest tuple (`<A extends unknown[], R>(fn: (...args: A) => Promise<R>)`) preserve the exact parameter types, so decorated functions are drop-in replacements. For components, a higher-order component wraps a component and returns one with the same props plus behaviour, such as screen-view tracking; I set a `displayName` so DevTools stays readable.

The `@decorator` syntax is standard ECMAScript decorators, supported by TypeScript 5, but React Native's default Babel preset does not enable it and idiomatic React Native code almost never uses it, partly because it only applies to classes. I would describe the pattern through higher-order functions and hooks, and prefer a hook over a HOC when the behaviour is used inside the component's own code.

### Q7. Where do you use the Observer pattern in React Native, and what does `useSyncExternalStore` add?

React itself is an observer system for state inside React. I build explicit observables for state that lives outside React: a WebSocket connection's status, network reachability, a native module's event stream, or an in-memory store shared between React and non-React code such as an outbox.

`useSyncExternalStore(subscribe, getSnapshot)` is the correct way to read such a store in a component. It subscribes and unsubscribes with the component's lifecycle, re-renders when the snapshot changes, and, importantly, prevents **tearing** in concurrent rendering, where different components in the same commit could otherwise read different versions of the store. The contract is that `getSnapshot` returns the same reference until the store changes; returning a fresh object each time causes infinite re-renders. Zustand and Redux's `useSelector` sit on this mechanism (Jotai's `useAtomValue` uses its own reducer and effect instead).

### Q8. What is wrong with this code?

```tsx
const listeners = new Set<(count: number) => void>();
let unread = 0;

export function setUnread(n: number) {
  unread = n;
  listeners.forEach((l) => l(n));
}

export function useUnread() {
  const [count, setCount] = useState(unread);
  useEffect(() => {
    listeners.add(setCount);
  }, []);
  return count;
}
```

Two bugs and one design issue. The effect never removes its listener, so every mounted-and-unmounted component leaves `setCount` in the set: a memory leak, and every later `setUnread` still calls the setters of components that are gone. There is also a gap: if `setUnread` runs between the first render (which read `unread`) and the effect subscribing, the component misses the update and shows a stale count until the next change. And in concurrent rendering, two components could read different values during one render.

The fix is to use `useSyncExternalStore`, which handles subscription, the missed-update gap and tearing:

```tsx
const subscribe = (cb: () => void) => {
  const listener = () => cb();
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useUnread = () => useSyncExternalStore(subscribe, () => unread);
```

The setter keeps calling every listener; React then re-reads `unread` through `getSnapshot`.

### Q9. Show the Strategy pattern in TypeScript without classes. Where does React itself use Strategy?

A strategy is a function type, and the strategies are functions in a map: `const pricingStrategies = { metered, surge, riderOffer } satisfies Record<string, PricingStrategy>`. `satisfies` checks every entry against the signature while preserving the literal keys, so the model name type is derived as `keyof typeof pricingStrategies`. Remote configuration picks the model per market, and each strategy is a pure function with its own unit tests. Adding a model is adding a function and a key.

React uses Strategy constantly through function props: `renderItem` and `keyExtractor` in `FlatList`, `getItemLayout`, an `onEndReached` loader, a `compare` function in a sorted list component, a `resolver` in react-hook-form that plugs in zod or yup. Headless hooks are the same idea at a larger scale: the hook owns behaviour, and rendering is the caller's strategy.

### Q10. How would you design an offline outbox, and which pattern is it?

It is the Command pattern: each user intent becomes a serialisable command object, queued and executed later. Commands are plain JSON with a type tag, an id used as the idempotency key, a timestamp and the payload. Handlers live in a map keyed by type; a mapped type makes the map exhaustive, so adding a command type without a handler is a compile error.

The queue is persisted (MMKV or SQLite) on every enqueue and dequeue, so it survives an app kill. Flushing is single-flight, so reconnect, foreground and enqueue triggers do not run two flushes concurrently. It processes in order, keeps a command on transient failures (network, 5xx, 408, 429) and drops and reports it on permanent failures (most 4xx) so one bad command cannot block the queue forever. The backend honours the idempotency key, which makes retries after timeouts safe. The UI shows pending state optimistically and reconciles when the server confirms. Ordering across command types and conflict resolution are design decisions to state explicitly.

### Q11. When would you use XState instead of `useReducer` with a discriminated union?

A union plus a reducer is my default: it makes impossible states unrepresentable, it is pure and easy to test, and every React developer understands it. I reach for XState when the flow has **interacting asynchronous behaviour**: several async steps, timeouts, cancellation that must stop in-flight work, guards, and events that arrive from outside (WebSocket messages, push notifications) and must be ignored in some states. A ride lifecycle, checkout with 3-D Secure, a video call and onboarding with permissions all qualify.

XState gives me declarative delayed transitions that are cancelled automatically when the state exits, invoked actors that are stopped on exit (so a cancelled request does not land in the wrong state), event filtering by state, a visual model the product team can review, and machines that can be tested without React by providing fake actors with `.provide()`. The costs are a dependency, a learning curve and a second paradigm in the codebase, so I limit it to the few flows where bugs actually cluster.

### Q12. What does this XState v5 snippet do when `DRIVER_ASSIGNED` arrives while the machine is in `requesting`?

```typescript
requesting: {
  invoke: { src: 'requestRide', input: ({ context }) => ({ quoteId: context.quoteId! }),
    onDone: { target: 'searching' }, onError: { target: 'failed' } },
},
searching: {
  on: { DRIVER_ASSIGNED: { target: 'driverEnRoute' } },
},
```

Nothing. `requesting` has no handler for `DRIVER_ASSIGNED`, and no parent state handles it, so the event is dropped and the machine stays in `requesting`. That is usually what you want for stale or out-of-order socket messages, but here it is a real race: a fast backend can assign a driver before the HTTP response for the request arrives. Then the client misses the assignment and sits in `searching` after `onDone`.

The fix depends on the protocol. Either handle `DRIVER_ASSIGNED` in `requesting` too (storing the driver and going straight to `driverEnRoute`), or, more robustly, treat the server as the source of truth: on entering `searching`, fetch the ride's current state once, so any event that raced ahead is reconciled. A senior answer names the race and picks the reconciliation approach.

### Q13. Explain how an HTTP middleware chain works and why order matters.

Each middleware receives the request and a `next` function. It can modify the request, call `next`, inspect or transform the response, retry, or short-circuit without calling `next` at all. A `compose` function builds the chain with `reduceRight` so the first middleware in the array runs first and the terminal handler is `fetch`.

Order changes behaviour. Logging on the outside sees the final outcome once; on the inside it logs every retry. Auth must sit outside retry if retries should reuse the refreshed token, and retry should not retry 401s at all, because a refresh is the fix, not a repeat. Token refresh must be **single-flight**: when ten requests get 401 at once, they must all await the same refresh promise, otherwise you send ten refresh requests and, with rotating refresh tokens, nine of them fail and log the user out. Timeouts belong close to the network so each attempt has its own budget, while a total deadline belongs on the outside.

### Q14. Is a Redux action an example of the Command pattern? What does that buy you?

Yes. An action is a serialisable object describing an intent (`{ type: 'cart/itemAdded', payload }`), and the reducer is the receiver that applies it. Because actions are data rather than function calls, you get the Command pattern's benefits: they can be logged, sent to DevTools, replayed for time travel, recorded in crash reports as breadcrumbs, persisted, and tested by asserting on the dispatched action rather than on side effects.

The same reasoning is why I keep outbox commands, analytics events and navigation intents as plain data with a type tag. The difference from a classic Command is that a Redux action usually has no `undo`; undo is implemented by keeping past states (Immer patches can help) rather than inverting commands.

### Q15. You need to support three map vendors across markets. How do you structure it?

That is an abstract factory: the map view, the geocoder, the route rendering and the attribution text must all come from the same vendor. I define a `MapKit` interface with a `MapView` component type and service objects, then one implementation module per vendor, and a `createMapKit(config)` factory that chooses the family once, from remote config and platform, in the composition root. Features receive the `MapKit` through context and never import a vendor.

I keep the shared interface to what the product needs (markers, a route, region change, reverse geocoding), not the union of every vendor's features; vendor-specific extras go behind optional capabilities checked at runtime. Each vendor implementation runs the same contract tests and a small visual check. For bundle size I note that inline `require` only defers evaluation; if a vendor SDK is heavy and only one market needs it, I exclude it at build time per app variant.

### Q16. What are the costs of Higher-Order Components, and when are they still the right tool?

HOCs add a component layer per decorator, which deepens the tree and clutters DevTools. They can collide or hide props (two HOCs injecting `user`), they make generic typing harder, and wrapping order matters in ways that are not visible at the call site. Static members and refs need forwarding care (refs are simpler in React 19 because `ref` is a normal prop, but the HOC still has to pass it through).

They remain the right tool when behaviour must be applied **from outside** a component that should not know about it: wrapping every screen in a navigation registry with tracking and an error boundary, wrapping third-party components you cannot edit, or providing a stable drop-in replacement in a design system migration. Inside a component's own logic, a hook is clearer.

### Q17. Senior question: how do you stop a team from over-applying patterns?

I make the cost of a pattern visible and the default path simple. In review I ask what changes independently, what needs substituting in tests, and what volatility the pattern isolates; if there is no answer, the pattern goes. Interfaces with one implementation and no fake, factories that wrap object literals, event buses between siblings and generic base repositories are the usual removals.

I also provide good defaults so people do not invent their own: a documented folder structure, an `http` factory with middleware already composed, an adapter template for native SDKs, a reducer-and-union template for screen state, and a short list of approved patterns with an example of each in the codebase. And I write decision records for the few heavy patterns we adopt, such as XState for the ride flow, with the reason and the conditions for revisiting. That keeps patterns as tools rather than identity.

### Q18. How do the patterns you would use in React Native compare to iOS (MVVM-C, VIPER, TCA) and Flutter (Bloc, Riverpod)?

The problems are the same and the shapes map closely. An iOS coordinator corresponds to navigation intents emitted by a screen hook and handled by a flow-level component or navigator configuration. A VIPER interactor is a use case function; its presenter is a screen hook mapping domain results to view state. TCA's reducer, actions and effects correspond to a reducer with a discriminated union state and command-like actions, with effects handled in hooks, thunks, listener middleware or XState actors. A Flutter Bloc is the State and Command patterns together: events in, states out, which maps to `useReducer` or XState plus an effect layer. Riverpod providers and SwiftUI's environment correspond to React context used as a dependency container.

The main difference is weight. TypeScript's functions and closures make most patterns lighter than their Swift or Dart equivalents, so the idiomatic React Native version is usually smaller: a function instead of a class, a map instead of a protocol hierarchy.

### Q19. What does this print?

```typescript
function withLog<A extends unknown[], R>(name: string, fn: (...a: A) => R) {
  return (...a: A): R => {
    console.log(`${name} start`);
    const r = fn(...a);
    console.log(`${name} end`);
    return r;
  };
}

const delay = (ms: number) => new Promise<string>((res) => setTimeout(() => res('done'), ms));
const logged = withLog('delay', delay);

logged(10).then((v) => console.log(v));
console.log('after call');
```

It prints `delay start`, `delay end`, `after call`, then `done`. The decorator is synchronous: it logs "end" as soon as `fn` returns, and `fn` returns a pending promise immediately. "after call" runs next on the same turn, and `done` is logged when the timer fires and the promise resolves.

That is a classic decorator bug for async functions: timing or logging decorators must `await` the result (or attach to the promise) to measure the real work, which is why the `withTiming` decorator is written as an `async` function that awaits `fn` inside a `try`.

## Problem solving

### Problem 1: Single-flight token refresh

Write a `createTokenStore` whose `refresh()` can be called by many concurrent 401 handlers but performs only one network refresh at a time, and returns the same result to all callers. If the server rejects the refresh token, all callers get `null` and the session is cleared; a timeout, a 5xx or no network must not sign the user out.

#### Solution

Keep the in-flight promise and return it to every caller until it settles. Clear it in `finally` so the next 401 after completion can refresh again.

```typescript
export function createTokenStore(deps: {
  read(): Promise<{ access: string; refresh: string } | null>;
  write(tokens: { access: string; refresh: string } | null): Promise<void>;
  refreshRequest(refreshToken: string): Promise<{ access: string; refresh: string }>;
  onSessionExpired(): void;
}) {
  let inFlight: Promise<string | null> | null = null;

  async function doRefresh(): Promise<string | null> {
    const current = await deps.read();
    if (!current) return null;
    let next: { access: string; refresh: string };
    try {
      next = await deps.refreshRequest(current.refresh); // throws HttpError on a non-2xx status
    } catch (error) {
      // Only a rejected refresh token ends the session. Offline, timeout and 5xx keep it.
      if (error instanceof HttpError && (error.status === 400 || error.status === 401)) {
        await deps.write(null);
        deps.onSessionExpired(); // the session layer navigates to sign-in
      }
      return null;
    }
    // Signed out (or in as someone else) while waiting: do not bring the old session back.
    if ((await deps.read())?.refresh !== current.refresh) return null;
    await deps.write(next); // persist before anyone uses it
    return next.access;
  }

  return {
    async access() {
      return (await deps.read())?.access ?? null;
    },
    refresh(): Promise<string | null> {
      inFlight ??= doRefresh().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
```

Points to mention: rotating refresh tokens make the single flight essential, because a second refresh with the old refresh token fails and logs the user out; the write happens before callers retry; and the auth middleware should retry a request at most once after a refresh, to avoid loops when the server keeps returning 401.

### Problem 2: Replace boolean flags with a state type and reducer

This hook tracks an upload with four booleans and a progress number. Users report "Uploading 100%" stuck after an error. Redesign it.

```tsx
const [isUploading, setUploading] = useState(false);
const [isDone, setDone] = useState(false);
const [hasError, setError] = useState(false);
const [isCancelled, setCancelled] = useState(false);
const [progress, setProgress] = useState(0);
```

#### Solution

Model the states that exist and the events that move between them. The reducer ignores events that do not apply in the current state, which fixes the stuck state: a late progress event after an error can no longer flip the UI back to uploading.

```typescript
type UploadState =
  | { status: 'idle' }
  | { status: 'uploading'; progress: number; uploadId: string }
  | { status: 'done'; url: string }
  | { status: 'error'; message: string; canRetry: boolean }
  | { status: 'cancelled' };

type UploadEvent =
  | { type: 'start'; uploadId: string }
  | { type: 'progress'; uploadId: string; progress: number }
  | { type: 'succeeded'; uploadId: string; url: string }
  | { type: 'failed'; uploadId: string; message: string; canRetry: boolean }
  | { type: 'cancel' };

export function uploadReducer(state: UploadState, event: UploadEvent): UploadState {
  switch (event.type) {
    case 'start':
      return state.status === 'uploading' ? state : { status: 'uploading', progress: 0, uploadId: event.uploadId };
    case 'progress':
      // Ignore stale events from an earlier upload or after it finished.
      if (state.status !== 'uploading' || state.uploadId !== event.uploadId) return state;
      return { ...state, progress: Math.max(state.progress, event.progress) };
    case 'succeeded':
      if (state.status !== 'uploading' || state.uploadId !== event.uploadId) return state;
      return { status: 'done', url: event.url };
    case 'failed':
      if (state.status !== 'uploading' || state.uploadId !== event.uploadId) return state;
      return { status: 'error', message: event.message, canRetry: event.canRetry };
    case 'cancel':
      return state.status === 'uploading' ? { status: 'cancelled' } : state;
  }
}
```

The `uploadId` check is the important part: it is the reducer equivalent of cancelling a stale request. The hook dispatches `start` with a fresh id, wires the upload's progress callback to dispatch `progress`, and aborts the request on `cancel`. The reducer is pure and tested with a table of `(state, event) => expected` cases, including "progress after failed stays failed".

### Problem 3: Design a typed event emitter

Implement a type-safe emitter where `on('rideUpdated', fn)` infers `fn`'s payload type from an event map, `on` returns an unsubscribe function, a listener that throws does not stop the others, and emitting inside a listener is safe.

#### Solution

```typescript
type EventMap = Record<string, unknown>;

export function createEmitter<E extends EventMap>(onListenerError: (error: unknown, event: keyof E) => void = console.error) {
  const listeners: { [K in keyof E]?: Set<(payload: E[K]) => void> } = {};

  return {
    on<K extends keyof E>(event: K, fn: (payload: E[K]) => void): () => void {
      const set = (listeners[event] ??= new Set());
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },

    emit<K extends keyof E>(event: K, payload: E[K]): void {
      const set = listeners[event];
      if (!set) return;
      // Copy first: listeners that unsubscribe or subscribe during emit do not affect this round.
      for (const fn of [...set]) {
        try {
          fn(payload);
        } catch (error) {
          onListenerError(error, event); // one broken listener does not break the rest
        }
      }
    },

    clear(): void {
      for (const key of Object.keys(listeners) as Array<keyof E>) delete listeners[key];
    },
  };
}

// Usage
type AppEvents = {
  rideUpdated: { rideId: string; status: RideState['status'] };
  loggedOut: undefined;
};

const events = createEmitter<AppEvents>();
const off = events.on('rideUpdated', ({ rideId, status }) => console.log(rideId, status)); // payload is typed
events.emit('rideUpdated', { rideId: 'r1', status: 'onTrip' });
off();
```

Discussion points: iterate over a copy so mutation during emit is safe; isolate listener errors; return unsubscribe functions so effects can clean up; and in React, read emitter-driven state through a store with `useSyncExternalStore` rather than calling `setState` from raw listeners. Also call `clear()` on logout if the emitter is a module singleton.

## Recap

- In TypeScript, many patterns shrink to functions: factories return object literals, strategies are function maps, decorators are higher-order functions.
- React already implements Composite (the tree), Observer (state and `useSyncExternalStore`), Strategy (function props) and Provider (context).
- The highest-value patterns in React Native are at the boundaries: Adapter over native modules and SDKs, Facade over multi-step flows like payments.
- Module singletons are convenient but leak across sessions, tests and Fast Refresh; create once in the composition root and inject, and scope user-bound services to a session.
- `useSyncExternalStore` is the correct observer bridge for external state; `getSnapshot` must return a stable reference.
- Command gives you offline outboxes (plain data, idempotency keys, single-flight flush) and undo stacks; Redux actions are commands.
- Discriminated unions first; XState when async steps, timers, guards and cancellation interact. Provide real actors with `.provide()` so machines test without React.
- HTTP middleware is Chain of Responsibility: order matters and token refresh must be single-flight.
- Prefer hooks to HOCs; keep HOCs for wrapping from outside.
- A senior answer always includes when not to use the pattern and what it costs.
