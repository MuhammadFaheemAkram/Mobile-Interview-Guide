---
title: Async Patterns, Cancellation and Races
summary: "Why a single-threaded app still has race conditions, and the patterns that fix them in React Native: effect cleanup, AbortController, latest-only requests, debounce and throttle, deduplication, optimistic updates with rollback, and ordering guarantees."
level: advanced
tags: [react-native, async, cancellation, abortcontroller, race-conditions, debounce, optimistic-updates, react-19]
checked: 2026-12-23
---

## Overview

JavaScript runs on one thread, so two pieces of JavaScript never touch the same variable at the same instant. That removes **data races**. It does not remove **race conditions**: bugs where the result depends on the order in which asynchronous operations finish. A search for "ca" that returns after the search for "cat", a profile screen that shows the previous user's data, a like counter that goes up twice, a token refresh that runs three times in parallel and logs the user out: every one of these happens in single-threaded code, because between any two `await`s the world can change.

Interviewers use these bugs to separate people who can write a `fetch` call from people who can ship a reliable app. A senior answer names the race precisely ("the responses can arrive out of order and the last one to arrive wins, not the last one requested"), picks the right tool (cancellation, ignoring stale results, serialising, deduplicating), and knows what the libraries already do so the team does not hand-roll it.

This topic covers why these races happen, how cancellation works in JavaScript (it is very different from Swift and Kotlin), and the standard patterns with React 19 and React Native 0.89 code. The underlying promise mechanics are in the "Promises and async/await" topic, effect basics in "useEffect and the Component Lifecycle", and server-state libraries in the TanStack Query topic.

> [!NOTE]
> **Coming from Flutter or iOS:** JavaScript has no structured concurrency. There is no task tree, no automatic cancellation of children, and a `Promise` cannot be cancelled at all. The nearest thing to a Swift `Task` handle plus `cancel()` is an `AbortController`: a cooperative cancellation token you pass down by hand, like a Dart `CancelToken` in Dio or a Kotlin `Job` you have to wire yourself. The nearest thing to SwiftUI's `.task(id:)` is a `useEffect` with a dependency array and a cleanup function that aborts.

## How it works under the hood

### Where the races come from

Every `await` splits a function into "before" and "after". Between them, the JS thread runs other tasks: other event handlers, other effects, other promise continuations. So code after an `await` cannot assume anything it read before the `await` is still true.

```mermaid
sequenceDiagram
  participant U as User
  participant C as SearchScreen
  participant API as Server
  U->>C: types ca
  C->>API: search ca
  U->>C: types cat
  C->>API: search cat
  API-->>C: results for cat
  C->>C: show cat results
  API-->>C: results for ca, slower
  C->>C: show ca results, wrong
```

The bug is not in either request. It is in the assumption that responses arrive in request order. Networks reorder (different servers, caches, retries), and so do local operations of different sizes. The same shape appears with any pair of async operations that write to the same state: two navigations, two pages of a list, a refresh and a mutation, a websocket message and a REST response.

The same thing in Swift terms is actor reentrancy: an actor method reads state, awaits, and writes state based on the old read, while another call ran in between. JavaScript simply has one global "actor".

### Promises cannot be cancelled

A `Promise` represents a result that will exist. It has no `cancel()` and no link back to the work that produces it. Calling nothing on it stops a network request. Two consequences:

1. **Ignoring is not cancelling.** If you "ignore" a stale result with a flag, the request still runs to completion, consumes bandwidth and battery, and its JSON is still parsed on the JS thread.
2. **Cancellation must be passed in, not reached out for.** The producer has to accept a cancellation signal when the work starts.

### AbortController and AbortSignal

`AbortController` is the standard cancellation token, available in React Native as a global.

| Piece | What it does |
| --- | --- |
| `const controller = new AbortController()` | Creates the token source |
| `controller.signal` | The token you pass to the work: `fetch(url, { signal })` |
| `controller.abort(reason?)` | Marks the signal aborted, stores the reason, fires `abort` listeners synchronously |
| `signal.aborted`, `signal.reason` | Polling, like Swift's `Task.isCancelled` |
| `signal.throwIfAborted()` | Throws the reason if aborted, like `Task.checkCancellation()` |
| `signal.addEventListener('abort', fn, { once: true })` | Like `withTaskCancellationHandler`'s `onCancel` |

What happens when you abort a `fetch`: the native request is cancelled (the `NSURLSessionTask` or OkHttp call is cancelled, so the bytes stop), and the promise from `fetch` (or from `response.json()` if the body is still streaming) rejects. React Native's own `fetch` rejects with an error whose `name` is `'AbortError'`, but Expo replaces the global `fetch` with its own (SDK 56 and later), which can reject with a `FetchError` when you abort before the response starts, so the reliable test is `signal.aborted`, not the error's name. Your code must treat an abort as "nobody needs this result", not as a failure to show the user.

Cancellation is still **cooperative**. Aborting does not interrupt running JavaScript; it rejects the operations that listen to the signal. A long loop in your own code must check `signal.aborted` itself, exactly like a Swift loop must check `Task.isCancelled`.

> [!WARNING]
> The static helpers `AbortSignal.timeout()` and `AbortSignal.any()`, and `signal.reason`, are part of React Native since 0.87. On older versions they are missing, so a library that supports those needs small helpers like the ones in the code examples below, which only need `AbortController`.

### Effects are your cancellation scopes

React gives you the closest thing to a structured scope: an effect and its cleanup.

- The effect starts work.
- The cleanup runs **before the effect runs again** (because a dependency changed) and **when the component unmounts**.
- So "abort in the cleanup" means: whenever the inputs change or the screen goes away, the previous operation is cancelled.

In development, Strict Mode mounts every component, runs its effects, runs their cleanups and runs the effects again. That deliberately exposes effects that start work without cancelling it: on every screen that mounts after the app's first render you will see two requests, the first aborted. It is a feature, not a bug.

Since React 18 there is no warning when you set state on an unmounted component; the update is simply ignored. That removed noise, not the problem: the request still ran, and if its result goes into a **global store** (Zustand, Redux, a cache) instead of component state, the stale write still lands.

### The pattern toolbox

| Problem | Pattern | Library that already does it |
| --- | --- | --- |
| Responses for old inputs overwrite newer ones | Abort the old request, or ignore results whose request id is not the latest ("latest only", RxJS `switchMap`) | TanStack Query (query keys, `signal` passed to `queryFn`), RTK Query |
| Too many requests while typing | **Debounce**: wait until input is quiet for N ms, then run once | `useDeferredValue` helps rendering, not requests; TanStack Pacer, lodash |
| Too many events per second (scroll, location, sensor) | **Throttle**: run at most once per N ms, with leading and or trailing call | lodash `throttle`, TanStack Pacer |
| The same request fired by three components | **Deduplicate**: share one in-flight promise per key | TanStack Query, RTK Query, Apollo |
| Three expired-token 401s refresh the token three times | **Single-flight**: the first caller starts the refresh, the rest await the same promise | Hand-written in the API client |
| UI must update before the server confirms | **Optimistic update** with snapshot and rollback | `useOptimistic` (React 19), TanStack Query `onMutate` and `onError` |
| Writes must reach the server in order | **Serial queue** per resource, with idempotency keys for retries | Outbox in the offline-sync layer |
| Two concurrent writers to the same record | **Versioning** (last write by version wins, or server rejects stale version) | Server-side, with ETags or version fields |

### Ordering guarantees you can and cannot rely on

You **can** rely on:

- Microtasks run in the order they were queued; promise callbacks registered on the same promise run in registration order.
- Within one event handler, React batches state updates and applies them in call order (updater functions run in order).
- `useActionState` runs queued actions **one after another**: a second dispatch waits for the first action's promise. That is a built-in serial queue for a component's actions.

You **cannot** rely on:

- Network responses arriving in request order, even to the same host.
- Two independent native module calls finishing in call order (they usually start in order on a shared queue, but most modules hand the real work to their own threads, so completion order is open).
- Websocket messages and REST responses about the same entity arriving in causal order.
- Timers firing on time when the JS thread is busy, or at all while the app is in the background.
- `setTimeout` callbacks with the same delay keeping their scheduling order: on Android, three or more that are due in the same millisecond can swap places.

### Transitions and async work in React 19

React 19 lets `startTransition` take an async function: the transition stays pending (`isPending` is `true`) until the function's promise settles, and state updates inside it are marked as non-urgent. One rule trips people up: **state updates after an `await` inside a transition are not automatically part of the transition** in React 19, so you wrap them in another `startTransition`. React may lift this limitation in a future version; until then, write the inner `startTransition` explicitly.

`useEffectEvent` (stable since React 19.2) solves a different race: an effect needs to read the latest value of some prop (a logger, a theme, a user id for analytics) without re-running when it changes. Reading it through an effect event avoids both the stale closure and the unnecessary resubscription.

## Code examples

### Fetching in an effect with cancellation

```tsx
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

type User = { id: string; name: string };
type State =
  | { status: 'loading' }
  | { status: 'success'; user: User }
  | { status: 'error'; message: string };

export function UserCard({ userId }: { userId: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });

    (async () => {
      try {
        const res = await fetch(`https://api.example.com/users/${userId}`, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const user = (await res.json()) as User;
        if (controller.signal.aborted) return; // an abort may not stop a body already read
        setState({ status: 'success', user });
      } catch (error) {
        // Superseded or unmounted: not an error. Check the signal, not error.name,
        // which differs between React Native's fetch and Expo's.
        if (controller.signal.aborted) return;
        setState({ status: 'error', message: String(error) });
      }
    })();

    // Runs when userId changes and on unmount: cancels the native request too.
    return () => controller.abort();
  }, [userId]);

  if (state.status === 'loading') return <ActivityIndicator />;
  if (state.status === 'error') return <Text>Could not load: {state.message}</Text>;
  return (
    <View>
      <Text>{state.user.name}</Text>
    </View>
  );
}
```

The effect callback itself is synchronous (React expects either nothing or a cleanup function back), so the async work goes in an inner async function. In a production codebase this component would use TanStack Query instead, which passes a `signal` to the query function and handles caching, deduplication and retries; hand-written effects like this are what you write in an interview to show you understand what the library does.

### Search as you type: debounce plus abort plus latest only

```tsx
import { useEffect, useState } from 'react';

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id); // a new keystroke cancels the pending update
  }, [value, delayMs]);
  return debounced;
}

type Result = { id: string; title: string };

export function useSearch(query: string) {
  const debouncedQuery = useDebouncedValue(query.trim(), 300);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (debouncedQuery.length < 2) {
      setResults([]);
      setError(null);
      return;
    }
    const controller = new AbortController();

    fetch(`https://api.example.com/search?q=${encodeURIComponent(debouncedQuery)}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<Result[]>;
      })
      .then((items) => {
        if (controller.signal.aborted) return; // the body may finish after the abort
        setResults(items);
        setError(null);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setError('Search failed');
      });

    // Abort is what makes it "latest only": an older response can no longer land.
    return () => controller.abort();
  }, [debouncedQuery]);

  return { results, error, isDebouncing: debouncedQuery !== query.trim() };
}
```

Three separate ideas cooperate: the debounce reduces the number of requests, the abort cancels the one that is no longer wanted, and because every superseded request is aborted, only the latest can call `setResults`. Remove the abort and the debounce still leaves a race whenever a response takes longer than 300 ms.

### Latest only without cancellation support

Some APIs (a native module, a third-party SDK) give you a promise but no way to cancel. Then you ignore stale results with a sequence number.

```typescript
// Wraps an async function so that only the result of the most recent call is delivered.
// Older calls resolve to { stale: true } instead of their value or their error.
export function latestOnly<Args extends unknown[], R>(fn: (...args: Args) => Promise<R>) {
  let latestCall = 0;

  return async (...args: Args): Promise<{ stale: false; value: R } | { stale: true }> => {
    const callId = ++latestCall;
    try {
      const value = await fn(...args);
      // Between the call and this line, newer calls may have started.
      return callId === latestCall ? { stale: false, value } : { stale: true };
    } catch (error) {
      if (callId !== latestCall) return { stale: true }; // nobody needs this failure either
      throw error;
    }
  };
}

// Usage
const geocodeLatest = latestOnly(NativeGeocoder.reverseGeocode);

async function onRegionChange(lat: number, lng: number) {
  const result = await geocodeLatest(lat, lng);
  if (result.stale) return;          // a newer region change is in flight
  setAddress(result.value);
}
```

This fixes correctness, not cost: the stale native calls still run. If they are expensive, combine it with throttling so fewer calls start.

### Single-flight token refresh

```typescript
// api/auth.ts: three requests get 401 at once; only one refresh must happen.
// tokenStore keeps the tokens in memory and mirrors them to secure storage:
// current() waits for the first load, peek() reads the in-memory copy synchronously.
const API = 'https://api.example.com';
let refreshInFlight: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  const refreshToken = await tokenStore.refreshToken();
  const res = await fetch(`${API}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  // Only a real rejection ends the session. A 5xx, a timeout or no network does not.
  if (res.status === 400 || res.status === 401) throw new AuthExpiredError();
  if (!res.ok) throw new Error(`Refresh failed: HTTP ${res.status}`);
  const { accessToken, refreshToken: next } = (await res.json()) as {
    accessToken: string;
    refreshToken: string;
  };
  await tokenStore.save(accessToken, next); // rotating refresh tokens: save both
  return accessToken;
}

export function getFreshAccessToken(failedToken: string | null): Promise<string> {
  // Someone already refreshed while this request was in flight: use that token.
  const current = tokenStore.peek();
  if (current && current !== failedToken) return Promise.resolve(current);
  // The check and the assignment happen in the same synchronous step, so no
  // other caller can slip in between them. No lock is needed on one thread.
  if (!refreshInFlight) {
    refreshInFlight = refreshAccessToken().finally(() => {
      refreshInFlight = null; // allow a new refresh next time, success or failure
    });
  }
  return refreshInFlight;
}

// Takes a path, not a URL, so the token can never be sent to another host.
export async function authorisedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await tokenStore.current();
  const res = await fetch(`${API}${path}`, withAuth(init, token));
  if (res.status !== 401) return res;

  const fresh = await getFreshAccessToken(token); // all concurrent 401s await the same promise
  return fetch(`${API}${path}`, withAuth(init, fresh)); // retry once; do not loop
}
```

Three details make this correct. The check-and-set is synchronous, so it is atomic on the JS thread: this is the JavaScript equivalent of a mutex, for free. And `.finally` clears the slot on failure as well as success, otherwise a failed refresh would be cached forever. And a request whose 401 arrives after the refresh has finished compares its old token with the current one and just retries, instead of refreshing again. With rotating refresh tokens, a double refresh is not just wasteful: the second refresh uses an already-rotated token, the server treats it as reuse, and revokes the session. That is the real-world bug this pattern prevents.

### Deduplicating identical in-flight requests

```typescript
const inFlight = new Map<string, Promise<unknown>>();

export function dedupe<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const promise = run().finally(() => inFlight.delete(key)); // never cache failures
  inFlight.set(key, promise);
  return promise;
}

// Three components mounting at once trigger one request.
const loadProduct = (id: string) =>
  dedupe(`product:${id}`, () => api.get<Product>(`/products/${id}`));
```

Deduplication and cancellation interact badly if you are not careful: if one of the three callers aborts, it must not abort the shared request that the other two still need. Libraries solve this with reference counting (cancel only when the last subscriber leaves). This is a good reason to use TanStack Query rather than writing your own cache.

### Optimistic like with `useOptimistic` and a serial action queue

```tsx
import { startTransition, useActionState, useOptimistic } from 'react';
import { Pressable, Text } from 'react-native';

type LikeState = { liked: boolean; count: number; error: string | null };

// Setting the same value twice changes nothing, so a repeated tap cannot count double.
const applyLike = (s: LikeState, liked: boolean): LikeState =>
  s.liked === liked ? s : { ...s, liked, count: s.count + (liked ? 1 : -1) };

export function LikeButton({ postId, initial }: { postId: string; initial: LikeState }) {
  // useActionState runs actions one after another: a second tap waits for the first.
  const [state, dispatch, isPending] = useActionState(
    async (prev: LikeState, nextLiked: boolean): Promise<LikeState> => {
      try {
        const saved = await api.setLike(postId, nextLiked); // server is the source of truth
        return { liked: saved.liked, count: saved.count, error: null };
      } catch (error) {
        // The server said no (a 4xx): keep the confirmed state, so the UI rolls back.
        if (isRejection(error)) return { ...prev, error: 'Could not update like' };
        // Timeout or offline: it may have been saved. Keep the user's choice, send it later.
        likeOutbox.put(postId, nextLiked);
        return applyLike({ ...prev, error: null }, nextLiked);
      }
    },
    initial,
  );

  // Shows the optimistic value while an action is pending, then reverts to `state`.
  const [optimistic, setOptimistic] = useOptimistic(state, applyLike);

  const onPress = () => {
    const nextLiked = !optimistic.liked;
    startTransition(() => {
      setOptimistic(nextLiked); // instant feedback
      dispatch(nextLiked);      // queued, runs after any earlier action
    });
  };

  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ busy: isPending }}>
      <Text>
        {optimistic.liked ? 'Liked' : 'Like'} {optimistic.count}
      </Text>
      {state.error ? <Text>{state.error}</Text> : null}
    </Pressable>
  );
}
```

Rollback is automatic here: the optimistic value only lives while the transition is pending. When the action returns, React shows `state`: the server's answer, the previous confirmed state plus an error when the server refused, or the user's choice when the outcome is unknown. A timeout is not a refusal, so it must not flip the heart back. Without React's help you write the same thing by hand: snapshot before, apply, restore the snapshot on failure, reconcile with the server's answer on success.

### Optimistic update with TanStack Query and cancellation of in-flight reads

```typescript
import { useMutation, useQueryClient } from '@tanstack/react-query';

type Todo = { id: string; title: string; done: boolean };

export function useToggleTodo(listId: string) {
  const queryClient = useQueryClient();
  const key = ['todos', listId] as const;

  return useMutation({
    mutationKey: ['toggleTodo', listId],
    scope: { id: `todos-${listId}` }, // requests of one scope run one after another
    mutationFn: (todo: Todo) => api.updateTodo(todo.id, { done: !todo.done }),

    onMutate: async (todo) => {
      // 1. Stop in-flight refetches so they cannot overwrite the optimistic value.
      await queryClient.cancelQueries({ queryKey: key });
      // 2. Apply the optimistic change. If the list is not cached, there is nothing to change.
      queryClient.setQueryData<Todo[]>(key, (old) =>
        old?.map((t) => (t.id === todo.id ? { ...t, done: !todo.done } : t)),
      );
    },

    onError: (_error, todo) => {
      // 3. Roll back only this change: restoring a snapshot of the whole list
      //    would also erase other toggles made in the meantime.
      queryClient.setQueryData<Todo[]>(key, (old) =>
        old?.map((t) => (t.id === todo.id ? { ...t, done: todo.done } : t)),
      );
    },

    onSettled: () => {
      // 4. Reconcile with the server, once the last pending toggle has finished:
      //    an earlier refetch would briefly show the later toggles as undone.
      if (queryClient.isMutating({ mutationKey: ['toggleTodo', listId] }) === 1) {
        return queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}
```

Step 1 is the one people forget. Without it, a refetch that started before the mutation can resolve after the optimistic update and put the old value back, which looks like the toggle "bounced".

### A keyed serial queue for ordered writes

```typescript
// Guarantees that writes for the same key run one at a time, in call order,
// while writes for different keys still run concurrently.
export class KeyedSerialQueue {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    // Chain after the previous task, whether it succeeded or failed.
    const next = previous.then(task, task);
    // Store a version that never rejects, so one failure does not poison the chain.
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key); // clean up idle keys
    });
    return next;
  }
}

// Usage: draft autosave per conversation must not reach the server out of order.
const drafts = new KeyedSerialQueue();
function saveDraft(conversationId: string, text: string) {
  return drafts.run(conversationId, () => api.saveDraft(conversationId, text));
}
```

This gives a per-key ordering guarantee like a serial `DispatchQueue` per conversation. It does not make retries safe on its own: if a request times out after the server applied it, retrying applies it twice. Pair it with an idempotency key per write.

### Timeout that actually cancels

```typescript
// Abort after `ms`, and also when an outer signal aborts. Only needs AbortController.
export function withTimeout(ms: number, outer?: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Timeout'));
  }, ms);

  const onOuterAbort = () => controller.abort(outer?.reason);
  if (outer?.aborted) onOuterAbort();
  else outer?.addEventListener('abort', onOuterAbort, { once: true });

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    },
  };
}

export async function fetchJson<T>(url: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const t = withTimeout(opts.timeoutMs ?? 15_000, opts.signal);
  try {
    const res = await fetch(url, { signal: t.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } catch (error) {
    // fetch reports both cases as an abort. A timeout is a real failure the user should
    // see; an abort by the caller is not, and the caller checks its own signal.
    if (t.timedOut() && !opts.signal?.aborted) throw new Error(`Timed out: ${url}`);
    throw error;
  } finally {
    t.dispose(); // no leaked timers or listeners
  }
}
```

Compare this with the common `Promise.race([fetch(url), sleep(15000).then(() => { throw ... })])`: the race rejects on time, but the request keeps running, and the timer keeps running after the fetch wins.

### Reading the latest value without re-running an effect

```tsx
import { useEffect, useEffectEvent } from 'react';

export function useChatConnection(roomId: string, theme: 'light' | 'dark') {
  // Reads the latest theme at the moment it is called, without being a dependency.
  const onConnected = useEffectEvent(() => {
    analytics.track('chat_connected', { roomId, theme });
  });

  useEffect(() => {
    const connection = chat.connect(roomId);
    connection.on('connected', () => onConnected()); // call it, do not hand it over
    return () => connection.disconnect();
  }, [roomId]); // changing the theme does not reconnect
}
```

Before React 19.2 people either added `theme` to the dependencies (reconnecting the socket on every theme change) or silenced the lint rule (and logged a stale theme). Effect events are the correct tool for "read the latest, react to only some changes".

## Pitfalls and interview traps

> [!TRAP]
> **`useEffect(async () => { ... })`.** An async function returns a promise, and React expects the effect to return nothing or a cleanup function. The cleanup is lost, so you cannot cancel; React warns, and throws a `TypeError` when it later calls the promise as the cleanup. Put the async work in an inner function and return a synchronous cleanup.

> [!TRAP]
> **"An `ignore` flag cancels the request."** It only drops the result. The request still runs, still costs battery and data, and its JSON is still parsed on the JS thread. Use `AbortController` when the API supports it, and the flag only when it does not.

> [!TRAP]
> **Showing "Aborted" as an error.** Aborting is the normal path when inputs change. In the `catch`, check `signal.aborted` and return quietly (`error.name === 'AbortError'` misses Expo's `fetch`, which rejects with a `FetchError`). Logging it to your crash reporter floods it with noise and hides real failures.

> [!TRAP]
> **Creating the debounced function inside render.** `const debounced = debounce(search, 300)` in the component body creates a new debouncer, with a new timer, on every render, so nothing is ever debounced. Debounce a value with a hook, or create the debounced function once (`useMemo` or a ref) and cancel it on unmount.

> [!TRAP]
> **`Promise.race` as a timeout.** It settles the outer promise on time but does not stop the losing operation, and the timer keeps running after the work wins. Use an `AbortController` that both the timer and the caller can trigger, and clear the timer in `finally`.

> [!TRAP]
> **Caching a rejected promise in a dedupe map or single-flight slot.** If the slot is only cleared on success, one failure poisons every later call. Clear it in `finally`.

> [!WARNING]
> Optimistic updates with concurrent mutations: if two toggles are in flight and the first fails, restoring "the snapshot taken before the first" also erases the second, which may succeed. Either serialise mutations per entity, roll back only the failed field, or refetch from the server on error instead of restoring a snapshot.

> [!TRAP]
> **"Setting state after unmount is a memory leak."** Since React 18 it is a no-op without a warning. The real costs are the wasted request and, if the result goes to a global store, a stale write that another screen then shows. Cancel in cleanup for those reasons.

> [!TRAP]
> **State updates after `await` inside `startTransition` in React 19.** They are not marked as part of the transition, so they render as urgent updates. Wrap them in another `startTransition(() => setState(...))`.

## Interview questions

### Q1. If JavaScript is single-threaded, how can a React Native app have race conditions?

Single-threaded removes data races: two pieces of JavaScript never read and write the same variable at the same instant, so there are no torn writes and no need for locks around plain variables. It does not remove race conditions in the broader sense: bugs where the outcome depends on the order in which asynchronous operations complete.

Every `await` is a point where the current function pauses and other tasks run. If a function reads some state, awaits a request, then writes state based on what it read, another task may have changed the state in between. And when several requests are in flight, they complete in whatever order the network or native code finishes them, not in the order they were started. Search results, profile switches, pagination and token refresh are the classic places this bites. In Swift terms it is actor reentrancy, with the whole JS thread as one actor.

### Q2. How does cancellation work in JavaScript compared with Swift or Kotlin?

There is no built-in task model. A `Promise` cannot be cancelled and has no link to the work that produces it. Cancellation is done with an explicit token, `AbortController` and its `AbortSignal`, which the caller creates and passes to every operation that should stop. `fetch` and many libraries accept a `signal`; aborting cancels the native request and rejects the promise (with an `AbortError` from React Native's own `fetch`, a `FetchError` from Expo's, so test `signal.aborted`).

It is cooperative like Swift's: aborting does not interrupt running JavaScript, it just sets the flag and fires listeners. Code checks `signal.aborted` or calls `signal.throwIfAborted()`, the equivalents of `Task.isCancelled` and `Task.checkCancellation()`. The big difference is propagation: Swift cancels child tasks automatically through the structured tree and Kotlin cancels child coroutines with their parent job; in JavaScript nothing propagates unless you pass the same signal, or a derived one, down by hand. That is why a codebase needs a convention, such as "every async function that does I/O takes an optional `signal` as its last parameter".

### Q3. What does this component get wrong, and how do you fix it?

```tsx
function Profile({ userId }: { userId: string }) {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    fetch(`${API_URL}/users/${userId}`)
      .then((r) => r.json())
      .then(setUser);
  }, [userId]);
  return <Text>{user?.name}</Text>;
}
```

It has a stale-response race. If `userId` changes from A to B while A's request is still in flight, both requests run, and whichever finishes last calls `setUser`. If A is slower, the screen shows user A while the prop says B. It also never cancels on unmount, so leaving the screen does not stop the request, and it keeps showing the previous user's name while the new one loads, which may leak data between accounts in a multi-profile app.

Fix: create an `AbortController` in the effect, pass its signal to `fetch`, abort it in the cleanup, return quietly in the catch when the signal is aborted, and reset `user` to `null` (or a loading state) when `userId` changes. Better still, use TanStack Query with `['user', userId]` as the key, which does all of this plus caching and deduplication.

### Q4. Debounce or throttle: what is the difference and when do you use each?

Debounce waits until the events stop for a quiet period, then runs once with the latest value. Typing in a search box is the textbook case: you want one request after the user pauses, not one per keystroke. Throttle runs at most once per interval while events keep coming. Scroll position, a location stream, a resize, a slider that drives an expensive preview: you want regular updates during the activity, just not 120 per second.

Both have leading and trailing options. A search debounce is trailing. A button that must not be double-tapped is a leading debounce or throttle (run the first tap, ignore the rest for 500 ms). A throttled scroll handler usually wants leading and trailing so the first and last positions are both reported. In React the important implementation detail is identity: the debounced function or timer must survive re-renders, so it lives in a hook with cleanup, never directly in the component body.

### Q5. Is debouncing enough to prevent out-of-order search results?

No. Debouncing reduces how many requests start; it does not control the order in which they finish. If the user types "ca", pauses for 300 ms (one request), types "t", pauses again (a second request), and the first is slower, it still arrives last and overwrites the correct results.

You need latest-only semantics on top: abort the previous request when a new one starts (the effect cleanup does this), or tag each request with an increasing id and drop responses that are not the latest. With TanStack Query, keying the query by the search term does it for you, because each term is a separate cache entry and the component only reads the entry for the current term.

### Q6. How do you implement a single-flight token refresh, and why does it matter with rotating refresh tokens?

Keep a module-level variable holding the in-flight refresh promise. When a request gets a 401, check the variable: if it is empty, start the refresh and store the promise; either way, await the stored promise and retry the original request once with the new token. Clear the variable in `.finally`, so a failed refresh can be retried later. Because the check and the assignment happen synchronously, no other caller can interleave between them: on one thread, that is atomic without a lock.

It matters because with rotating refresh tokens each refresh invalidates the old refresh token. If three parallel 401s each start a refresh, the second and third use a token that the first has already rotated. Many auth servers treat that as token theft and revoke the entire session, so the user is logged out at random, usually right after the app returns from the background with several requests queued. It also matters for correctness of retries: retry once, and if the refreshed token also gets a 401, return that error instead of looping. Sign the user out only when the refresh endpoint itself rejects the refresh token (400 or 401), never because the refresh timed out, hit a 5xx or found no network.

### Q7. What does this print, assuming each request takes the time in its comment?

```typescript
let current = '';
async function load(term: string, ms: number) {
  await new Promise<void>((r) => setTimeout(r, ms));   // simulated request
  current = term;
  console.log('set', term);
}
load('a', 300);
load('ab', 100);
load('abc', 200);
setTimeout(() => console.log('final', current), 400);
```

It prints `set ab` at about 100 ms, `set abc` at about 200 ms, `set a` at about 300 ms, then `final a` at 400 ms. All three calls start immediately, and each writes `current` when its own timer fires, so the writes happen in completion order, not call order. The most recent request, "abc", is overwritten by the oldest one.

It is the stale-response race in its smallest form. The fix is latest-only: give each call an id, and only write if it is still the latest, or abort the previous call when a new one starts.

### Q8. How do you deduplicate requests, and what goes wrong with deduplication plus cancellation?

Keep a map from a request key (method, URL, relevant parameters) to its in-flight promise. A caller asking for the same key while it is in flight gets the existing promise instead of starting a new request. Remove the entry when the promise settles, success or failure, so the map is a de-duplicator and not an accidental cache of errors.

The trouble is that the request is now shared. If one caller aborts because its screen unmounted, aborting the shared request would also fail the other callers who still need it. The correct approach is reference counting: each subscriber holds a lease, and the underlying request is cancelled only when the last subscriber releases. TanStack Query, RTK Query and Apollo all implement this, which is a big part of why hand-rolled data layers age badly.

### Q9. Walk me through a correct optimistic update with rollback.

Before the mutation: cancel any in-flight reads of the affected data, so a refetch that started earlier cannot overwrite the optimistic value when it resolves. Snapshot the current value. Apply the optimistic change to the cache or state so the UI updates immediately. Send the mutation.

On success, reconcile with the server's response, because the server may have changed other fields (a timestamp, a counter that includes other users' likes). On a real failure, roll back and tell the user in a non-blocking way; after a timeout the write may have gone through, so refetch or retry instead of assuming it failed. Finally, invalidate or refetch the affected data to converge with the server either way.

React 19's `useOptimistic` builds this into React: the optimistic value is shown only while the action or transition is pending, then React shows the real state, so rollback is automatic. TanStack Query does it in `onMutate`, `onError` and `onSettled`. The subtle part is concurrent mutations on the same entity: restoring a whole snapshot on one failure can erase another mutation's success, so either serialise mutations per entity, roll back only the field that failed, or refetch rather than restore.

### Q10. How does `useActionState` help with ordering?

`useActionState(action, initialState)` returns the current state, a dispatch function and an `isPending` flag. When you dispatch, React runs the action with the previous state and the payload, and the action's return value (or resolved promise value) becomes the new state. Crucially, dispatches are **queued**: if an action is still running, the next one waits for it to finish and receives its result as `prevState`.

That gives you a serial queue per component instance for free. A rapid double tap on "like" becomes two ordered actions, each seeing the result of the previous one, instead of two racing requests whose responses can arrive in either order. Combined with `useOptimistic`, the UI flips instantly on every tap while the server sees an ordered sequence. In React Native, where there are no form actions, you call the dispatch function inside `startTransition`; calling it outside a transition makes React warn.

### Q11. What is wrong with this debounce?

```tsx
function SearchBox() {
  const [text, setText] = useState('');
  const search = debounce((q: string) => api.search(q).then(setResults), 300);
  return <TextInput value={text} onChangeText={(t) => { setText(t); search(t); }} />;
}
```

Every keystroke calls `setText`, which re-renders the component, which creates a brand-new debounced function with its own timer. Each new function is called once and runs 300 ms later, so instead of one request after the user pauses there is one request per keystroke, just delayed. On top of that, the pending timers are never cancelled on unmount, and there is no protection against out-of-order responses.

Fix it by debouncing the value with a `useDebouncedValue` hook and fetching in an effect keyed on the debounced value with an abort in the cleanup, or by creating the debounced function once (`useMemo` with stable dependencies, or a ref) and cancelling it in an unmount cleanup. The hook version is easier to reason about and works naturally with latest-only cancellation.

### Q12. How do you guarantee that writes reach the server in order?

First decide what "in order" must mean. For a chat, messages in one conversation must be ordered, but two conversations are independent. For a document, edits to the same field are ordered. So the guarantee is usually per key.

On the client, a keyed serial queue chains each write on the previous write for the same key, so the next request starts only when the previous one settled. For robustness across app restarts, the queue is persisted as an outbox in local storage or SQLite, and processed in order when online. Retries need idempotency keys so a request that timed out after the server applied it is not applied twice. On the server, sequence numbers or versions let it reject or reorder out-of-order writes, which is the only real defence when multiple devices write. I would also point out what not to do: firing writes in parallel and hoping they arrive in order works on Wi-Fi in the office and fails on a train.

### Q13. How do you cancel work when the app goes to the background?

Listen to app state: `AppState.addEventListener('change', ...)`, or since React Native 0.89 the `useAppState()` hook. When the state becomes `background`, abort controllers for requests whose results are only useful on screen (search, previews), pause polling, and close sockets you do not need. When it becomes `active`, refetch stale data. TanStack Query does the second half if you wire `focusManager` to `AppState`.

Two caveats. Timers do not run reliably in the background, so a `setTimeout`-based timeout or debounce may fire late after resume; code must handle "the timer fired 20 minutes late". And work that must finish (uploading a photo the user just took, saving an edit) should not be cancelled on background: hand it to a background-capable native mechanism (a background `URLSession` upload, a WorkManager job) rather than keeping it in JavaScript, which iOS suspends within seconds. That is covered in "Offloading Work, Worklets and Background Tasks".

### Q14. What problem does `useEffectEvent` solve?

An effect re-runs whenever a dependency changes, and every value the effect reads must be a dependency. Sometimes an effect needs the latest value of something but should not re-run when it changes: a socket connection that logs the current theme on connect, an interval that reports the latest cart total, a subscription that calls the latest `onMessage` prop. The old options were bad: add the value to the dependencies and reconnect needlessly, or leave it out and read a stale value from the closure.

`useEffectEvent`, stable in React 19.2, creates a function that always sees the latest props and state when called, but is not reactive, so it is not a dependency. You call it from inside effects. It must not be passed to other components or called during render. It is the React-endorsed version of the "latest ref" pattern people used to hand-roll with `useRef` and `useLayoutEffect`.

### Q15. A teammate wraps every async call in `try/catch` and sets an `isMounted` ref to avoid races. What do you tell them?

That the `isMounted` ref is a workaround for a warning React removed in version 18, and it never fixed the real problem. It prevents setting state after unmount, but it does not cancel the work, does not handle the much more common case where the component stays mounted and its inputs change (the stale-response race), and spreads mutable flags through the codebase.

I would steer them to the effect-scoped pattern: an `AbortController` per effect run, aborted in the cleanup, with a `signal.aborted` check in the catch. For data fetching specifically, I would push for TanStack Query or RTK Query, because they solve stale responses, deduplication, caching, retries and focus refetching consistently, and code review can then focus on product logic.

### Q16. Senior: design the cancellation conventions for a large React Native codebase.

I would make cancellation part of the API shape rather than an afterthought. Every function that does I/O takes an optional `signal` as its last argument and passes it to everything it calls; a lint rule or review checklist flags `fetch` calls without a signal. The API client accepts a signal and composes it with a timeout signal, so every request has both. Server state goes through TanStack Query, which hands each `queryFn` a signal tied to the query's lifetime, so most screens never create a controller themselves.

For non-HTTP work, native modules that run long operations expose a cancellable API (a method returning an operation id and a `cancel(id)` method, or Nitro or Expo module functions that accept a cancellation object), so JavaScript can wire them to the same signal. Errors: cancelled calls are filtered centrally before logging, by checking the signal rather than the error's name. Background: a small app-state service aborts on-screen work on background and leaves outbox work to native background mechanisms. The payoff is predictable behaviour when users navigate fast, which is exactly when apps feel broken, and a crash reporter that is not full of cancellation noise.

### Q17. Senior: your chat app sometimes shows messages out of order and occasionally duplicates them after reconnecting. How do you approach it?

I would first map the sources of truth: messages arrive from REST pagination, from the websocket, and from the local outbox (messages the user sent). Out-of-order display usually means the UI is ordering by arrival time instead of a server-assigned sequence. Duplicates after reconnect usually mean the app refetches "latest messages" and also receives the same messages from the socket's replay, and merges them by appending instead of upserting by id.

The fixes: give every message a stable id (an id created on the device for outgoing messages, mapped to the server id on acknowledgement), store messages normalised by id so every source upserts instead of appends, sort by the server's sequence number with not yet acknowledged messages after them in send order (device timestamps are not reliable), and keep pending messages in a per-conversation serial outbox with idempotency keys so retries cannot create duplicates server-side. On reconnect, fetch "everything after the last sequence I have" rather than "the latest 50". Then add tests that deliver socket and REST events in adversarial orders, because these bugs only show under real network timing.

### Q18. Senior: when do you hand-write these patterns and when do you insist on a library?

Server state (fetching, caching, deduplication, background refetching, optimistic updates, pagination) I would almost always delegate to TanStack Query or RTK Query. The patterns look easy in a whiteboard version and are full of edge cases in production: reference-counted cancellation, refetch-on-focus wired to `AppState`, garbage collection of unused entries, retries with backoff, and invalidation after mutations. A team that hand-writes these ends up with five slightly different implementations.

I hand-write narrow primitives that a library does not own and that sit at the edges: the single-flight token refresh in the API client, a keyed serial queue for an outbox, a `latestOnly` wrapper around a native SDK that has no cancellation. These are small, testable in isolation with fake timers, and live in one shared module. In an interview, the senior signal is knowing both: being able to write the primitive on a whiteboard, and arguing for the library in a real codebase.

## Problem solving

### Problem 1: Fix the paginated list

This hook loads pages of orders for a filter. Users report duplicated rows after changing the filter quickly, and occasionally a page from the old filter appears under the new one. Find every race and rewrite the hook.

```tsx
function useOrders(filter: string) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [page, setPage] = useState(1);

  useEffect(() => {
    setOrders([]);
    setPage(1);
  }, [filter]);

  useEffect(() => {
    api.orders({ filter, page }).then((rows) => setOrders((prev) => [...prev, ...rows]));
  }, [filter, page]);

  return { orders, loadMore: () => setPage((p) => p + 1) };
}
```

#### Solution

Races and bugs:

1. **Stale pages land under the new filter.** A request for `(oldFilter, page 3)` that resolves after the filter changed appends old rows to the new list. Nothing cancels or ignores it.
2. **Duplicate first page.** When `filter` changes, the second effect runs immediately with the new filter and the old `page` (say 3), and then again after `setPage(1)` re-renders with page 1. The page-3 request for the new filter can append rows before page 1, or as well as it.
3. **Double `loadMore`.** Two quick calls (an `onEndReached` firing twice) increment the page twice before the first page arrives. If both land in one batch, the effect only ever sees the last value and page 3 is never requested; if not, both requests race and page 4 can be appended before page 3.
4. **Appending instead of upserting** turns any repeated delivery into visible duplicates.

A corrected version keys everything by the filter, cancels on change, guards against concurrent loads, and merges by id:

```tsx
import { useCallback, useEffect, useRef, useState } from 'react';

type Order = { id: string; createdAt: string; total: number };

export function useOrders(filter: string) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const nextPage = useRef(1);
  const loading = useRef(false);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (loading.current || !hasMore) return;    // one page at a time, in order
    loading.current = true;
    const signal = controller.current!.signal;
    const page = nextPage.current;
    try {
      const rows = await api.orders({ filter, page, signal });
      if (signal.aborted) return;
      nextPage.current = page + 1;
      setHasMore(rows.length > 0);
      setOrders((prev) => {
        const byId = new Map(prev.map((o) => [o.id, o]));
        for (const row of rows) byId.set(row.id, row);  // upsert, never blindly append
        return [...byId.values()];
      });
    } catch (e) {
      if (!signal.aborted) reportError(e); // the next loadMore asks for the same page again
    } finally {
      if (!signal.aborted) loading.current = false;
    }
  }, [filter, hasMore]);

  useEffect(() => {
    // New filter: new scope. Abort the old one and reset everything.
    controller.current?.abort();
    controller.current = new AbortController();
    nextPage.current = 1;
    loading.current = false;
    setOrders([]);
    setHasMore(true);
    return () => controller.current?.abort();
  }, [filter]);

  useEffect(() => {
    if (orders.length === 0 && hasMore) void load();  // first page for this filter
  }, [orders.length, hasMore, load]);

  return { orders, hasMore, loadMore: load };
}
```

In a real app I would replace all of this with TanStack Query's `useInfiniteQuery` keyed by `['orders', filter]`, which gives per-filter caches, ordered pages, cancellation and deduplicated `fetchNextPage` calls. Writing it by hand is the interview exercise; recognising that is the senior part.

### Problem 2: Implement `switchLatest`

Write `switchLatest(fn)` that wraps an async function taking an `AbortSignal` so that each new call aborts the previous one, and the returned promise of an aborted call rejects with an `AbortError`. It must work for native APIs that ignore the signal as well.

#### Solution

```typescript
export function switchLatest<Args extends unknown[], R>(
  fn: (signal: AbortSignal, ...args: Args) => Promise<R>,
) {
  let current: AbortController | null = null;

  const abortError = () => {
    const error = new Error('Superseded by a newer call');
    error.name = 'AbortError';
    return error;
  };

  return async (...args: Args): Promise<R> => {
    current?.abort();                         // cancel the previous call, if any
    const controller = new AbortController();
    current = controller;

    try {
      const result = await fn(controller.signal, ...args);
      // The underlying API may ignore the signal and resolve anyway: drop stale results.
      if (controller.signal.aborted) throw abortError();
      return result;
    } catch (error) {
      // Whatever an aborted call failed with, callers see one kind of error.
      throw controller.signal.aborted ? abortError() : error;
    }
  };
}

// Usage with fetch, which honours the signal:
const searchLatest = switchLatest((signal, q: string) =>
  fetch(`https://api.example.com/search?q=${encodeURIComponent(q)}`, { signal }).then(
    (r) => r.json() as Promise<string[]>,
  ),
);
```

The `signal.aborted` check after the `await` is what makes it safe for APIs that ignore cancellation: they still run, but their results can never be delivered. This is RxJS `switchMap` in ten lines.

### Problem 3: Make the cart total consistent

A cart screen lets users tap "+" quickly. Each tap calls `api.setQuantity(itemId, qty + 1)` and sets the result into state. Users see the quantity jump backwards during fast tapping, and the server sometimes ends up with a lower quantity than the screen shows. Explain the bugs and design a fix that keeps instant feedback.

#### Solution

The bugs:

- Each tap reads `qty` from the render it was created in. Two taps in the same frame both send `qty + 1` with the same `qty`, so the server receives "set 3" twice instead of 3 and then 4 (a stale closure plus a lost update).
- Requests run in parallel, so responses arrive in any order. If "set 4" returns before "set 3", the screen shows 4 and then jumps back to 3. The server may also apply them in the wrong order and end at 3.

The design:

1. **Separate the intent from the confirmed value.** Keep the confirmed server quantity in state and show an optimistic quantity on top (`useOptimistic`, or a local pending counter).
2. **Send intents, not snapshots, or send in order.** Either send "increment by 1" with an idempotency key (the server applies increments, so order matters less), or keep "set quantity" and serialise the writes per item with a keyed serial queue or `useActionState`, whose actions run one after another and see the previous result.
3. **Coalesce.** While a request is in flight, accumulate taps and send the latest desired quantity when it returns: ten fast taps become two requests, not ten.
4. **Reconcile.** When the last request returns, take the server's value as the truth, which also covers stock limits ("only 3 left").

```typescript
type Callbacks = { onConfirmed: (qty: number) => void; onError: (error: unknown) => void };

// Per-item coalescing writer: at most one request in flight, always sends the latest target.
export function createQuantityWriter(send: (itemId: string, qty: number) => Promise<number>) {
  const target = new Map<string, number>();
  const listener = new Map<string, Callbacks>();
  const inFlight = new Set<string>();

  async function flush(itemId: string) {
    if (inFlight.has(itemId)) return;            // the running loop will pick up the new target
    inFlight.add(itemId);
    while (target.has(itemId)) {
      const qty = target.get(itemId)!;
      target.delete(itemId);
      try {
        const confirmed = await send(itemId, qty);  // ordered: one at a time per item
        if (!target.has(itemId)) listener.get(itemId)?.onConfirmed(confirmed); // only the final answer
      } catch (error) {
        // A newer target goes out next anyway. Otherwise the UI must refetch the real quantity.
        if (!target.has(itemId)) listener.get(itemId)?.onError(error);
      }
    }
    inFlight.delete(itemId);
  }

  return (itemId: string, qty: number, callbacks: Callbacks) => {
    target.set(itemId, qty);
    listener.set(itemId, callbacks);             // the latest caller gets the answer
    void flush(itemId);
  };
}
```

The UI computes `qty + 1` from the optimistic value (or from a functional updater), so fast taps build on each other, and the writer guarantees ordered, coalesced delivery. If the last write fails or times out, `onError` refetches the cart rather than guessing which quantity the server kept.

## Recap

- One thread means **no data races but plenty of race conditions**: anything can change across an `await`, and async operations complete in any order.
- **Promises cannot be cancelled.** `AbortController` is the cooperative cancellation token; pass `signal` down explicitly, check `signal.aborted`, and treat an abort as a normal outcome.
- **Effects are cancellation scopes**: start work in the effect, abort in the cleanup, which runs on dependency change and unmount. Strict Mode's double invoke exposes missing cleanups.
- **Ignoring is not cancelling**: sequence ids fix correctness for APIs without cancellation, but the work still runs.
- **Debounce** for "after the user stops", **throttle** for "at most N per second"; neither fixes out-of-order responses on its own.
- **Single-flight** shared promises fix duplicate token refreshes; **deduplication** shares in-flight requests; clear both in `finally`.
- **Optimistic updates**: cancel in-flight reads, apply, roll back only your own change or reconcile; `useOptimistic` and TanStack Query's `onMutate` do it for you; beware concurrent mutations on one entity.
- **Ordering**: network responses are unordered; use keyed serial queues, `useActionState`'s queued actions, idempotency keys and server versions.
- React 19: updates after `await` in a transition need their own `startTransition`; `useEffectEvent` (19.2) reads the latest values without re-running effects.
