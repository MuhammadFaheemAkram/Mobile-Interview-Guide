---
title: App Architecture, MVVM & Clean Architecture
summary: Feature-based structure, presentation, domain and data layers, hooks as view models, repositories and use cases, unidirectional data flow and where server-state libraries fit, with a complete ride-history feature built end to end and mapped to MVVM-C, VIPER, TCA and Bloc.
level: senior
tags: [architecture, mvvm, clean-architecture, view-model, repository, use-case, unidirectional-data-flow, feature-folders, tanstack-query]
checked: 2026-12-23
---

## Overview

Support receives a complaint about a cinema app: the ticket for a twelve-year-old costs 10.00 on the seat screen and in the basket, and 20.00 on the payment screen.

```ts
// SeatScreen.tsx and BasketScreen.tsx
const price = ticket.age <= 12 ? ticket.price / 2 : ticket.price;

// useCheckout.ts
const price = ticket.age < 12 ? ticket.price / 2 : ticket.price;
```

It looks like a payment bug. The developer who takes it finds three copies of one rule, and nobody can say which of them is correct. The rule "half price up to the age of 12" belongs to the business, but it lives in whichever screen needed it. Architecture decides where such a rule has its one home and who may depend on it.

React Native has no official app architecture, and neither does Apple, while Android and Flutter publish guides. Senior interviews therefore probe whether you can choose and justify a structure.

Five ideas cover almost every discussion:

1. **Feature-based structure**: folders by what the code does for the user (booking, wallet), not by technical type (components, hooks).
2. **Layers**: presentation (components and screen hooks), domain (entities, rules, use cases) and data (API clients, storage, repositories), with dependencies pointing inward.
3. **MVVM with hooks as view models**: a screen hook turns domain data into view state and exposes intents.
4. **Clean Architecture**: use cases and repository interfaces in a framework-free domain layer, implementations in the data layer, wiring in a composition root.
5. **Unidirectional data flow**: state flows down, events flow up, and changes happen in one place (a reducer, a store or a server cache), never by mutation from the view.

Most mobile app data is also **server state**, and TanStack Query or RTK Query already implement caching, de-duplication, background refetching and retries (opt-in in RTK Query). A good architecture decides **where that cache sits** in the layers instead of rebuilding it in repositories.

> [!NOTE]
> **Coming from Flutter or iOS:** a screen hook is your `@Observable` view model or your Cubit, but it is a function that React calls on every render, with state held by React rather than by an object you own. Repositories and use cases look like their Swift or Dart versions, and feature folders are like Swift packages per feature.

## How it works under the hood

### Data flow in React: the constraint every architecture works within

React's model is: **UI = f(state)**. Parents pass data down as props; children report events up through callbacks; state lives in the component (or store) that owns it; React re-renders when state changes. There is no two-way binding and no view that mutates a model directly.

```mermaid
flowchart LR
  State["State: React, store or server cache"] --> VM["Screen hook: derive view state"]
  VM --> View["Components render"]
  View -- "user intent" --> VM
  VM -- "commands" --> Domain["Use cases and repositories"]
  Domain -- "results" --> State
```

Every React Native architecture is a way of deciding **which box owns which state** and **which file each arrow lives in**. MVVM names the screen hook. Clean Architecture names the domain box and the direction of imports. Redux and other unidirectional libraries centralise the state box.

### Organising by feature, then by layer

A type-based layout spreads one feature across the whole tree:

```text
src/
  components/     RideRow.tsx, WalletBalance.tsx, Avatar.tsx ...
  hooks/          useRideHistory.ts, useWallet.ts ...
  services/       rideApi.ts, walletApi.ts ...
  screens/        RideHistoryScreen.tsx, WalletScreen.tsx ...
  utils/          everything else
```

A feature-based layout keeps a feature's code together, with layers inside the feature and a few shared packages below:

```text
src/
  app/                       composition root: providers, navigation, dependency wiring
  features/
    ride-history/
      domain/                entities, rules, repository interface, use cases
      data/                  DTOs, schemas, mappers, repository implementation
      presentation/          screen hooks (view models), screens, components
      index.ts               public API: the screen, maybe a hook or a type
    booking/
    wallet/
  shared/
    domain/                  Money, LatLng, Result types used by several features
    data/                    http client, storage adapters
    ui/                      design system primitives
```

The benefits are cohesion (a feature change touches one folder), ownership (CODEOWNERS per feature), deletability (removing an experiment removes a folder) and a natural path to monorepo packages later. The Dependency Injection & Modularisation topic covers how to enforce the boundaries with lint rules and packages.

### The three layers

| Layer | Contains | May import | Must not import |
| --- | --- | --- | --- |
| **Domain** | Entities, value types, business rules as pure functions, repository interfaces, use cases, domain errors | Other domain code, small pure libraries | React, React Native, navigation, `fetch`, storage, SDKs |
| **Data** | API clients, DTO types and validation schemas, mappers, repository implementations, caches, storage | Domain (to implement its interfaces), HTTP and storage libraries | Presentation, React components |
| **Presentation** | Screen hooks (view models), screens, components, navigation wiring, display formatting | Domain, the design system, React, React Native, query libraries | Data-layer internals such as DTOs and endpoints |

The **dependency rule** from Clean Architecture: source-code dependencies point only inward, towards the domain. The domain declares `RideHistoryRepository`; the data layer implements it; the presentation layer uses it through the domain. The app's composition root is the one place that imports everything and wires concrete implementations.

```mermaid
flowchart LR
  subgraph Presentation["Presentation"]
    Screen["RideHistoryScreen"]
    VM["useRideHistoryViewModel"]
  end
  subgraph Domain["Domain"]
    UC["rebookRide use case"]
    RepoI["RideHistoryRepository interface"]
    Ent["Ride entity and rules"]
  end
  subgraph Data["Data"]
    RepoImpl["httpRideHistoryRepository"]
    DTO["RideDto schema and mapper"]
  end
  Root["App composition root"] --> RepoImpl
  Root --> Screen
  Screen --> VM
  VM --> UC
  VM --> RepoI
  UC --> RepoI
  UC --> Ent
  RepoImpl --> RepoI
  RepoImpl --> DTO
```

### Mapping at the boundaries

Each boundary has its own model, and mapping happens at the boundary:

| Boundary | From | To | Who maps |
| --- | --- | --- | --- |
| Network to data | Raw JSON (`unknown`) | `RideDto`, validated with a zod schema | The API client |
| Data to domain | `RideDto` (snake_case, strings for dates, nullable fields) | `Ride` entity (camelCase, `Date`, explicit unions) | The repository's mapper |
| Domain to presentation | `Ride`, `Money` | `RideRowModel` with formatted strings and an accessibility label | The view model |
| Errors | Network failures (`TypeError: Network request failed` from React Native's `fetch`, a `FetchError` from Expo's), HTTP 4xx and 5xx, schema failures | `RideHistoryError` union: `offline`, `unauthorised`, `unknown` | The repository |

Validation at the network boundary matters more in TypeScript than in Swift or Kotlin. A Swift `Decodable` fails loudly if a field is missing; `await res.json() as RideDto` is a lie the compiler believes, and the crash happens later in a component. Parsing with a schema at the edge restores the guarantee.

### MVVM with hooks as view models

In MVVM, the **model** is domain data and services, the **view** renders, and the **view model** holds presentation state and logic, exposes it in a shape the view can render directly, and receives the view's intents.

In React Native, the view model is a **custom hook**:

```typescript
declare function useRideHistoryViewModel(deps: RideHistoryDeps): {
  state: RideHistoryViewState;   // what to render, already formatted
  onRefresh(): void;             // intents
  onEndReached(): void;
  onRebook(rideId: string): void;
};
```

Three differences from an iOS or Android view model matter in interviews:

| Aspect | SwiftUI `@Observable` or Android `ViewModel` | React screen hook |
| --- | --- | --- |
| Identity | An object instance that lives while the screen does | A function called on every render; state lives in React's fiber or in a store |
| Lifetime across configuration changes | Android `ViewModel` survives rotation | Not an issue: the React Native template keeps the Activity alive on rotation, so components are not recreated |
| Derived state | Computed properties or `@Published` pipelines | Computed during render (cheap) or memoised; never stored in state if derivable |
| Async work | `Task`, coroutines in `viewModelScope` | Effects, query libraries, or event handlers; cancellation via cleanup and `AbortController` |
| Testing | Instantiate the class, call methods | `renderHook`, call returned functions inside `act`, assert on returned state |

The hook pattern keeps the view dumb and the logic testable without rendering pixels, which is the whole point of MVVM.

### Where server-state libraries fit

The classic Clean Architecture diagram has a repository that fetches and caches. In a React Native app using TanStack Query, the **query cache** is the cache, and hooks such as `useQuery` live in the presentation layer. There are three workable arrangements:

| Arrangement | Shape | Good for |
| --- | --- | --- |
| **Query in the view model, repository below** | View model calls `useQuery({ queryKey, queryFn: () => repo.list() })`; repository handles HTTP, validation and mapping | Most apps: caching handled by the library, domain and data stay framework-free |
| **Query hooks as the data layer** | A `rideQueries.ts` module exports `useRideHistory()` hooks that fetch and map; no repository interface | Smaller apps and teams; less indirection, but fetching logic is tied to React |
| **Repository owns the cache** | Repository with its own in-memory or SQLite cache, view model subscribes to it | Offline-first apps where the local database is the source of truth |

The first arrangement is the usual senior recommendation: TanStack Query owns caching, retries, de-duplication and background refetch; the repository owns the backend contract; the domain owns rules; the view model maps for display. The State Management section covers TanStack Query and the offline-first case in depth.

### Navigation: who decides what comes next

On iOS you would put flows in a coordinator. In React Native, React Navigation or Expo Router owns the stack, and screens usually call `navigation.navigate`. Architecturally, the choice is who calls it:

- **The screen component calls navigation**, and the view model exposes intents and outcomes (`onBooked(rideId)` callback or a returned event). This keeps the view model free of navigation and easy to test. It is the closest thing to a coordinator: the screen (or a small flow component) translates outcomes into routes.
- **The view model calls `useNavigation()` directly.** Less code, but the hook now depends on the navigator and its route types, and tests need a navigation container or a mock.

For multi-step flows (booking: pickup, vehicle, confirm, payment), a nested stack navigator with its own typed param list acts as the flow boundary, and a flow-level context can hold the draft booking so screens do not pass large objects through route params. The Navigation section covers the mechanics.

### Unidirectional data flow and how it maps to TCA and Bloc

Unidirectional data flow means state changes only by dispatching events to a single function that produces the next state. Redux, `useReducer`, Zustand with actions, XState and Flutter's Bloc all follow it.

```mermaid
sequenceDiagram
  participant View
  participant Hook as Screen hook
  participant Reducer
  participant Effects
  View->>Hook: onRebook rideId
  Hook->>Reducer: dispatch rebookRequested
  Reducer-->>Hook: state rebooking
  Hook->>Effects: run rebook use case
  Effects-->>Hook: success with quoteId
  Hook->>Reducer: dispatch rebookSucceeded
  Reducer-->>View: new state, re-render
```

| Concept | React Native | iOS TCA | Flutter Bloc |
| --- | --- | --- | --- |
| State | Discriminated union or store slice | `@ObservableState struct State` | State class or sealed class |
| Events | Action objects | `enum Action` | Event classes |
| Transition | Reducer (pure) | `Reduce` body | `on<Event>` handler |
| Side effects | Hook effects, thunks, listener middleware, XState actors | `Effect.run` | Async handlers that `emit` |
| Dependencies | Context or parameters | `@Dependency` | Constructor injection, `RepositoryProvider` |
| Testing | Reducer tables plus hook tests | `TestStore` | `blocTest` |

### How the iOS and Flutter architectures map

| You know | React Native equivalent | Notes |
| --- | --- | --- |
| MVC (Massive View Controller) | Screen component that fetches, formats and navigates | The anti-pattern looks the same in every framework |
| MVVM (SwiftUI, UIKit + Combine) | Screen hook as view model, presentational components | Hook is a function, not an object |
| MVVM-C | MVVM plus navigation decided in the screen or a flow navigator | Coordinators are rarely needed as objects; nested navigators provide flow boundaries |
| VIPER | Hook (presenter) plus use case (interactor) plus navigation config (router) | Rare in React Native; the ceremony buys little in TypeScript |
| Clean Architecture | Domain, data and presentation layers per feature, repository interfaces in the domain | Same dependency rule |
| TCA | `useReducer` or Redux Toolkit, plus effects; XState for complex flows | TCA's composition of child reducers maps to slices or nested machines |
| Flutter Bloc or Cubit | Reducer plus effects in a hook, or a Zustand store with actions | Cubit's `emit` maps to a store setter |
| Riverpod | Context for dependencies plus TanStack Query or Jotai for state | Riverpod covers both DI and state; React splits them |
| Flutter feature-first folders | Feature folders, later workspace packages | Identical idea |

## Code examples

### A worked example: ride history with rebooking

Requirements: show the rider's past rides in a paginated list, pull to refresh, and a "Rebook" action that fetches a fresh quote for the same route and opens the confirm screen. Rides that were cancelled by the rider are not rebookable. Prices must show in the ride's currency.

#### Domain: entities, rules, ports and a use case

```typescript
// features/ride-history/domain/ride.ts
import type { Money } from '../../../shared/domain/money';
import type { LatLng } from '../../../shared/domain/geo';

export type RideStatus = 'completed' | 'cancelledByRider' | 'cancelledByDriver';

export interface Place {
  label: string;
  position: LatLng;
}

export interface Ride {
  id: string;
  pickup: Place;
  dropoff: Place;
  requestedAt: Date;
  status: RideStatus;
  fare: Money | null; // null when no charge was made
  vehicle: 'economy' | 'comfort' | 'xl';
}

// Business rule as a pure function: no React, no I/O.
export function isRebookable(ride: Ride, now: Date): boolean {
  if (ride.status === 'cancelledByRider') return false;
  const ageDays = (now.getTime() - ride.requestedAt.getTime()) / 86_400_000;
  return ageDays <= 90; // product rule: only recent routes
}
```

```typescript
// features/ride-history/domain/ports.ts: interfaces the domain needs, owned here.
import type { Ride } from './ride';

export interface RidePage {
  rides: Ride[];
  nextCursor: string | null;
}

export type RideHistoryError =
  | { kind: 'offline' }
  | { kind: 'unauthorised' }
  | { kind: 'unknown'; cause?: unknown };

export interface RideHistoryRepository {
  page(cursor: string | null, signal?: AbortSignal): Promise<RidePage>;
  byId(id: string, signal?: AbortSignal): Promise<Ride>;
}

export interface QuoteService {
  quoteFor(pickup: Ride['pickup'], dropoff: Ride['dropoff'], vehicle: Ride['vehicle']): Promise<{ quoteId: string }>;
}
```

```typescript
// features/ride-history/domain/rebookRide.ts: a use case.
import { isRebookable } from './ride';
import type { QuoteService, RideHistoryRepository } from './ports';

export type RebookResult =
  | { ok: true; quoteId: string }
  | { ok: false; reason: 'notRebookable' | 'noVehicles' | 'failed' };

export function makeRebookRide(deps: {
  rides: RideHistoryRepository;
  quotes: QuoteService;
  now: () => Date;
}) {
  return async function rebookRide(rideId: string): Promise<RebookResult> {
    try {
      // Read the latest version: the list may be stale. Inside the try, so an offline read is a result, not a throw.
      const ride = await deps.rides.byId(rideId);
      if (!isRebookable(ride, deps.now())) return { ok: false, reason: 'notRebookable' };
      const { quoteId } = await deps.quotes.quoteFor(ride.pickup, ride.dropoff, ride.vehicle);
      return { ok: true, quoteId };
    } catch (error) {
      if (error instanceof Error && error.name === 'NoVehiclesError') return { ok: false, reason: 'noVehicles' };
      return { ok: false, reason: 'failed' };
    }
  };
}
export type RebookRide = ReturnType<typeof makeRebookRide>;
```

A use case earns its place here because it **orchestrates two repositories and applies a rule**. A use case that only calls `repo.page(cursor)` would be ceremony; the view model can call the repository directly.

#### Data: schema, mapper and repository implementation

```typescript
// features/ride-history/data/rideDto.ts
import { z } from 'zod';

export const RideDtoSchema = z.object({
  id: z.string(),
  pickup: z.object({ label: z.string(), lat: z.number(), lng: z.number() }),
  dropoff: z.object({ label: z.string(), lat: z.number(), lng: z.number() }),
  requested_at: z.iso.datetime({ offset: true }), // a bad date fails here, not later in the formatter
  status: z.enum(['completed', 'rider_cancelled', 'driver_cancelled']),
  fare: z.object({ amount_minor: z.number().int(), currency: z.string().length(3) }).nullable(),
  vehicle_class: z.enum(['economy', 'comfort', 'xl']),
});
export type RideDto = z.infer<typeof RideDtoSchema>;

export const RidePageDtoSchema = z.object({
  items: z.array(RideDtoSchema),
  next_cursor: z.string().nullable(),
});
```

```typescript
// features/ride-history/data/mapRide.ts
import type { Ride, RideStatus } from '../domain/ride';
import type { RideDto } from './rideDto';

const statusMap: Record<RideDto['status'], RideStatus> = {
  completed: 'completed',
  rider_cancelled: 'cancelledByRider',
  driver_cancelled: 'cancelledByDriver',
};

export function mapRide(dto: RideDto): Ride {
  return {
    id: dto.id,
    pickup: { label: dto.pickup.label, position: { lat: dto.pickup.lat, lng: dto.pickup.lng } },
    dropoff: { label: dto.dropoff.label, position: { lat: dto.dropoff.lat, lng: dto.dropoff.lng } },
    requestedAt: new Date(dto.requested_at),
    status: statusMap[dto.status],
    fare: dto.fare ? { minor: dto.fare.amount_minor, currency: dto.fare.currency } : null,
    vehicle: dto.vehicle_class,
  };
}
```

```typescript
// features/ride-history/data/httpRideHistoryRepository.ts
import { HttpError, NetworkError, type Http } from '../../../shared/data/http';
import type { RideHistoryError, RideHistoryRepository } from '../domain/ports';
import { RideDtoSchema, RidePageDtoSchema } from './rideDto';
import { mapRide } from './mapRide';

// Translate transport errors into domain errors at the boundary.
function toDomainError(error: unknown): RideHistoryError {
  if (error instanceof HttpError && error.status === 401) return { kind: 'unauthorised' };
  // Our client wraps a failed fetch in NetworkError: React Native's fetch rejects with a TypeError, Expo's with a FetchError.
  if (error instanceof NetworkError) return { kind: 'offline' };
  return { kind: 'unknown', cause: error };
}

export function createHttpRideHistoryRepository(http: Http): RideHistoryRepository {
  return {
    async page(cursor, signal) {
      try {
        const raw = await http.get<unknown>(`/v2/rides/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { signal });
        const dto = RidePageDtoSchema.parse(raw); // throws if the contract is broken
        return { rides: dto.items.map(mapRide), nextCursor: dto.next_cursor };
      } catch (error) {
        if (signal?.aborted) throw error; // a cancelled request is not a domain error
        throw toDomainError(error);
      }
    },
    async byId(id, signal) {
      try {
        return mapRide(RideDtoSchema.parse(await http.get<unknown>(`/v2/rides/${encodeURIComponent(id)}`, { signal })));
      } catch (error) {
        if (signal?.aborted) throw error;
        throw toDomainError(error);
      }
    },
  };
}
```

> [!TIP]
> When a schema check fails in production, report it to your error tracker with the schema path and the app version, then decide whether to fail the whole page or drop the bad item. For lists, `safeParse` per item and skipping invalid rows usually beats an empty screen.

#### Presentation: the view model hook

The view model uses TanStack Query for caching and pagination, the repository for data, and the use case for rebooking. It maps domain objects to **row models** that the view renders without further logic.

```typescript
// features/ride-history/presentation/useRideHistoryViewModel.ts
import { useCallback, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { isRebookable, type Ride } from '../domain/ride';
import type { RideHistoryError, RideHistoryRepository } from '../domain/ports';
import type { RebookResult, RebookRide } from '../domain/rebookRide';
import { formatMoney } from '../../../shared/ui/formatMoney';

export interface RideRowModel {
  id: string;
  title: string;          // "DHA Phase 5 to Gulberg"
  subtitle: string;       // "12 Dec, 18:40 · comfort"
  fareLabel: string;      // "Rs 1,250" or "No charge"
  canRebook: boolean;
  accessibilityLabel: string;
}

export type RideHistoryViewState =
  | { kind: 'loading' }
  | { kind: 'empty' }
  | { kind: 'error'; message: string; canRetry: boolean }
  | { kind: 'list'; rows: RideRowModel[]; loadingMore: boolean; refreshing: boolean };

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function toRow(ride: Ride, now: Date): RideRowModel {
  const title = `${ride.pickup.label} to ${ride.dropoff.label}`;
  const fareLabel = ride.fare ? formatMoney(ride.fare.minor, ride.fare.currency) : 'No charge';
  const subtitle = `${dateFormat.format(ride.requestedAt)} · ${ride.vehicle}`;
  return {
    id: ride.id,
    title,
    subtitle,
    fareLabel,
    canRebook: isRebookable(ride, now),
    accessibilityLabel: `${title}, ${subtitle}, ${fareLabel}`,
  };
}

function messageFor(error: RideHistoryError): { message: string; canRetry: boolean } {
  switch (error.kind) {
    case 'offline':
      return { message: 'You are offline. Check your connection and try again.', canRetry: true };
    case 'unauthorised':
      return { message: 'Please sign in again.', canRetry: false };
    case 'unknown':
      return { message: 'Something went wrong.', canRetry: true };
  }
}

const rebookMessages = {
  notRebookable: 'This ride cannot be rebooked.',
  noVehicles: 'No vehicles available right now.',
  failed: 'Could not get a price. Please try again.',
} satisfies Record<Extract<RebookResult, { ok: false }>['reason'], string>;

export function useRideHistoryViewModel(deps: {
  repository: RideHistoryRepository;
  rebookRide: RebookRide;
  now: () => Date;
  onQuoteReady: (quoteId: string) => void;   // navigation is the caller's decision
  onRebookFailed: (message: string) => void; // toast is the caller's decision
}) {
  const { repository, rebookRide, now, onQuoteReady, onRebookFailed } = deps;
  const [rebookingId, setRebookingId] = useState<string | null>(null);
  const rebookInFlight = useRef(false);

  // Destructured: the query result object is new on every render, its functions are stable.
  const {
    data, error, isPending, isFetching, isFetchingNextPage, isRefetching, hasNextPage, fetchNextPage, refetch,
  } = useInfiniteQuery({
    queryKey: ['rides', 'history'],
    queryFn: ({ pageParam, signal }) => repository.page(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 60_000,
  });

  // Derived state: computed from the cache, never stored separately.
  const state: RideHistoryViewState = useMemo(() => {
    if (isPending) return { kind: 'loading' };
    // Full-screen error only when there is nothing to show: a failed refresh keeps the rows.
    if (!data) return { kind: 'error', ...messageFor(error as unknown as RideHistoryError) };
    const current = now();
    const rows = data.pages.flatMap((p) => p.rides).map((r) => toRow(r, current));
    if (rows.length === 0) return { kind: 'empty' };
    return { kind: 'list', rows, loadingMore: isFetchingNextPage, refreshing: isRefetching };
  }, [isPending, error, data, isFetchingNextPage, isRefetching, now]);

  const onEndReached = useCallback(() => {
    if (hasNextPage && !isFetching) void fetchNextPage(); // never cancel a fetch already running
  }, [hasNextPage, isFetching, fetchNextPage]);

  const onRefresh = useCallback(() => {
    void refetch();
  }, [refetch]);

  const onRebook = useCallback(
    async (rideId: string) => {
      if (rebookInFlight.current) return; // ignore double taps: a ref updates at once, state only after a render
      rebookInFlight.current = true;
      setRebookingId(rideId);
      try {
        const result = await rebookRide(rideId);
        if (result.ok) onQuoteReady(result.quoteId);
        else onRebookFailed(rebookMessages[result.reason]);
      } finally {
        rebookInFlight.current = false;
        setRebookingId(null);
      }
    },
    [rebookRide, onQuoteReady, onRebookFailed],
  );

  return { state, rebookingId, onEndReached, onRefresh, onRebook };
}
```

If the project uses the React Compiler, most of the `useMemo` and `useCallback` calls can go; the structure stays the same. The topic on memoisation and the React Compiler covers when manual memoisation is still needed.

#### Presentation: the view and the screen

```tsx
// features/ride-history/presentation/RideHistoryView.tsx: no logic, only rendering.
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import type { RideHistoryViewState, RideRowModel } from './useRideHistoryViewModel';

type Props = {
  state: RideHistoryViewState;
  rebookingId: string | null;
  onRefresh: () => void;
  onEndReached: () => void;
  onRebook: (id: string) => void;
};

export function RideHistoryView({ state, rebookingId, onRefresh, onEndReached, onRebook }: Props) {
  switch (state.kind) {
    case 'loading':
      return <ActivityIndicator style={{ marginTop: 32 }} />;
    case 'empty':
      return <Text style={{ padding: 24 }}>No rides yet.</Text>;
    case 'error':
      return (
        <View style={{ padding: 24, gap: 12 }}>
          <Text role="alert">{state.message}</Text>
          {state.canRetry ? <Pressable role="button" onPress={onRefresh}><Text>Try again</Text></Pressable> : null}
        </View>
      );
    case 'list':
      return (
        <FlatList
          data={state.rows}
          keyExtractor={(row) => row.id}
          renderItem={({ item }) => (
            <RideRow row={item} busy={rebookingId === item.id} onRebook={onRebook} />
          )}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.5}
          refreshControl={<RefreshControl refreshing={state.refreshing} onRefresh={onRefresh} />}
          ListFooterComponent={state.loadingMore ? <ActivityIndicator /> : undefined}
        />
      );
  }
}

function RideRow({ row, busy, onRebook }: { row: RideRowModel; busy: boolean; onRebook: (id: string) => void }) {
  return (
    <View style={{ padding: 16, gap: 4 }}>
      {/* Group the texts into one screen-reader stop, but keep the button separately focusable. */}
      <View accessible aria-label={row.accessibilityLabel}>
        <Text>{row.title}</Text>
        <Text>{row.subtitle}</Text>
        <Text>{row.fareLabel}</Text>
      </View>
      {row.canRebook ? (
        <Pressable role="button" aria-label={`Rebook ${row.title}`} aria-busy={busy} disabled={busy} onPress={() => onRebook(row.id)}>
          <Text>{busy ? 'Getting a price...' : 'Rebook'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
```

```tsx
// features/ride-history/presentation/RideHistoryScreen.tsx: glue only.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useDependencies } from '../../../app/AppDependencies';
import { useToast } from '../../../shared/ui/toast';
import { useRideHistoryViewModel } from './useRideHistoryViewModel';
import { RideHistoryView } from './RideHistoryView';

type Props = NativeStackScreenProps<RootStackParamList, 'RideHistory'>;

export function RideHistoryScreen({ navigation }: Props) {
  const { rideHistoryRepository, rebookRide, now } = useDependencies();
  const toast = useToast();

  const vm = useRideHistoryViewModel({
    repository: rideHistoryRepository,
    rebookRide,
    now,
    onQuoteReady: (quoteId) => {
      // The user may have left while the quote was loading.
      if (navigation.isFocused()) navigation.navigate('ConfirmRide', { quoteId });
    },
    onRebookFailed: toast.show,
  });

  return <RideHistoryView {...vm} />;
}
```

The screen is the only file in the feature that knows about navigation and the toast system. That is the React Native equivalent of a coordinator's job, done with a callback.

#### Composition root

```typescript
// app/createDependencies.ts
import { createHttp } from '../shared/data/http';
import { createHttpRideHistoryRepository } from '../features/ride-history/data/httpRideHistoryRepository';
import { makeRebookRide } from '../features/ride-history/domain/rebookRide';
import { createHttpQuoteService } from '../features/booking/data/httpQuoteService';

export function createDependencies(config: { apiBaseUrl: string; getToken: () => Promise<string | null> }) {
  const http = createHttp({ baseUrl: config.apiBaseUrl, getToken: config.getToken });
  const rideHistoryRepository = createHttpRideHistoryRepository(http);
  const quotes = createHttpQuoteService(http);
  const now = () => new Date();

  return {
    rideHistoryRepository,
    rebookRide: makeRebookRide({ rides: rideHistoryRepository, quotes, now }),
    now,
  };
}
export type AppDependencies = ReturnType<typeof createDependencies>;
```

#### Tests at each layer

```typescript
// domain/__tests__/rebookRide.test.ts: pure and fast, no React.
import { makeRebookRide } from '../rebookRide';
import { aRide } from '../../../../test/builders/rideBuilder';

const now = () => new Date('2026-12-19T10:00:00Z');

it('refuses rides cancelled by the rider', async () => {
  const rebook = makeRebookRide({
    rides: { byId: async () => aRide({ status: 'cancelledByRider' }), page: jest.fn() },
    quotes: { quoteFor: jest.fn() },
    now,
  });
  await expect(rebook('r1')).resolves.toEqual({ ok: false, reason: 'notRebookable' });
});

it('returns a fresh quote for a recent completed ride', async () => {
  const quoteFor = jest.fn().mockResolvedValue({ quoteId: 'q9' });
  const rebook = makeRebookRide({
    rides: { byId: async () => aRide({ status: 'completed', requestedAt: new Date('2026-12-10T10:00:00Z') }), page: jest.fn() },
    quotes: { quoteFor },
    now,
  });
  await expect(rebook('r1')).resolves.toEqual({ ok: true, quoteId: 'q9' });
  expect(quoteFor).toHaveBeenCalledTimes(1);
});
```

```tsx
// presentation/__tests__/useRideHistoryViewModel.test.tsx
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useRideHistoryViewModel } from '../useRideHistoryViewModel';
import { aRide } from '../../../../test/builders/rideBuilder';

function createWrapper() {
  // A fresh client per test, with retries off so errors surface immediately.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

it('maps rides to rows and navigates when a rebook succeeds', async () => {
  const onQuoteReady = jest.fn();
  const deps = {
    repository: { page: async () => ({ rides: [aRide({ id: 'r1' })], nextCursor: null }), byId: jest.fn() },
    rebookRide: jest.fn().mockResolvedValue({ ok: true, quoteId: 'q1' }),
    now: () => new Date('2026-12-19T10:00:00Z'),
    onQuoteReady,
    onRebookFailed: jest.fn(),
  };

  const { result } = await renderHook(() => useRideHistoryViewModel(deps), { wrapper: createWrapper() });

  await waitFor(() => expect(result.current.state.kind).toBe('list'));
  await act(() => result.current.onRebook('r1'));

  expect(onQuoteReady).toHaveBeenCalledWith('q1');
});
```

The view gets a few Storybook stories (loading, empty, error, list, rebooking) and one React Native Testing Library test for the error retry path. That covers the feature without an end-to-end test for every branch.

### The architecture ladder: how much structure to use

Not every feature needs all of the above. A senior answer scales structure with risk and size:

| Level | Shape | When |
| --- | --- | --- |
| 1. Screen with a query hook | `useQuery` with an inline `fetch` and mapping inside the screen file | Prototypes, internal tools, a static settings screen |
| 2. Screen hook plus API module | View model hook, presentational component, API module with schema and mapper | The default for most features |
| 3. Plus domain rules and ports | Pure rule functions, repository interface owned by the feature, injected implementation | Features with business rules, several data sources, or heavy testing needs |
| 4. Plus use cases and a reducer or machine | Use cases orchestrating repositories, explicit state machine for the flow | Payments, booking, onboarding, offline sync |

The same codebase can, and should, use different levels for different features. Consistency should come from the **shape** (feature folder, public `index.ts`, view model naming), not from forcing level 4 everywhere.

## Pitfalls and interview traps

> [!TRAP]
> "Clean Architecture means every feature has entities, DTOs, mappers, repositories, use cases, view models and views." That is a maximum, not a template. A use case that forwards one call, or a domain entity identical to its DTO with no rules, adds files and indirection without isolating any change. Add a layer when there is a rule, an orchestration or a volatile dependency to isolate.

> [!TRAP]
> "The view model should own all state." Server data already lives in the query cache; copying it into `useState` creates two sources of truth that drift (the classic "list shows old data after a mutation"). Derive view state from the cache during render, and keep only genuinely local UI state (selection, which row is rebooking, form drafts) in the hook.

> [!TRAP]
> "TypeScript types on the API response are enough." `await res.json() as RideDto` is an unchecked cast. A renamed field becomes `undefined` deep in a component. Validate at the boundary with a schema and map to domain types, so contract breaks fail in one place with a useful error.

> [!WARNING]
> Putting `useNavigation()` and toast calls inside view models couples them to the navigator's types and to UI services, and makes every hook test need a navigation container. Pass outcomes out as callbacks, or return events, and let the screen decide where to go.

> [!TRAP]
> "MVVM in React means a class with observable properties." You can do that with MobX, and some teams do, but idiomatic MVVM in React is a hook returning state and intents. Mixing a class-based view model with hooks inside it, or creating a new class instance on every render, causes lost state and stale subscriptions.

> [!WARNING]
> Domain code that imports React Native (`Platform`, `Dimensions`) or a date library tied to the device locale is no longer pure. It will behave differently in Jest and on device, and it cannot be shared with a web or backend package. Keep platform and locale concerns in presentation or behind ports.

> [!TRAP]
> "A global Redux store is our architecture." A state container is one piece of an architecture. It says where shared client state lives; it does not say where business rules, the backend contract, or navigation decisions live. Many "Redux-everything" apps have their rules scattered across thunks, selectors and components.

## Interview questions

### Q1. React Native has no official architecture. How do you structure a new production app?

I start with **feature folders**: `features/booking`, `features/wallet`, `features/ride-history`, each with a public `index.ts`, plus an `app` folder for the composition root and navigation, and a few shared packages for the design system, HTTP and domain primitives like `Money`. Inside a feature I use three layers when the feature warrants them: domain (entities, pure rules, repository interfaces, use cases), data (API client, schemas, mappers, repository implementations) and presentation (screen hooks as view models, presentational components, screens).

For state, I separate server state (TanStack Query or RTK Query), shared client state (a small store such as Zustand), and local UI state (component state). For navigation, screens translate view-model outcomes into routes, and multi-step flows get their own nested navigator. Dependencies are created in one composition root and supplied through context.

Then I scale structure per feature: a settings screen can be a screen hook plus an API call; payments gets rules, use cases and an explicit state machine. I write the conventions down with one reference feature so the team copies a real example rather than a diagram.

### Q2. What is a view model in React Native, and how does it differ from a SwiftUI or Android view model?

It is a custom hook that a screen calls: it gathers data from the query cache, stores and services, derives a **view state** shaped for rendering (formatted strings, flags like `canRebook`, accessibility labels), and returns **intents** such as `onRefresh` and `onRebook`. The component renders that state and wires intents to gestures.

The difference is identity. A SwiftUI `@Observable` class or an Android `ViewModel` is an object that lives while the screen lives, holds state in properties, and survives (on Android) configuration changes. A hook is a function React calls on every render; its state lives in React (in the component's fiber) or in external stores, and derived values are recomputed per render or memoised. So I never store derivable data in hook state, I clean up async work in effect cleanups or through the query library's cancellation, and I test it with `renderHook` rather than by instantiating a class. React Native also does not recreate components on rotation (the template's Activity handles that configuration change itself), so the Android-specific reason for a long-lived view model does not apply.

### Q3. Explain the dependency rule in Clean Architecture and how you apply it in TypeScript.

The dependency rule says source dependencies point inward, towards the domain. The domain knows nothing about React, React Native, HTTP or storage. In TypeScript that means: domain files import only other domain files and small pure libraries; the domain **declares** the interfaces it needs, such as `RideHistoryRepository`; the data layer imports those interfaces and implements them; presentation imports the domain to call use cases and read entities; and only the composition root imports the data layer to wire concrete implementations.

Because TypeScript lets any file import any other by path, I enforce it with lint rules on import paths per layer (the Dependency Injection & Modularisation topic shows how), and in larger codebases by making domain and data separate workspace packages with explicit dependencies. The practical test: can I run the domain's unit tests with nothing but Jest, and could I move the domain package into a Node service unchanged?

### Q4. When does a use case earn its place, and when is it ceremony?

A use case earns its place when it **orchestrates** several repositories or services, **applies a business rule** that more than one screen needs, or **defines a transaction boundary** (for example "rebook": load the latest ride, check the rule, request a quote). It is also useful when the same operation runs from different triggers, such as a screen, a push notification handler and a background task.

It is ceremony when it forwards a single repository call with no logic (`getRides = (cursor) => repo.page(cursor)`). Then the view model can call the repository directly. I explain this explicitly in reviews, because teams that adopt Clean Architecture often create a use case per endpoint and end up with hundreds of one-line files that make navigation through the code harder without isolating any change.

### Q5. Where do TanStack Query or RTK Query fit in a layered architecture?

They are a **server-state cache**, and that cache belongs at the presentation edge, because its hooks are React hooks. My default arrangement: the view model calls `useQuery` or `useInfiniteQuery`, with a query function that calls a repository; the repository owns the backend contract, validation, mapping to domain types and error translation; the domain stays framework-free. The library then handles caching, de-duplication, retries, pagination, and background refetch on focus and reconnect (once `focusManager` and `onlineManager` are wired to `AppState` and a network library), which are things I would otherwise build badly inside repositories.

Two variations are legitimate. In smaller apps, query hooks can be the data layer directly (`useRideHistory()` hooks in a `queries.ts` file), trading purity for less indirection. In offline-first apps, the local database is the source of truth and the repository owns synchronisation; the UI observes the database rather than the network, and the query library becomes optional. The senior point is to choose one arrangement per app and not mix them per screen.

### Q6. Why validate API responses at runtime in a TypeScript app?

Because TypeScript types disappear at runtime. `res.json()` returns `any`, and a cast to `RideDto` is a promise the compiler cannot check. When the backend renames a field, ships a null where there was a string, or a proxy returns an HTML error page, the app fails later, in a component, with an unhelpful `Cannot read property 'amount_minor' of undefined`. A schema such as zod at the boundary turns that into a single, early, descriptive error that can be reported with the endpoint and app version.

It also gives me the right place for decisions: for a list, I can `safeParse` each item and skip invalid ones rather than failing the page. For critical flows such as payments, I fail closed. And `z.infer` keeps the DTO type in sync with the schema, so there is one definition. The cost is some CPU on large payloads; on very hot endpoints I validate in development and sample in production.

### Q7. How do you handle navigation in MVVM without making the view model depend on React Navigation?

The view model reports **outcomes**, and the screen maps outcomes to routes. Concretely, the hook takes callbacks such as `onQuoteReady(quoteId)` and `onSignedOut()`, or returns an event the screen reacts to. The screen component, which already receives `navigation` as a prop, implements those callbacks with `navigation.navigate('ConfirmRide', { quoteId })`.

That gives the same separation a coordinator gives on iOS: the view model is testable without a navigation container, the same hook can be used in a different flow with different destinations, and the flow is visible in screen files and navigator configuration. For a multi-step flow I add a nested stack navigator with its own typed param list and, if screens share a draft (a booking being built), a flow-level context or store, so large objects do not travel through route params. Directly calling `useNavigation()` inside a hook is acceptable in small apps, but it couples the hook to route types and makes tests heavier.

### Q8. What is wrong with this view model?

```tsx
export function useWalletViewModel() {
  const [balance, setBalance] = useState<number | null>(null);
  const { data } = useQuery({ queryKey: ['wallet'], queryFn: fetchWallet });

  useEffect(() => {
    if (data) setBalance(data.balance_minor / 100);
  }, [data]);

  const topUp = async (amount: number) => {
    await api.post('/wallet/top-up', { amount });
    setBalance((b) => (b ?? 0) + amount);
  };

  return { balance, topUp };
}
```

It creates two sources of truth. The query cache holds the wallet, and the hook copies a derived value into `useState` through an effect. That costs an extra render on every fetch, and after `topUp` the local balance and the cache disagree. When the query refetches (on focus or reconnect), the effect overwrites the locally added amount, which might be right or wrong depending on timing. The hook also knows the DTO shape (`balance_minor`), divides by 100 (wrong for currencies with zero or three decimals), calls an `api` module directly, and has no error or pending state.

The fix is to derive the balance during render from the query data mapped through a repository, run the top-up as a mutation that sends an idempotency key and invalidates `['wallet']` on success (the server computes a balance, so I would not guess it optimistically, and a timeout means "pending", not "failed"), format with the currency-aware money formatter, and expose a view state union with loading and error cases.

### Q9. How does unidirectional data flow in React Native compare with TCA on iOS and Bloc on Flutter?

They are the same architecture with different syntax. State is a value; events (actions) describe what happened; a pure function produces the next state; side effects run outside the pure function and feed results back as new events. In React Native that is `useReducer` or a Redux Toolkit slice with thunks or listener middleware, or a Zustand store with actions, or an XState machine for complex flows. In TCA it is a `Reducer` with `Action` and `Effect`. In Bloc it is events handled in `on<Event>` with `emit`.

The differences are in ergonomics. TCA gives structured composition of child features and exhaustive test stores; Redux Toolkit gives DevTools time travel and a huge ecosystem; Bloc gives stream-based state and `blocTest`. React additionally re-renders on state change by identity, so selectors and memoisation matter more than in TCA's observation tracking. When I explain the React Native version to an iOS or Flutter team, I map those words one to one and point out that in React Native server state usually lives in a query cache rather than inside the reducer.

### Q10. Feature-based or layer-based folders? Justify your choice.

Feature-based at the top level, layer-based inside each feature. A change in product terms ("add rebooking to ride history") should touch one folder owned by one team. With top-level `components/`, `hooks/`, `services/` and `screens/`, the same change touches four folders, nobody owns any of them, and deleting a feature means hunting for files.

Inside a feature, `domain`, `data` and `presentation` folders make the dependency rule visible and lintable. Shared code lives in a small number of explicit packages: the design system, HTTP and storage adapters, and domain primitives. The rule for shared code is that it must be stable and have an owner; if it changes in every pull request, it probably contains feature logic that should move back into a feature. Feature folders also make the step to monorepo packages mechanical when the team grows.

### Q11. How do you map errors across layers?

Each layer speaks its own error language. The transport layer produces a network error (a `TypeError` from React Native's `fetch`, a `FetchError` from Expo's, so I wrap both in one `NetworkError`), `HttpError` with a status for HTTP errors, an abort for cancellations and schema errors for contract breaks. The repository translates those into a **domain error union**, for example `{ kind: 'offline' } | { kind: 'unauthorised' } | { kind: 'notFound' } | { kind: 'unknown'; cause }`. The view model maps domain errors to **user-facing messages** and recovery affordances: "You are offline, pull to retry", or a sign-in prompt.

That way a view model never switches on HTTP status codes, a change from REST to GraphQL changes only the repository, and analytics can count error kinds consistently. Cancellation is special: an aborted request is not an error to show, so I check `signal.aborted` at the boundary and do not translate it. Unexpected errors keep their `cause` so the error tracker still gets a stack trace.

### Q12. What does this render after the user taps Rebook twice quickly, and how would you fix it?

```tsx
const [busy, setBusy] = useState(false);
const onRebook = async (id: string) => {
  if (busy) return;
  setBusy(true);
  await rebook(id);
  setBusy(false);
};
```

Both taps can start a rebook. `busy` is a snapshot from the render the handler was created in; the second tap can arrive before React has re-rendered with `busy === true`, so its handler still sees `false`. The user can get two quote requests and two navigations to the confirm screen. If `rebook` throws, `busy` is never reset because there is no `finally`.

Fixes: disable the button as soon as possible (the re-render will disable it, but taps can race it), and guard with a ref that updates synchronously, `if (inFlight.current) return; inFlight.current = true;`, resetting it in `finally`. With TanStack Query, use a mutation and check `isPending`, still guarded by a ref or the mutation's own state for the race. On the server side, the quote endpoint should be idempotent for the same ride within a short window, because client guards are never perfect.

### Q13. How would you introduce Clean Architecture into an existing React Native app with 200 screens and no layering?

Incrementally, feature by feature, starting where change is frequent and bugs are costly. First, agree on the target shape with one reference feature built end to end and documented. Second, add the boundary pieces that pay off everywhere immediately: a typed HTTP client with middleware, schema validation and mapping for the most-used endpoints, and a composition root with a dependencies context. Third, when a team touches a feature for product work, it moves that feature towards the target: extract pure rules, then the repository, then the view model. No big-bang rewrite.

I would add lint rules in warning mode first (for example "domain must not import react-native"), then flip them to errors per folder as features migrate. And I would measure: test time, crash-free sessions on migrated features, and lead time for changes, so the investment is visible. A rewrite of 200 screens has no user value; a path that makes every touched feature better does.

### Q14. Senior question: when is Clean Architecture the wrong choice for a React Native app?

When the app is mostly a thin client over well-designed APIs with few business rules, a small team, and a short horizon, such as a marketing app, an MVP, or an internal tool. The layers would mostly forward calls, and the indirection slows down a small team more than it protects it.

It is also wrong as a **uniform** rule in a large app: forcing every settings toggle through entity, repository, use case and view model creates hundreds of files with no logic. And it is the wrong first investment if the real problems are elsewhere: if the app suffers from slow lists, flaky releases or an untyped API, fix those first. My answer is to use the architecture ladder: a screen hook plus an API module by default, domain rules and ports where there is real logic or volatility, and full use cases plus state machines for the critical flows such as booking and payments.

### Q15. How do you share business logic between a React Native app and a web app or backend?

Keep it in a framework-free domain package: entities, value types, pure rules, validation schemas and use cases written against interfaces. That package imports no React, no React Native and no platform APIs, and is published or linked as a workspace package. The React Native app and a React web app each provide their own data and presentation layers; a Node backend can even reuse validation schemas and pricing rules.

The traps are platform leaks: `Platform.OS` checks, device-locale formatting inside rules, a date library that behaves differently on Hermes, or a dependency on `Buffer` or Node built-ins. I enforce purity with a lint rule and by running the domain tests in a plain Node environment in CI. Formatting stays in each app's presentation layer because it is a UI concern, and the domain works in minor units and ISO dates.

### Q16. What would you put in the view state type, and why use a discriminated union?

Everything the view needs and nothing it has to compute: the screen's mode (loading, empty, error, content), already-formatted strings, booleans for affordances (`canRebook`, `refreshing`, `loadingMore`), and accessibility labels. A discriminated union on `kind` makes each mode carry only its own data, so the view cannot render a list and an error at the same time, and TypeScript narrows inside each branch of the `switch`.

It also makes the view trivial to test and to put in Storybook: each story is a literal value of the union. And it documents the screen's behaviour for the next engineer: reading the type tells you every state the screen can be in. Compared with a bag of optional fields and booleans (`isLoading`, `error?`, `data?`), it removes impossible combinations, which is where many UI bugs come from.

### Q17. Senior question: how do you keep an architecture consistent across ten feature teams?

With defaults, examples and automation more than with documents. One reference feature that shows the target shape end to end, including tests. Generators or templates that scaffold a new feature with the right folders, a public `index.ts`, a view model hook and a test file. Lint rules for layer and feature boundaries, so violations fail in CI rather than in review. A short architecture decision log so people know why the rules exist and how to propose a change.

Then a light governance loop: an architecture guild or rotation that reviews cross-cutting changes, a regular look at the dependency graph for new cycles, and metrics such as test duration and the number of boundary violations. I also leave room for justified exceptions and record them, because a rule that cannot bend gets bypassed silently.

### Q18. How does this architecture change for an offline-first app?

The source of truth moves from the server to a local database. Repositories read from and write to SQLite (through expo-sqlite, op-sqlite or WatermelonDB, for example), and the UI observes local queries, so screens work identically offline. Writes go into the database and into an outbox of commands that a sync engine sends when connectivity returns, with idempotency keys and a conflict policy. A sync service pulls changes since a cursor and applies them in transactions.

The layers stay the same, but responsibilities shift: the data layer grows a sync engine and migrations; the domain gains explicit conflict rules (last write wins, merge per field, or server wins for money); the view model shows sync status ("saved on this device") rather than spinners; and the query library becomes optional or is used only for non-critical online data. The Databases & Offline-First Sync topic covers the mechanics.

## Problem solving

### Problem 1: Refactor a screen into MVVM

Refactor this screen so that the view is presentational, the logic is in a testable hook, and the backend shape does not leak. Keep the happy path the same, and fix the failure cases it ignores.

```tsx
export function PromoScreen() {
  const [code, setCode] = useState('');
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const navigation = useNavigation<any>();

  const apply = async () => {
    setLoading(true);
    const res = await fetch(`https://api.example.com/promos/${code.trim().toUpperCase()}`);
    const json = await res.json();
    setLoading(false);
    if (json.valid) {
      setResult(json);
      setTimeout(() => navigation.goBack(), 1500);
    } else {
      setResult({ error: json.reason === 'EXPIRED' ? 'This code has expired' : 'Invalid code' });
    }
  };

  return (
    <View>
      <TextInput value={code} onChangeText={setCode} autoCapitalize="characters" />
      <Button title={loading ? 'Checking...' : 'Apply'} onPress={apply} disabled={loading || code.length < 4} />
      {result?.error ? <Text>{result.error}</Text> : null}
      {result?.discount_pct ? <Text>{`${result.discount_pct}% off your next ride`}</Text> : null}
    </View>
  );
}
```

#### Solution

Split into a port with a domain result, a hook with a union state and intents, and a view. The delay before going back becomes an effect with cleanup, so it cannot fire after unmount. A failed request gets its own state, where the original stayed on "Checking..." for ever.

```typescript
// domain
export type PromoCheck =
  | { valid: true; discountPercent: number }
  | { valid: false; reason: 'expired' | 'invalid' };

export interface PromoService {
  check(code: string, signal?: AbortSignal): Promise<PromoCheck>;
}

export const normalisePromo = (raw: string) => raw.trim().toUpperCase();
export const isPlausiblePromo = (code: string) => code.length >= 4; // same rule as before; the server decides the rest
```

```typescript
// presentation/usePromoViewModel.ts
import { useEffect, useRef, useState } from 'react';
import { isPlausiblePromo, normalisePromo, type PromoService } from '../domain/promo';

type PromoState =
  | { kind: 'editing' }
  | { kind: 'checking' }
  | { kind: 'applied'; message: string }
  | { kind: 'rejected'; message: string }
  | { kind: 'failed'; message: string };

export function usePromoViewModel(deps: { promos: PromoService; onDone: () => void; doneDelayMs?: number }) {
  const { promos, onDone, doneDelayMs = 1500 } = deps;
  const [code, setCode] = useState('');
  const [state, setState] = useState<PromoState>({ kind: 'editing' });
  const inFlight = useRef<AbortController | null>(null);

  const normalised = normalisePromo(code);
  const canApply = isPlausiblePromo(normalised) && state.kind !== 'checking';

  async function apply() {
    if (!canApply) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ kind: 'checking' });
    try {
      const result = await promos.check(normalised, controller.signal);
      if (controller.signal.aborted) return;
      setState(
        result.valid
          ? { kind: 'applied', message: `${result.discountPercent}% off your next ride` }
          : { kind: 'rejected', message: result.reason === 'expired' ? 'This code has expired' : 'Invalid code' },
      );
    } catch {
      if (!controller.signal.aborted) setState({ kind: 'failed', message: 'Could not check the code. Try again.' });
    }
  }

  // Leave the screen shortly after success; cancel the timer if the user leaves first.
  useEffect(() => {
    if (state.kind !== 'applied') return;
    const timer = setTimeout(onDone, doneDelayMs);
    return () => clearTimeout(timer);
  }, [state.kind, onDone, doneDelayMs]);

  // Abort any request when the screen unmounts.
  useEffect(() => () => inFlight.current?.abort(), []);

  return {
    code,
    onChangeCode: (text: string) => {
      setCode(text);
      inFlight.current?.abort(); // an answer for the old code must not show next to the new one
      if (state.kind !== 'applied') setState({ kind: 'editing' }); // clear old messages on edit
    },
    canApply,
    state,
    apply,
  };
}
```

```tsx
// presentation/PromoScreen.tsx
export function PromoScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Promo'>) {
  const { promos } = useDependencies();
  const vm = usePromoViewModel({ promos, onDone: navigation.goBack });
  return <PromoView {...vm} />;
}
```

The view renders `state.message` for the `applied`, `rejected` and `failed` kinds and the button label from `state.kind === 'checking'`. The hook test uses fake timers to assert that `onDone` fires after 1.5 seconds on success and never fires after unmount. The `PromoService` implementation in the data layer maps `discount_pct` and `reason: 'EXPIRED'` to the domain result.

### Problem 2: Spot the layer violations

Name every dependency-rule or layering problem in this code and say where each piece should live.

```typescript
// features/wallet/domain/topUp.ts
import { Platform } from 'react-native';
import { queryClient } from '../../../app/queryClient';
import { api } from '../../../shared/data/api';
import type { WalletDto } from '../data/walletDto';

export async function topUp(amount: number): Promise<WalletDto> {
  if (Platform.OS === 'ios' && amount > 50_000) throw new Error('Use Apple Pay for large top-ups');
  const wallet = await api.post<WalletDto>('/wallet/top-up', { amount_minor: amount });
  queryClient.invalidateQueries({ queryKey: ['wallet'] });
  return wallet;
}
```

#### Solution

- **`Platform` in the domain**: the domain imports React Native. Whether a payment method is allowed is a rule, but "is this iOS" is a platform fact. Pass it in as data (`channel: 'applePay' | 'card'`) or model the rule as "large top-ups require a wallet payment method", and let presentation decide which methods exist on the device.
- **`queryClient` in the domain**: cache invalidation is a presentation-edge concern. The view model or a mutation's `onSuccess` should invalidate `['wallet']`.
- **Concrete `api` import in the domain**: the domain should depend on a `WalletRepository` interface it owns; the data layer implements it with HTTP.
- **Domain returns a DTO**: `WalletDto` from the data layer leaks into the domain and up to callers. The repository should map to a domain `Wallet` with `Money`.
- **Error as a plain `Error` with a UI message**: use a domain error (`{ kind: 'requiresWalletPayment' }`) and let presentation choose the wording.

A corrected use case:

```typescript
// features/wallet/domain/topUp.ts
export interface WalletRepository {
  topUp(amount: Money, method: PaymentMethodKind, idempotencyKey: string): Promise<Wallet>;
}

export type TopUpError = { kind: 'requiresWalletPayment' } | { kind: 'belowMinimum' };

// Limits in minor units of the wallet's one currency; a multi-currency app needs one per currency.
export const LARGE_TOP_UP_MINOR = 50_000;
export const MIN_TOP_UP_MINOR = 1_000;

export function makeTopUp(deps: { wallets: WalletRepository }) {
  return async (amount: Money, method: PaymentMethodKind, idempotencyKey: string): Promise<Wallet> => {
    if (amount.minor < MIN_TOP_UP_MINOR) throw { kind: 'belowMinimum' } satisfies TopUpError;
    if (amount.minor > LARGE_TOP_UP_MINOR && method === 'card') throw { kind: 'requiresWalletPayment' } satisfies TopUpError;
    return deps.wallets.topUp(amount, method, idempotencyKey);
  };
}
```

The view model creates one idempotency key per top-up attempt and reuses it for every retry, so a timeout cannot charge twice. It wraps the use case in `useMutation`, invalidates the wallet query on success, and maps `TopUpError` to text.

### Problem 3: Design the folder and layer structure for a food-delivery app

A food-delivery app has: restaurant discovery with search and filters, a menu and cart, checkout with card and cash, live order tracking over WebSocket, and a profile with saved addresses. Two teams will work on it, growing to five. Propose the structure, what is shared, and where each kind of state lives.

#### Solution

```text
src/
  app/                    composition root, navigation tree, providers, deep link config
  features/
    discovery/            search, filters, restaurant list
    menu-cart/            menu, item customisation, cart
    checkout/             address and payment selection, place order (state machine)
    order-tracking/       live status over WebSocket, map, courier contact
    profile/              account, saved addresses, settings
  shared/
    domain/               Money, LatLng, Address, OrderStatus, Result helpers
    data/                 http client with middleware, storage adapters, websocket client
    ui/                   design system: tokens, primitives, components
    analytics/            AnalyticsSink interface and adapters
```

State placement:

| State | Where | Why |
| --- | --- | --- |
| Restaurants, menus, past orders | TanStack Query cache via repositories | Server state: caching, refetch and pagination for free |
| Search text and filters | Local state in the discovery screen hook, mirrored to route params | Local to the screen; params make deep links and back navigation work |
| Cart | A small persisted store (Zustand with MMKV) owned by `menu-cart`, exposed through its public API | Shared across screens, survives restarts, client-owned until checkout |
| Checkout flow | XState machine or a reducer in `checkout` | Several async steps, 3-D Secure, retries and cancellation |
| Live order status | External store fed by the WebSocket client, read with `useSyncExternalStore`; reconciled with a query on reconnect | Push-based, must not tear, must recover from missed messages |
| Session and user | Session provider in `app`, recreated on login | User-scoped services and caches are dropped on logout |

Cross-feature rules: `checkout` reads the cart only through `menu-cart`'s public API (`useCartSummary`, `clearCart`); `order-tracking` is entered by navigation with an `orderId`, not by importing checkout. Team ownership: team A owns discovery and menu-cart; team B owns checkout and order-tracking; profile and shared packages have named owners in CODEOWNERS. When the teams reach five, each feature folder becomes a workspace package with the same public API, so the move is mechanical.

## Recap

- React Native has no official architecture; choose and justify one. Feature folders at the top, layers inside features, a composition root in `app`.
- Domain (entities, pure rules, ports, use cases) imports nothing from React, React Native or I/O. Data implements the domain's interfaces. Presentation renders and handles intents.
- A view model is a screen hook returning a view state union and intents. Derive, do not copy, server data into hook state.
- Validate API responses with a schema at the boundary and map DTOs to domain types; translate errors into a domain error union.
- Put TanStack Query or RTK Query at the presentation edge, with repositories underneath; offline-first apps move the source of truth to a local database.
- Keep navigation out of view models: report outcomes, let the screen or a flow navigator choose routes. That is the React Native coordinator.
- Unidirectional data flow maps directly to TCA and Bloc: state, events, pure transitions, effects outside.
- Use the architecture ladder: more structure for payments and booking, less for settings. Use cases must orchestrate or apply rules, not forward calls.
- Introduce architecture incrementally, with a reference feature, scaffolding and lint rules, not a rewrite.
