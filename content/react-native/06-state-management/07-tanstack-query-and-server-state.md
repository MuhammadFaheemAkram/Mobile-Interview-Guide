---
title: TanStack Query & Server State
summary: Why server state is a cache and not app state, how TanStack Query v5 caches, dedupes and revalidates, staleTime versus gcTime, focus and reconnect on React Native with focusManager and onlineManager, mutations and optimistic updates, infinite lists, persistence and offline mutations.
level: senior
tags: [react-native, state-management, tanstack-query, react-query, server-state, caching, offline]
---

## Overview

Most "global state" in a typical mobile app is not state the app owns. The user's profile, the order list, the feed and the ride history live on a server; the app holds a **copy** that can be out of date at any moment. That copy has problems client state does not: it must be fetched, deduplicated when three screens ask at once, cached, refreshed when it goes stale, invalidated after a mutation, retried on flaky networks, paused offline, and garbage collected when nobody needs it. Putting it in Redux, Zustand or MobX means writing all of that by hand, usually badly (loading flags per slice, missing race handling, data that never refreshes).

**TanStack Query** (formerly React Query) is a library for exactly this: an **async state cache** keyed by query keys. You declare what data a component needs and how to fetch it; the library handles caching, deduplication, background refetching, retries, pagination, optimistic updates and persistence. **Version 5** is current (released in October 2023 and still the latest major at the end of 2026, with frequent minor releases). It requires React 18 or later and works on React Native without changes, with two small adapters you must add yourself: **focus** (React Native has no browser `visibilitychange` event) and **online status** (no `navigator.onLine` events).

Interviewers ask about it because "how do you manage server data" separates engineers who think in caches from engineers who think in global variables. Expect questions on `staleTime` versus `gcTime`, query key design, invalidation after mutations, optimistic updates with rollback, infinite lists with `FlatList`, offline behaviour and persistence, and how it relates to Redux Toolkit Query, Apollo and your state library.

> [!NOTE]
> **Coming from Flutter or iOS:** the closest Flutter analogue is a Riverpod `FutureProvider.family` or `AsyncNotifier` with `autoDispose` and `ref.keepAlive`: the provider argument is the query key, `AsyncValue` is the query's status, `ref.invalidate` is `invalidateQueries`, and the dispose delay you get with `keepAlive` plus a timer is `gcTime`. TanStack Query adds what Riverpod leaves to you: a freshness window (`staleTime`), automatic refetch on app focus and reconnect, pausing while offline, infinite queries, and stable mutation tracking and persistence plugins (Riverpod 3 retries failed providers automatically, but its mutations and offline persistence are still marked experimental). On iOS there is no built-in equivalent: `URLCache` is an HTTP cache, not an app-level cache with invalidation; teams build a repository with an in-memory cache, which is what TanStack Query gives you as a library.

## How it works under the hood

### The objects: QueryClient, QueryCache, Query, QueryObserver

- **`QueryClient`**: the entry point you create once and provide with `<QueryClientProvider>`. It owns a **QueryCache** and a **MutationCache**, default options, and the imperative API (`invalidateQueries`, `setQueryData`, `prefetchQuery`, `cancelQueries`).
- **`Query`**: one cache entry per **query hash**. It holds the data, error, status, timestamps (`dataUpdatedAt`), the in-flight promise, retry state and its list of observers.
- **`QueryObserver`**: created by each `useQuery` call. It subscribes to one `Query`, computes the result object for the component (applying `select`, `placeholderData`), and decides when to trigger fetches based on options (on mount, on focus, on reconnect, on interval).
- **`useQuery`**: a thin hook that creates an observer and subscribes React to it with `useSyncExternalStore`.

```mermaid
flowchart LR
  A["useQuery in ScreenA"] --> O1["QueryObserver"]
  B["useQuery in ScreenB"] --> O2["QueryObserver"]
  O1 --> Q["Query for key todos list"]
  O2 --> Q
  Q --> C["QueryCache"]
  C --> QC["QueryClient"]
  FM["focusManager"] --> QC
  OM["onlineManager"] --> QC
```

### Query keys and hashing

A query key is an array, for example `['rides', 'list', { status: 'completed', page: 1 }]`. TanStack Query hashes it **deterministically**: object keys are sorted before hashing, so `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` produce the same hash, while array order matters. Every distinct hash is a distinct cache entry. The key must include **every variable the query function uses**; otherwise two different requests share one cache entry and show each other's data.

Keys are also the unit of invalidation. `invalidateQueries({ queryKey: ['rides'] })` matches every key that **starts with** `['rides']` (prefix matching), which is why keys are designed hierarchically, from general to specific, usually through a **key factory**.

### Deduplication

If two components mount with the same key while a fetch is in flight, the second observer attaches to the same `Query` and the same promise. One network request serves both. This is the property that lets you call `useQuery(userQuery(id))` in ten components without thinking about it.

### Freshness: `staleTime` versus `gcTime`

These are the two most misunderstood options:

- **`staleTime`** (default `0`): how long fetched data is considered **fresh**. While fresh, mounting a component, focusing the app or reconnecting does **not** trigger a refetch; the cache is served as is. Once stale, the cached data is still shown immediately, but those triggers start a **background refetch** (stale-while-revalidate).
- **`gcTime`** (default 5 minutes, called `cacheTime` before v5): how long an **inactive** query (no observers) stays in memory before it is garbage collected. It has nothing to do with freshness.

```mermaid
stateDiagram-v2
  [*] --> Fetching: first observer mounts
  Fetching --> Fresh: success
  Fresh --> Stale: staleTime elapsed
  Stale --> Fetching: mount or focus or reconnect or invalidate
  Fresh --> Inactive: last observer unmounts
  Stale --> Inactive: last observer unmounts
  Inactive --> Fresh: observer mounts while still fresh
  Inactive --> Fetching: observer mounts after data went stale
  Inactive --> [*]: gcTime elapsed, entry removed
```

The default `staleTime: 0` is deliberately aggressive: data is stale immediately, so every new mount and every app focus refetches in the background. On mobile, with metered and slow networks, most apps set a sensible default such as 30 to 60 seconds and override per query (seconds for a live order status, hours for a country list, `Infinity` for static reference data).

### Refetch triggers

A stale query refetches in the background when:

- a new observer **mounts** (`refetchOnMount`),
- the app regains **focus** (`refetchOnWindowFocus`, driven by `focusManager`),
- the network **reconnects** (`refetchOnReconnect`, driven by `onlineManager`),
- a **polling interval** fires (`refetchInterval`, paused in background unless `refetchIntervalInBackground`),
- you **invalidate** it (`invalidateQueries` marks it stale and refetches active matches immediately).

On the web, `focusManager` listens to `visibilitychange` and `onlineManager` to the browser's `online` and `offline` events. **React Native has neither**, so out of the box focus refetching never happens and the library cannot tell when you are offline. You wire `AppState` into `focusManager` and NetInfo (or `expo-network`) into `onlineManager`, as shown in the code examples.

### Status versus fetch status

Every query result has two independent dimensions:

| Field | Values | Meaning |
| --- | --- | --- |
| `status` | `pending`, `error`, `success` | No data yet, last fetch failed (older data may still be there), or data |
| `fetchStatus` | `fetching`, `paused`, `idle` | Is the query function running right now? |

Derived booleans: `isPending` (no data yet), `isFetching` (a request is running, including background refetches), `isLoading` (`isPending && isFetching`, the first load), `isRefetching` (fetching while already having data), `isPlaceholderData`. A query can be `success` and `fetching` at once (background refetch), or `pending` and `paused` (no data and offline). Showing a full-screen spinner on `isFetching` is the classic bug: it hides cached data on every background refresh.

### Structural sharing and tracked properties

When a refetch returns data, TanStack Query **structurally shares** it with the previous data: unchanged subtrees keep their old object references. So a refetch that returns an identical list does not change the `data` reference, and components memoised on it do not re-render. Combined with **tracked properties** (the observer only notifies a component when a property it actually read from the result changed), background refetches are cheap for the UI.

### Retries, cancellation and network modes

- Queries retry **3 times** with exponential backoff by default; mutations retry **0** times.
- The query function receives an `AbortSignal` in its context. If you pass it to `fetch`, a query whose observers all unmount, or that you cancel with `cancelQueries`, aborts the request.
- `networkMode` (default `'online'`) decides what happens offline: in `'online'` mode a query or mutation does not even start without network; it goes to `fetchStatus: 'paused'` and continues when `onlineManager` reports online. `'always'` ignores network status (useful for local databases). `'offlineFirst'` tries once and pauses retries if offline (useful when you have an HTTP cache layer).

## Code examples

### App setup with focus and online managers for React Native

```tsx
// app/queryClient.ts
import { AppState, Platform, type AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { focusManager, onlineManager, QueryClient } from '@tanstack/react-query';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// The server refused the request, so repeating it will not help.
// 408 (timeout) and 429 (too many requests) are the 4xx exceptions.
export const isRefused = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,           // mobile-friendly default: 30 s of freshness
      gcTime: 24 * 60 * 60 * 1000, // keep inactive data a day (needed for persistence, see below)
      // Do not retry client errors such as 401 or 404: they will not fix themselves.
      retry: (failureCount, error) => failureCount < 3 && !isRefused(error),
    },
  },
});

// Online status: tell the library when the device loses or regains connectivity.
// setEventListener replaces the default browser listener and returns its cleanup.
onlineManager.setEventListener((setOnline) =>
  NetInfo.addEventListener((state) => {
    setOnline(!!state.isConnected);
  }),
);

// Focus: React Native has no visibilitychange event, so map AppState to focus.
function onAppStateChange(status: AppStateStatus) {
  if (Platform.OS !== 'web') focusManager.setFocused(status === 'active');
}
export const appStateSubscription = AppState.addEventListener('change', onAppStateChange);
```

```tsx
// App.tsx
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './app/queryClient';
import { RootNavigator } from './navigation/RootNavigator';

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RootNavigator />
    </QueryClientProvider>
  );
}
```

> [!TIP]
> `isConnected` tells you there is a network interface, not that the server is reachable. NetInfo also exposes `isInternetReachable`, which can be `null` while unknown. Many apps use `isConnected` for `onlineManager` (to avoid pausing on a `null`) and rely on retries for captive portals and flaky connections.

### Query key factories and `queryOptions`

```typescript
// features/rides/queries.ts
import { queryOptions, infiniteQueryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';

export type RideFilter = { status: 'completed' | 'cancelled' | 'all' };

// One factory per domain: hierarchical keys, from general to specific.
export const rideKeys = {
  all: ['rides'] as const,
  lists: () => [...rideKeys.all, 'list'] as const,
  list: (filter: RideFilter) => [...rideKeys.lists(), filter] as const,
  details: () => [...rideKeys.all, 'detail'] as const,
  detail: (id: string) => [...rideKeys.details(), id] as const,
  receipt: (id: string) => [...rideKeys.detail(id), 'receipt'] as const,
};

// queryOptions keeps key, function and options together and typed,
// so the same definition works in useQuery, prefetchQuery and getQueryData.
export const rideDetailQuery = (id: string) =>
  queryOptions({
    queryKey: rideKeys.detail(id),
    queryFn: ({ signal }) => api.get<Ride>(`/rides/${id}`, { signal }),
    staleTime: 5 * 60_000, // a finished ride rarely changes
  });

export const rideListQuery = (filter: RideFilter) =>
  infiniteQueryOptions({
    queryKey: rideKeys.list(filter),
    queryFn: ({ pageParam, signal }) =>
      api.get<RidePage>('/rides', { params: { status: filter.status, cursor: pageParam }, signal }),
    initialPageParam: null as string | null,     // required in v5
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined, // undefined means no more pages
    // maxPages would bound memory, but it drops the first pages from the cache: only add it together
    // with getPreviousPageParam and fetchPreviousPage, or the user cannot scroll back to the top.
  });

export type Ride = { id: string; pickup: string; dropoff: string; fare: number; status: string; rating?: number };
export type RidePage = { items: Ride[]; nextCursor: string | null };
```

### A detail screen: loading, error, background refresh and `select`

```tsx
// features/rides/RideDetailScreen.tsx
import { ActivityIndicator, Button, RefreshControl, ScrollView, Text } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { rideDetailQuery } from './queries';

export function RideDetailScreen({ rideId }: { rideId: string }) {
  const { data: ride, isPending, isRefetching, refetch } = useQuery(rideDetailQuery(rideId));

  if (isPending) return <ActivityIndicator />; // first load only, never on background refetch
  // Check the data, not `error`: after a failed background refetch, error is set but the cached ride is still there.
  if (!ride) return <Button title="Retry" onPress={() => refetch()} />;

  return (
    // isRefetching is also true for background refetches; track the pull yourself to show the spinner only then.
    <ScrollView refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}>
      <Text>{ride.pickup} to {ride.dropoff}</Text>
      <Text>Fare {ride.fare.toFixed(2)}</Text>
    </ScrollView>
  );
}

// Elsewhere: subscribe to one derived field only. This component re-renders
// only when the fare changes, not on every refetch of the ride.
export function RideFare({ rideId }: { rideId: string }) {
  const { data: fare } = useQuery({ ...rideDetailQuery(rideId), select: (ride) => ride.fare });
  return <Text>{fare?.toFixed(2) ?? '...'}</Text>;
}
```

### Refetch on screen focus and pausing hidden screens

```tsx
// hooks/useRefreshOnFocus.ts
import { useCallback, useEffect, useRef } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

// App focus is handled by focusManager. Screen focus (returning to a tab or popping back)
// is a navigation event, so refetch stale active queries for this screen when it regains focus.
export function useRefreshOnFocus(queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const firstTime = useRef(true);
  // Callers usually build the key inline, so it is a new array on every render. As a dependency it would
  // re-run the focus effect, and refetch, after every render.
  const keyRef = useRef(queryKey);
  useEffect(() => {
    keyRef.current = queryKey;
  });

  useFocusEffect(
    useCallback(() => {
      if (firstTime.current) {
        firstTime.current = false; // the mount already fetched
        return;
      }
      void queryClient.refetchQueries({ queryKey: keyRef.current, stale: true, type: 'active' });
    }, [queryClient]),
  );
}
```

```tsx
// In a tab screen that stays mounted while hidden:
import { Text } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';

function LiveOrderBadge({ orderId }: { orderId: string }) {
  const isFocused = useIsFocused();
  const { data } = useQuery({
    ...orderStatusQuery(orderId),
    refetchInterval: 10_000,
    subscribed: isFocused, // hidden screens stop polling, receiving updates and re-rendering
  });
  return <Text>{data?.status}</Text>;
}
```

### An infinite list with `FlatList`

```tsx
// features/rides/RideHistoryScreen.tsx
import { useMemo } from 'react';
import { ActivityIndicator, Button, FlatList, RefreshControl, Text } from 'react-native';
import { useInfiniteQuery } from '@tanstack/react-query';
import { rideListQuery, type RideFilter } from './queries';

export function RideHistoryScreen({ filter }: { filter: RideFilter }) {
  const { data, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, isPending, isRefetching, refetch } =
    useInfiniteQuery(rideListQuery(filter));

  // data.pages is an array of pages; flatten once per data change.
  const rides = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data]);

  if (isPending) return <ActivityIndicator />;
  if (!data) return <Button title="Retry" onPress={() => refetch()} />; // the first load failed: not an empty list

  return (
    <FlatList
      data={rides}
      keyExtractor={(r) => r.id}
      renderItem={({ item }) => <Text>{item.pickup} to {item.dropoff}</Text>}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        // Guard: fetchNextPage cancels a fetch that is already running, such as a background refresh.
        if (hasNextPage && !isFetching) void fetchNextPage();
      }}
      ListFooterComponent={isFetchingNextPage ? <ActivityIndicator /> : undefined}
      refreshControl={<RefreshControl refreshing={isRefetching && !isFetchingNextPage} onRefresh={() => void refetch()} />}
    />
  );
}
```

Refetching an infinite query refetches **every loaded page in sequence**, starting from the first, so the list stays consistent. With many pages that is slow, which is one reason for `maxPages` in lists that can load in both directions.

### Mutations with invalidation

```tsx
// features/rides/useRateRide.ts
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { rideKeys, type Ride } from './queries';

export function useRateRide() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['rides', 'rate'],
    mutationFn: ({ rideId, rating }: { rideId: string; rating: number }) =>
      api.post<Ride>(`/rides/${rideId}/rating`, { rating }),
    onSuccess: (updatedRide) => {
      // The server returned the new ride: write it straight into the detail cache.
      queryClient.setQueryData(rideKeys.detail(updatedRide.id), updatedRide);
      // Lists may show the rating too: mark them stale; active ones refetch now.
      return queryClient.invalidateQueries({ queryKey: rideKeys.lists() });
      // Returning the promise keeps the mutation pending until the lists are refreshed.
    },
  });
}
```

### Optimistic update with rollback

```tsx
// features/feed/useToggleLike.ts
import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { isRefused } from '@/app/queryClient';
import { api } from '@/api/client';

type Post = { id: string; liked: boolean; likeCount: number };
type FeedPage = { items: Post[]; nextCursor: string | null };
const feedKey = ['feed'] as const;
const likeMutationKey = ['feed', 'like'] as const;

// Sets one post's like. A post already in that state is left alone, so applying it twice is harmless.
const applyLike = (postId: string, like: boolean) => (old: InfiniteData<FeedPage> | undefined) =>
  old && {
    ...old,
    pages: old.pages.map((page) => ({
      ...page,
      items: page.items.map((p) =>
        p.id === postId && p.liked !== like ? { ...p, liked: like, likeCount: p.likeCount + (like ? 1 : -1) } : p,
      ),
    })),
  };

export function useToggleLike() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: likeMutationKey,
    scope: { id: 'feed-like' }, // one request at a time: like then unlike reach the server in that order
    mutationFn: ({ postId, like }: { postId: string; like: boolean }) =>
      like ? api.post(`/posts/${postId}/like`) : api.delete(`/posts/${postId}/like`),

    // 1. Before the request: cancel in-flight refetches so they cannot overwrite
    //    the optimistic value, remember whether this call changes anything, then apply it.
    onMutate: async ({ postId, like }) => {
      await queryClient.cancelQueries({ queryKey: feedKey });
      const before = queryClient.getQueryData<InfiniteData<FeedPage>>(feedKey);
      const changed = before?.pages.some((page) => page.items.some((p) => p.id === postId && p.liked !== like));
      queryClient.setQueryData<InfiniteData<FeedPage>>(feedKey, applyLike(postId, like));
      return { changed }; // passed to onError and onSettled
    },

    // 2. When the server refused it: undo only this change, not other likes made meanwhile.
    //    After a timeout or a 5xx the like may have been saved, so keep it and let step 3 decide.
    //    The third argument is what onMutate returned.
    onError: (error, { postId, like }, onMutateResult) => {
      if (isRefused(error) && onMutateResult?.changed) {
        queryClient.setQueryData<InfiniteData<FeedPage>>(feedKey, applyLike(postId, !like));
      }
    },

    // 3. Either way: resync with the server, the source of truth, once no other like is still waiting.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: likeMutationKey }) === 1) {
        return queryClient.invalidateQueries({ queryKey: feedKey });
      }
    },
  });
}
```

> [!NOTE]
> Recent v5 releases pass an extra trailing `context` argument (which carries the `client`) to `onMutate`, `onError` and `onSettled`, and the documentation now calls the value returned from `onMutate` `onMutateResult`. Older v5 code names that same positional argument `context`. Capturing `queryClient` from `useQueryClient()` in a closure, as above, works across all v5 versions.

For simple cases, skip the cache surgery and render the pending mutation's `variables` directly in the UI (the "optimistic UI" approach): while `isPending`, show the item with reduced opacity; on error, keep it with a retry button. Other components can read pending mutations with `useMutationState({ filters: { mutationKey, status: 'pending' } })`.

### Persistence and offline mutations that survive a restart

```tsx
// app/persistence.ts
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { defaultShouldDehydrateQuery, type Query } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Application from 'expo-application';
import { queryClient } from './queryClient';
import { api } from '@/api/client';

export const persister = createAsyncStoragePersister({
  storage: AsyncStorage,  // any object with async getItem, setItem and removeItem
  throttleTime: 1000,     // write at most once per second
});

// A paused mutation is persisted as data: its function is not serialisable.
// Registering defaults by mutationKey lets a restored mutation find its function again.
queryClient.setMutationDefaults(['posts', 'create'], {
  mutationFn: (draft: { text: string; clientId: string }) => api.post('/posts', draft),
});

export const persistOptions = {
  persister,
  maxAge: 24 * 60 * 60 * 1000, // discard caches older than a day; gcTime must be at least this
  buster: Application.nativeApplicationVersion ?? 'dev', // new app version: drop old cache shapes (add the update id if you ship OTA)
  dehydrateOptions: {
    // Persist only successful, non-sensitive queries.
    shouldDehydrateQuery: (query: Query) =>
      defaultShouldDehydrateQuery(query) && query.queryKey[0] !== 'wallet',
  },
};
```

```tsx
// App.tsx
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { queryClient } from './app/queryClient';
import { persistOptions } from './app/persistence';
import { RootNavigator } from './navigation/RootNavigator';

export default function App() {
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={persistOptions}
      // After the cache is restored, send mutations that were queued while offline.
      onSuccess={() => queryClient.resumePausedMutations()}
    >
      <RootNavigator />
    </PersistQueryClientProvider>
  );
}
```

```tsx
// features/posts/useCreatePost.ts
import { useMutation } from '@tanstack/react-query';

export function useCreatePost() {
  // Same key as setMutationDefaults: the function comes from the defaults,
  // so a mutation paused offline and restored after a restart can still run.
  return useMutation<unknown, Error, { text: string; clientId: string }>({ mutationKey: ['posts', 'create'] });
}
```

`PersistQueryClientProvider` restores the cache before queries fetch (queries wait while restoring), subscribes to cache changes and writes them through the persister. `createSyncStoragePersister` is deprecated and will be removed in the next major; the async persister is the one to use. For large caches, the experimental `experimental_createQueryPersister` stores each query separately and restores it lazily on first use, instead of writing the whole client as one item.

> [!WARNING]
> Persisting the query cache writes server responses to disk in plain text. Exclude anything sensitive (payment methods, documents, health data) with `shouldDehydrateQuery`, and never persist tokens this way. Secure storage is covered in the storage topic.

### Prefetching for instant navigation

```tsx
import { Pressable, Text } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigation } from '@react-navigation/native';
import { rideDetailQuery } from './queries';

export function RideRow({ ride }: { ride: { id: string; pickup: string } }) {
  const queryClient = useQueryClient();
  const navigation = useNavigation();
  return (
    <Pressable
      // Start fetching on touch down: by the time the push animation ends, data is often ready.
      onPressIn={() => void queryClient.prefetchQuery(rideDetailQuery(ride.id))}
      onPress={() => navigation.navigate('RideDetail', { rideId: ride.id })}
    >
      <Text>{ride.pickup}</Text>
    </Pressable>
  );
}
```

You can also seed a detail query from list data with `placeholderData` so the detail screen renders instantly with partial data while the full record loads. Do not use `initialData` for a partial record: it is written to the cache as real, fresh data, so with a `staleTime` the full record is not fetched.

## Pitfalls and interview traps

> [!TRAP]
> **Confusing `staleTime` and `gcTime`.** `gcTime` does not stop refetching; it only controls how long unused data stays in memory. If the interviewer says "the app refetches the same list on every screen visit, so I increased `cacheTime`", the answer is: increase `staleTime`. And for persistence, `gcTime` must be at least the persister's `maxAge`, or restored data is garbage collected immediately.

> [!TRAP]
> **Forgetting the React Native adapters.** Without wiring `AppState` to `focusManager`, `refetchOnWindowFocus` never fires on a phone, so data stays stale after the user returns from the background. Without NetInfo in `onlineManager`, the library does not know about offline, so queries fail and burn retries instead of pausing.

> [!TRAP]
> **Copying query data into local state or a store.** `useEffect(() => setRides(data), [data])` or dispatching query results into Redux creates two sources of truth: the copy does not update on refetch or invalidation, and you have reintroduced the stale-state problem the library solves. Read from the query; derive with `select` or `useMemo`.

> [!TRAP]
> **Keys that miss a variable.** A query that uses `filter` and `page` but is keyed `['rides']` shows the wrong page's data from cache and never refetches when the filter changes. Every variable the query function uses belongs in the key. The ESLint plugin for TanStack Query flags missing dependencies in keys.

> [!TRAP]
> **Spinner on `isFetching`.** `isFetching` is true during every background refetch. Using it for a full-screen loader hides cached data each time the app comes to the foreground. Use `isPending` for the first load and a subtle indicator or `RefreshControl` for background work.

> [!WARNING]
> **Optimistic updates without `cancelQueries`.** If a refetch is in flight when you apply the optimistic change, its response arrives afterwards and overwrites your optimistic value with old server data, so the like flickers back. Always cancel queries for the key in `onMutate` before writing.

> [!WARNING]
> **Hidden tab screens polling forever.** React Navigation keeps tab screens mounted. A `refetchInterval` on a hidden tab keeps polling and re-rendering. Use `subscribed: isFocused` (or `enabled`) so unfocused screens stop.

> [!SENIOR]
> The senior framing: **server state is a cache with a freshness policy, and the freshness policy is a product decision.** A live trip status needs seconds and polling or a socket that writes into the cache with `setQueryData`; a menu can be fresh for minutes; reference data for hours. Make those policies explicit per domain in the query factories, review them like API contracts, and measure their cost (requests per session, data usage on cellular). That is how you avoid both "the app is always stale" and "the app hammers the backend every time the user unlocks the phone".

## Interview questions

### Q1. What is the difference between server state and client state, and why does it matter for library choice?

Client state is owned by the app: the selected tab, a draft message, whether a sheet is open, the theme. It is always correct because the app is the source of truth, and it changes synchronously.

Server state is owned by a backend: the user profile, orders, a feed. The app only holds a cached copy that can be stale, is fetched asynchronously, can fail, may be needed by many screens at once, and must be refreshed and invalidated. Its hard problems are caching problems: deduplication, freshness, background revalidation, retries, pagination, optimistic updates, garbage collection and persistence.

That matters because general state libraries solve the first kind well and the second badly unless you rebuild a cache on top. In most apps I have seen, 70 to 80 percent of what lived in Redux was server data. Moving it to TanStack Query (or RTK Query) removes most of the store, and what remains is small enough to keep in Zustand, Jotai, context or local state.

### Q2. Explain `staleTime` and `gcTime` and give production values.

`staleTime` is the freshness window: how long after a successful fetch the data is treated as fresh. While fresh, mounting, focusing and reconnecting do not refetch; the cache is served directly. When stale, the cache is still shown immediately, but those events trigger a background refetch. The default is 0, so everything is stale immediately.

`gcTime` is the garbage collection delay for inactive queries: once the last component using a query unmounts, the entry stays in memory for `gcTime` (default 5 minutes) and is then removed. It does not affect freshness. Before v5 it was called `cacheTime`, which caused the confusion.

Production values on mobile: a global default `staleTime` of 30 to 60 seconds; a live order status 5 seconds or 0 with polling; a user profile a few minutes; static reference data like country lists `Infinity` with a manual invalidation on app update. `gcTime` stays at the default unless I persist the cache, in which case I raise it to at least the persister's `maxAge`, typically 24 hours.

### Q3. How do you make TanStack Query refetch when a React Native app comes to the foreground and pause when offline?

By wiring the platform signals into the two managers, because React Native has no browser events for them.

For focus, subscribe to `AppState` and call `focusManager.setFocused(status === 'active')`. When the app becomes active, stale active queries with `refetchOnWindowFocus` enabled refetch in the background.

For connectivity, call `onlineManager.setEventListener(setOnline => NetInfo.addEventListener(state => setOnline(!!state.isConnected)))`. With the default `networkMode: 'online'`, queries and mutations started while offline go to `fetchStatus: 'paused'` instead of failing, and resume when the device reconnects; `refetchOnReconnect` refetches stale queries on reconnection.

Screen focus is separate: returning to a screen in a stack or tab is a navigation event, so I add a small `useFocusEffect` hook that refetches stale active queries for that screen, and I use the `subscribed` option with `useIsFocused` so hidden tabs stop polling.

### Q4. Walk through what happens when two screens call `useQuery` with the same key at the same time.

Each `useQuery` creates a `QueryObserver`. The first observer looks up the key's hash in the `QueryCache`, finds nothing, creates a `Query` and starts the fetch. The second observer finds the same `Query`, sees a fetch in flight, and attaches to it instead of starting another. When the promise resolves, the `Query` stores the data and notifies both observers, which each compute their result (applying their own `select` if any) and re-render their components.

So there is one network request, one cache entry and two subscribers. Later, if one screen unmounts, the query stays active because the other still observes it; when both are gone, the `gcTime` countdown starts.

### Q5. How do you design query keys for a large app?

Hierarchically, from general to specific, with a key factory per domain, so invalidation can target any level by prefix: `['rides']` for everything about rides, `['rides', 'list']` for all lists, `['rides', 'list', { status }]` for one filtered list, `['rides', 'detail', id]` for one ride. The key must contain every variable the query function uses; object members are hashed independently of order, so objects are a good way to pass filters.

I combine the factory with `queryOptions` so that the key, the function and per-domain defaults like `staleTime` live together and are typed. Screens call `useQuery(rideDetailQuery(id))`, prefetching calls `prefetchQuery(rideDetailQuery(id))`, and `getQueryData` infers the right type from the same object. I also enforce the TanStack Query ESLint plugin, which catches keys that miss dependencies, and I avoid putting non-serialisable values such as class instances or functions in keys.

### Q6. What is the difference between `isPending`, `isLoading`, `isFetching` and `isRefetching`?

They come from two independent axes. `status` is about the data: `pending` (no data yet), `error` (the last fetch failed, though older data may still be in `data`), or `success`. `fetchStatus` answers "is the query function running": `fetching`, `paused` (wants to fetch but offline), or `idle`.

`isPending` means no data yet. `isFetching` means a request is running, for any reason, including background refetches. `isLoading` is `isPending && isFetching`: the first load is actually running (as opposed to pending but paused offline or disabled). `isRefetching` is `isFetching && !isPending`: a background refetch while showing cached data.

In UI terms: a full-screen skeleton on `isPending`, an offline message when `isPending` and `fetchStatus === 'paused'`, a `RefreshControl` on `isRefetching` only when the user pulled, and never a blocking spinner on `isFetching`.

### Q7. How do you handle mutations, and when do you use `setQueryData` versus `invalidateQueries`?

`useMutation` wraps a write: it tracks `isPending`, `error` and `data`, and gives lifecycle callbacks. After a successful mutation the cache is out of date, and there are two ways to fix it.

`setQueryData` writes the new value directly into the cache. I use it when the server response contains the updated entity, for example updating a ride's rating returns the ride, so I write it into the detail key with no extra request.

`invalidateQueries` marks matching queries stale and refetches the active ones. I use it when the change affects data I cannot compute locally: list ordering, counts, server-side aggregates, or many keys at once. Often both: `setQueryData` for the detail (instant), `invalidateQueries` for lists (correct). Returning the invalidation promise from `onSuccess` keeps the mutation pending until the refetch completes, which avoids a moment where the button is enabled but the list is old.

### Q8. Write and explain an optimistic update with rollback.

In `onMutate`, I first `await queryClient.cancelQueries({ queryKey })` so an in-flight refetch cannot overwrite my change, then snapshot the current data with `getQueryData`, apply the optimistic change with `setQueryData`, and return the snapshot. In `onError`, I restore the snapshot from the value `onMutate` returned. In `onSettled`, which runs on success or error, I invalidate the key so the cache resyncs with the server. The code example in this topic does a finer version for liking a post in an infinite feed: it undoes only its own change, and only when the server refused it.

The trade-offs: optimistic updates are worth it for frequent, low-risk, highly visible actions (likes, toggles, reordering) where latency hurts the experience. They are not worth it for actions where showing success that later fails is harmful, such as payments or bookings; there I show a pending state. With concurrent mutations on the same data, rollback snapshots can restore an older state over a newer optimistic change, so I either undo only the change that failed, or invalidate instead of rolling back. A mutation `scope` sends the requests one at a time, but `onMutate` still runs immediately, so a scope alone does not make whole-cache snapshots safe.

### Q9. What does this component render while the app returns from background with network, and what is wrong?

```tsx
function Orders() {
  const { data, isFetching } = useQuery({ queryKey: ['orders'], queryFn: fetchOrders });
  if (isFetching) return <ActivityIndicator size="large" />;
  return <OrderList orders={data ?? []} />;
}
```

Assume focus and online managers are wired, and the data is stale.

When the app returns to the foreground, the stale query refetches in the background, `isFetching` becomes true, and the component replaces the visible list with a full-screen spinner until the response arrives, then shows the list again. Every foregrounding flashes a spinner even though perfectly usable cached data exists. Also `data ?? []` on the very first render with an error would show an empty list instead of an error.

The fix: use `isPending` for the skeleton, handle `error` explicitly when there is no data, and show background activity subtly, for example `RefreshControl` or a small header indicator. And set a reasonable `staleTime` so short app switches do not refetch at all.

### Q10. How do infinite queries work, and how do you connect them to `FlatList`?

`useInfiniteQuery` stores data as `{ pages, pageParams }`: an array of fetched pages and the parameter used for each. You give it `initialPageParam` (required in v5), a query function that receives `pageParam`, and `getNextPageParam(lastPage, allPages)` that returns the next cursor or `undefined` when there are no more pages. `fetchNextPage` appends a page; `hasNextPage` tells you whether `getNextPageParam` returned a value.

With `FlatList`, I flatten `data.pages.flatMap(p => p.items)` in a `useMemo`, call `fetchNextPage` from `onEndReached` guarded by `hasNextPage && !isFetching` (because `fetchNextPage` cancels a fetch that is already running), show a footer spinner on `isFetchingNextPage`, and wire pull-to-refresh to `refetch`. Two production details: refetching an infinite query refetches all loaded pages sequentially from the first to keep cursors consistent, which is slow for deep lists. `maxPages` bounds memory and refetch cost, but it drops pages from the other end, so it needs `getPreviousPageParam` and `fetchPreviousPage` to scroll back; and if the backend uses offset pagination, inserts shift items between pages, so cursor-based pagination is strongly preferred.

### Q11. How do you persist the query cache on React Native, and what are the pitfalls?

Use `PersistQueryClientProvider` from `@tanstack/react-query-persist-client` instead of `QueryClientProvider`, with a persister from `@tanstack/query-async-storage-persister` backed by AsyncStorage or an MMKV wrapper. On start it restores the dehydrated cache (queries wait for restoration rather than fetching), then subscribes to cache changes and writes them, throttled.

Pitfalls: `gcTime` must be at least `maxAge` (default 24 hours), otherwise restored entries are garbage collected straight away. Use `buster` with the app version so a new release does not hydrate old response shapes into new code. Filter with `dehydrateOptions.shouldDehydrateQuery` to persist only successful, non-sensitive queries, because the cache is stored unencrypted. Restored data still goes stale normally, so it is shown instantly and then refreshed, which is the experience you want. The sync storage persister is deprecated; use the async one. For large caches, the experimental per-query persister avoids rewriting one big blob.

### Q12. How do you make a mutation survive the app being killed while offline?

Three pieces. First, persistence of the client, so paused mutations are written to storage along with queries. Second, mutation defaults: a persisted mutation contains its variables and key but not its function, because functions cannot be serialised, so I register `queryClient.setMutationDefaults(['posts', 'create'], { mutationFn })` at startup and use that `mutationKey` in `useMutation`. Third, resumption: in `PersistQueryClientProvider`'s `onSuccess`, call `queryClient.resumePausedMutations()`, which sends queued mutations once the cache is restored and the device is online. By default only **paused** mutations are persisted: one that was in flight when the app died, or that already failed, is lost unless `dehydrateOptions.shouldDehydrateMutation` keeps it too.

For correctness, the server must handle duplicates, because a request might have reached the server before the app died. I include a client-created idempotency key (`clientId`) in the variables. For anything more complex than a few queued actions, such as editing records offline with conflicts, I move to a local database with an outbox, covered in the offline-first sync topic.

### Q13. TanStack Query versus RTK Query versus Apollo: how do you choose?

All three are server-state caches. TanStack Query is transport-agnostic (any promise-returning function), has the richest feature set for REST and custom APIs, and is independent of any store. RTK Query is built into Redux Toolkit: endpoints are defined centrally with tags for invalidation, the cache lives in the Redux store and appears in Redux DevTools, and it produces typed hooks, which is attractive if the app already uses Redux and wants one tool. Apollo Client is GraphQL-specific with a normalised cache: an entity updated by one query or mutation updates everywhere it appears, which TanStack Query's document cache does not do automatically.

My rule: GraphQL with heavy entity reuse, Apollo (or urql); an app already committed to Redux Toolkit, RTK Query; everything else, TanStack Query. Mixing two caches for the same data is the anti-pattern to avoid.

### Q14. Does TanStack Query replace Redux, Zustand or Jotai?

It replaces the part of them that held server data, which is usually most of it. It does not replace client state: navigation-independent UI state, drafts, preferences, a multi-step form, the currently selected vehicle type. That stays in local state, context, or a small client store.

The architecture I recommend: TanStack Query for anything the server owns, a small Zustand or Jotai store for shared client state, local `useState` for component state, and the URL or navigation params for screen state. The boundary is enforced by a simple rule in reviews: no server responses in the client store. If client state depends on server data, it stores ids and reads the entities from the query cache.

### Q15. How does structural sharing work, and why does it matter for React Native performance?

After a refetch, TanStack Query compares the new JSON with the previous data and reuses old object references for every subtree that did not change. If a list of 200 rides comes back with one changed ride, the new `data` array is a new reference, but 199 ride objects are the same references as before.

For React Native this matters because list rows memoised with `React.memo` keyed on item identity do not re-render: only the changed row does. Combined with tracked result properties, where a component is only notified about the fields it read, a background refetch that returns identical data causes no re-render at all. It only works for JSON-like data; if `queryFn` returns class instances, structural sharing cannot compare them and you should turn it off or keep data plain.

### Q16. How do you handle authentication errors and token refresh with TanStack Query?

Token refresh belongs in the API client, not in each query: an interceptor or fetch wrapper catches a 401, refreshes the token once (with a single shared in-flight refresh promise so concurrent requests wait instead of each refreshing), and retries the original request. Queries never see the refresh. The API layer is covered in the networking topic.

In TanStack Query itself, I configure `retry` to not retry 4xx errors, because retrying an unauthorised request three times with backoff only delays the logout. On a definitive auth failure (the server rejected the refresh token, not a timeout or a 5xx), the client triggers logout, and logout calls `queryClient.clear()` so the next user never sees the previous user's cached data, including persisted cache. That last step is a common security bug in apps with persistence.

### Q17. When would you use Suspense with `useSuspenseQuery`?

`useSuspenseQuery` always returns data: while pending it suspends to the nearest `<Suspense>` boundary, and errors go to the nearest error boundary. The benefit is that components are written for the success case only, and loading and error UI are placed declaratively around regions. It also composes with React 19 transitions, so a navigation or filter change wrapped in `startTransition` keeps the old UI instead of showing the fallback.

The costs: requests inside one component run sequentially if you call `useSuspenseQuery` twice (the second does not start until the first resolves), so I use `useSuspenseQueries` or prefetch to parallelise; there is no `enabled` option, so conditional queries need restructuring; and boundaries placed too high blank whole screens. I use Suspense in new screens where the team already uses error boundaries well, and plain `useQuery` in lists and screens with partial-data states.

### Q18. Compare TanStack Query with Riverpod's AsyncNotifier and caching.

Conceptually they are close. A Riverpod `FutureProvider.family` keyed by an argument is a query keyed by a key; `AsyncValue` with `when(data:, loading:, error:)` corresponds to `status`; `ref.invalidate(provider)` is `invalidateQueries`; `autoDispose` with `ref.keepAlive()` and a timer reproduces `gcTime`; an `AsyncNotifier` method that updates state optimistically and rolls back on error is a mutation with `onMutate` and `onError`.

The differences are in what is built in. TanStack Query has an explicit freshness window, so data can be served from cache without refetching, and refetching is triggered by events like focus and reconnect; in Riverpod you typically refetch when the provider is re-created or invalidated, and freshness rules are code you write. TanStack Query has network-aware pausing, infinite queries, mutation tracking (`useMutationState`) and persistence plugins as stable library features; Riverpod 3 also retries failed providers with backoff, but its mutations and offline persistence are still marked experimental. Riverpod gives compile-time safety and a provider graph that can compose server and client state in one model. When I explain TanStack Query to a Flutter team, I describe it as "a family of auto-disposing async providers with a freshness policy and an offline queue".

### Q19. Your app makes too many requests: the backend team reports a spike every morning when users unlock their phones. How do you investigate and fix it?

The spike pattern suggests focus refetching: every app foreground triggers a background refetch of every stale active query, and with `staleTime: 0` everything is stale. I would confirm with request logs grouped by query key and by trigger, and reproduce locally by backgrounding and foregrounding with the network inspector open.

Fixes, in order: set a sensible global `staleTime` and per-domain policies so short app switches do not refetch; disable `refetchOnWindowFocus` for heavy queries that do not need it; make sure hidden tab screens are not subscribed (`subscribed: isFocused`) so only the visible screen's queries refetch; check for polling intervals that keep running; check for keys that include unstable values (timestamps, random ids), which create new cache entries and refetch constantly (a new object with the same contents is fine, because keys are hashed); and use a push-based update channel for truly live data. Then I would add a dashboard for requests per session by key so regressions are visible.

### Q20. How do you test components and hooks that use TanStack Query?

I create a fresh `QueryClient` per test with `retry: false` (so failing tests fail fast instead of waiting for backoff) and `gcTime: Infinity` (to avoid timers firing after the test), and wrap the component in `QueryClientProvider`. The network is mocked at the boundary, either with MSW handlers or by injecting a fake API client, never by mocking `useQuery` itself, because that skips the behaviour I want to test.

Then I test like a user: render, `await screen.findByText(...)` for the loaded state, trigger mutations with `userEvent`, and assert both the optimistic UI and the final state. For optimistic rollback, I make the mocked request fail and assert the UI returns to the previous value. For hooks, `renderHook` with the same wrapper. I also call `queryClient.clear()` after each test so no state leaks. Testing details are covered in the component testing topic.

## Problem solving

### Problem 1: Design the data layer for a ride app's trip screens

A ride-hailing app has: a trip history list (paginated), a trip detail screen, a receipt screen per trip, a live "current trip" screen during a ride (driver location every few seconds), and the ability to rate a trip and to report a lost item. Design the query keys, freshness policies, refetch strategy and invalidation for each action. Explain how live updates reach the cache.

#### Solution

```typescript
export const tripKeys = {
  all: ['trips'] as const,
  lists: () => [...tripKeys.all, 'list'] as const,
  list: (filter: { status: 'completed' | 'cancelled' | 'all' }) => [...tripKeys.lists(), filter] as const,
  detail: (id: string) => [...tripKeys.all, 'detail', id] as const,
  receipt: (id: string) => [...tripKeys.detail(id), 'receipt'] as const,
  current: () => [...tripKeys.all, 'current'] as const,
};

// Freshness per domain, decided with product and backend:
// - history list: 60 s (changes only when a trip ends or is rated)
// - detail: 5 min (immutable after completion, except rating)
// - receipt: Infinity (immutable once issued), refetched only if missing
// - current trip: driven by a socket; staleTime Infinity, the socket writes into the cache

export const currentTripQuery = () =>
  queryOptions({
    queryKey: tripKeys.current(),
    queryFn: ({ signal }) => api.get<CurrentTrip | null>('/trips/current', { signal }),
    staleTime: Infinity, // the socket keeps it fresh: focus and reconnect do not refetch, only an invalidation does
  });

// Live updates: the socket handler writes straight into the cache.
export function connectTripSocket(queryClient: QueryClient, socket: TripSocket) {
  socket.on('driverLocation', (loc) => {
    queryClient.setQueryData<CurrentTrip | null>(tripKeys.current(), (trip) => trip && { ...trip, driverLocation: loc });
  });
  socket.on('tripEnded', async (tripId) => {
    await queryClient.cancelQueries({ queryKey: tripKeys.current() }); // an older response must not bring the trip back
    queryClient.setQueryData(tripKeys.current(), null);
    void queryClient.invalidateQueries({ queryKey: tripKeys.lists() }); // the new trip appears in history
    void queryClient.prefetchQuery(receiptQuery(tripId));             // receipt ready when the user opens it
  });
  socket.on('reconnected', () => queryClient.invalidateQueries({ queryKey: tripKeys.current() })); // resync gaps
}
```

Actions:

- **Rate a trip**: optimistic update of `detail(id)` (rating appears instantly), rollback when the server refuses it, and in `onSettled` invalidate `tripKeys.lists()` because lists show the rating.
- **Report a lost item**: not optimistic (it creates a support case and should show real confirmation); on success, invalidate `detail(id)` if the detail shows open reports.
- **Logout**: `queryClient.clear()` and clear the persisted cache.

Why the live trip is not polled: driver location every few seconds by polling costs battery and requests per user; the socket pushes deltas and the cache is the single place screens read from. `staleTime: Infinity` stops focus refetches from fighting the socket, while invalidating on socket reconnection fills any gap. Location updates at high frequency should be throttled before writing to the cache (for example, every 1 second), and the map marker animation should interpolate natively rather than re-rendering React at socket frequency, which is covered in the animations topics.

### Problem 2: Find the bugs

```tsx
function ProductScreen({ productId, currency }: { productId: string; currency: string }) {
  const [product, setProduct] = useState<Product>();
  const { data } = useQuery({
    queryKey: ['product'],
    queryFn: () => fetch(`/products/${productId}?currency=${currency}`).then((r) => r.json()),
    gcTime: 60 * 60 * 1000,
  });
  useEffect(() => {
    if (data) setProduct(data);
  }, [data]);

  const addToCart = useMutation({
    mutationFn: () => api.post('/cart', { productId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['cart', 'items'] }),
  });

  return product ? <ProductView product={product} onAdd={addToCart.mutate} /> : <Spinner />;
}
```

#### Solution

1. **Key misses variables.** `['product']` does not include `productId` or `currency`, so every product screen shares one cache entry: opening product B shows product A's data from cache. Key: `['products', productId, { currency }]`.
2. **`gcTime` used to reduce refetches.** It only keeps unused data in memory; with the default `staleTime: 0`, every mount still refetches. Use `staleTime` for that.
3. **Copying into local state.** `useState` plus `useEffect` duplicates the cache, renders one frame late, and goes out of sync on refetch or invalidation (an invalidation that returns a price change updates `data` but `product` only after the effect, and if the query errors later `product` stays stale forever). Read `data` directly.
4. **No signal and no `res.ok` check.** The fetch is not cancellable, and a 500 response with an error body is parsed and shown as a product. Throw on non-OK responses so the query retries and then enters the error state. The relative URL is also wrong in React Native, where there is no page origin to resolve it against.
5. **`queryClient` not from context**, and `mutate` is passed directly to a prop that may pass an event argument as variables. Use `useQueryClient()` and wrap the callback.
6. **Spinner on missing data** but no error state: an error leaves the spinner forever.

```tsx
const productQuery = (productId: string, currency: string) =>
  queryOptions({
    queryKey: ['products', productId, { currency }],
    queryFn: async ({ signal }) => {
      const res = await fetch(`https://api.example.com/products/${productId}?currency=${currency}`, { signal });
      if (!res.ok) throw new ApiError(res.status, 'Product request failed');
      return (await res.json()) as Product;
    },
    staleTime: 60_000,
  });

function ProductScreen({ productId, currency }: { productId: string; currency: string }) {
  const queryClient = useQueryClient();
  const { data: product, isPending, refetch } = useQuery(productQuery(productId, currency));
  const addToCart = useMutation({
    mutationFn: () => api.post('/cart', { productId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['cart'] }),
  });

  if (isPending) return <Spinner />;
  if (!product) return <ErrorView onRetry={() => refetch()} />; // keeps cached data on screen if a refetch fails
  return <ProductView product={product} onAdd={() => addToCart.mutate()} adding={addToCart.isPending} />;
}
```

### Problem 3: Offline "save draft and post later" for a field app

Users write inspection notes in areas with no signal. Tapping "Submit" must show the note immediately in the list as "Pending", survive the app being killed, send automatically when the connection returns, never create duplicates, and show "Failed, tap to retry" if the server rejects it. Implement it with TanStack Query only.

#### Solution

```tsx
import type { Mutation } from '@tanstack/react-query';

// Startup, before rendering: defaults so restored mutations can run.
queryClient.setMutationDefaults(['notes', 'create'], {
  mutationFn: (note: NewNote) => api.post<Note>('/notes', note, { headers: { 'Idempotency-Key': note.clientId } }),
  // Retry network blips and 5xx; a 4xx is a real rejection and surfaces as an error at once.
  retry: (count, error) => count < 3 && !isRefused(error),
  retryDelay: (count) => Math.min(1000 * 2 ** count, 30_000),
  gcTime: Infinity, // keep failed notes until the user retries them (the default removes them after 5 minutes)
  onSuccess: (saved) => {
    queryClient.setQueryData<Note[]>(['notes'], (old = []) => [saved, ...old.filter((n) => n.id !== saved.id)]);
  },
  onSettled: () => queryClient.invalidateQueries({ queryKey: ['notes'] }),
});

// By default only paused mutations are persisted. Also keep notes that were in flight or had failed when the app died:
// persistOptions.dehydrateOptions.shouldDehydrateMutation = keepUnsent, and onSuccess={resumeNotes} on the provider.
export const keepUnsent = (m: Mutation) => m.state.status === 'pending' || m.state.status === 'error';
export const resumeNotes = () =>
  Promise.all(
    queryClient.getMutationCache().getAll()
      .filter((m) => m.state.status === 'pending')
      .map((m) => m.continue().catch(() => undefined)), // a failure shows in the list
  );

// Retry: drop the failed entry first, or the list would keep showing it next to the new one.
function retryNote(note: NewNote, send: (note: NewNote) => void) {
  const cache = queryClient.getMutationCache();
  const failed = cache.find({
    mutationKey: ['notes', 'create'],
    predicate: (m) => m.state.status === 'error' && (m.state.variables as NewNote).clientId === note.clientId,
  });
  if (!failed) return; // a second tap: already being sent again
  cache.remove(failed);
  send(note); // same clientId, so the server can recognise a duplicate
}

type NewNote = { clientId: string; inspectionId: string; text: string; createdAt: string };

export function useCreateNote() {
  return useMutation<Note, Error, NewNote>({ mutationKey: ['notes', 'create'] });
}

// The list merges server notes with pending and failed mutations, read from the mutation cache.
export function NotesList() {
  const { data: notes = [] } = useQuery({ queryKey: ['notes'], queryFn: fetchNotes });
  const queued = useMutationState({
    filters: { mutationKey: ['notes', 'create'], predicate: (m) => m.state.status !== 'success' },
    select: (m) => ({ note: m.state.variables as NewNote, status: m.state.status, failed: m.state.status === 'error' }),
  });
  const createNote = useCreateNote();

  return (
    <FlatList
      data={[
        ...queued.map((q) => ({ key: q.note.clientId, text: q.note.text, label: q.failed ? 'Failed, tap to retry' : 'Pending', retry: q.failed ? q.note : null })),
        ...notes.map((n) => ({ key: n.id, text: n.text, label: '', retry: null })),
      ]}
      keyExtractor={(row) => row.key}
      renderItem={({ item }) => (
        <Pressable disabled={!item.retry} onPress={() => item.retry && retryNote(item.retry, createNote.mutate)}>
          <Text>{item.text} {item.label}</Text>
        </Pressable>
      )}
    />
  );
}
```

How it meets each requirement: with `networkMode: 'online'` and NetInfo wired into `onlineManager`, a mutation started offline is **paused**, not failed, and appears immediately through `useMutationState` as pending. `PersistQueryClientProvider` persists paused mutations by default, and `keepUnsent` widens that to notes that were in flight or rejected; `setMutationDefaults` gives them back their function after a restart; `resumeNotes` in `onSuccess` sends the unanswered ones (`resumePausedMutations()` would skip those that were in flight). The `Idempotency-Key` header with a client-created id means a request that reached the server before the app died is not duplicated on resume. A server rejection puts the mutation in `error`, which the list shows with a retry that re-sends the same variables (same `clientId`, so still idempotent). Limits worth naming in an interview: the mutation cache is not a database (no querying, no conflict resolution, no partial edits), and it is written with a throttle, so a note submitted in the last second before a kill can be lost; for a real field-service product with many offline edits I would use SQLite with an outbox, covered in the offline-first sync topic.

## Recap

- Server state is a cache of data owned by a backend; most "global state" is server state. Keep it in a server-state cache, not a client store.
- TanStack Query v5: `QueryClient` and `QueryCache` hold `Query` entries keyed by hashed query keys; each `useQuery` is an observer; concurrent requests for a key are deduplicated.
- `staleTime` is freshness (default 0); `gcTime` is how long unused data stays in memory (default 5 minutes, formerly `cacheTime`). Set a mobile-friendly `staleTime` default.
- React Native needs adapters: `AppState` into `focusManager`, NetInfo into `onlineManager`; screen focus via `useFocusEffect`, hidden tabs via `subscribed: isFocused`.
- Design keys hierarchically with factories and `queryOptions`; include every variable; invalidate by prefix.
- `isPending` for first load, `isRefetching` for background, never block the UI on `isFetching`.
- Mutations: `setQueryData` when the response has the new entity, `invalidateQueries` when you cannot compute it; optimistic updates cancel queries, snapshot, apply, roll back, and resync.
- Infinite queries: `initialPageParam` required, guard `onEndReached`, use `maxPages` only when pages can load in both directions.
- Persistence: `PersistQueryClientProvider` with the async storage persister, `gcTime >= maxAge`, `buster` per app version, filter sensitive queries; paused mutations survive restarts with `setMutationDefaults` and `resumePausedMutations`.
- On logout, `queryClient.clear()` and clear the persisted cache.
