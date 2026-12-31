---
title: Promises & async/await
summary: Promise states and resolution, chaining, the four combinators, error handling, what async/await desugars to, unhandled rejections, cancellation with AbortController, retries and concurrency limits, mapped to Swift tasks and Dart Futures.
level: core
tags: [javascript, typescript, promises, async-await, abortcontroller, concurrency, error-handling]
checked: 2026-12-23
---

## Overview

The currency screen says "Rates not available" to a traveller who opened the app in flight mode. The phone has been online again for an hour, but "Try again" fails at once, and the server has not received a single request. Only closing the app helps.

```ts
let rates: Promise<Rates> | undefined;

function getRates(): Promise<Rates> {
  rates ??= fetchRates(); // one request, shared by all screens
  return rates;
}
```

The variable keeps the promise, and that promise was rejected on the plane. A promise settles only once, so every later `await` gets the same old error. Awaiting it again does not start the work again.

A **promise** is an object that stands for a value that is not ready yet. It starts **pending** and settles exactly once, either **fulfilled** with a value or **rejected** with a reason (usually an `Error`). Code subscribes to the outcome with `.then`, `.catch` and `.finally`, or, far more often today, with `await` inside an `async` function.

Networking calls, storage reads, permission requests and most Turbo Native Module methods return promises, and React 19's `use`, Actions and `useOptimistic` are built around them.

Interviewers use promises to test three things:

1. **The mechanism.** When the code inside a promise runs, when `.then` callbacks run, and what `await` turns into.
2. **Error handling.** Where a rejection goes, and why `return` and `return await` differ inside `try`.
3. **Control.** Parallel versus sequential work, concurrency limits, timeouts, retries and cancellation.

> [!NOTE]
> **Coming from Flutter or iOS:** a JavaScript `Promise` is almost exactly a Dart `Future`: eager, single-value, callbacks scheduled as microtasks, and an `async` function runs synchronously until its first `await`. `Promise.all` is `Future.wait`, and `Promise.withResolvers` plays the role of `Completer`. Unlike Swift, there is **no structured concurrency** and **no cooperative cancellation**: no child tasks cancelled with their parent, no `Task.isCancelled`. Cancellation is a separate object, `AbortSignal`, that you pass by hand.

The queues behind the callbacks are covered in the Event Loop, Microtasks & Timers topic, and races inside React effects in the Async Patterns, Cancellation & Races topic.

## How it works under the hood

### The three states and the word "resolved"

```mermaid
stateDiagram-v2
  [*] --> Pending
  Pending --> Fulfilled: "resolve with a plain value"
  Pending --> Rejected: "reject or throw"
  Pending --> LockedIn: "resolve with another promise"
  LockedIn --> Fulfilled: "that promise fulfils"
  LockedIn --> Rejected: "that promise rejects"
  Fulfilled --> [*]
  Rejected --> [*]
```

- **Pending**: no outcome yet.
- **Fulfilled** and **rejected** are the two **settled** states. Once settled, a promise never changes again: later calls to `resolve` or `reject` are ignored silently.
- **Resolved** is not a synonym for fulfilled. A promise is resolved once its fate is decided, which includes being **locked in** to another promise. `resolve(otherPromise)` does not fulfil with a promise object; it adopts the other promise's eventual state. A promise can therefore be resolved and still pending.

This adoption works with any **thenable**, an object that has a `then` method. That is how promises from different libraries interoperate, and also why a value with an accidental `then` property behaves strangely when you resolve with it.

### The constructor runs synchronously

```typescript
const p = new Promise<number>((resolve, reject) => {
  // This executor runs immediately, inside the constructor call.
  console.log('executor');
  resolve(42);
});
console.log('after constructor'); // prints after "executor"
```

The executor runs synchronously. If it throws, the promise is rejected with the thrown value. Only the **reactions** (`.then`, `.catch`, `.finally` callbacks and `await` continuations) are deferred.

### Reactions always run asynchronously, as microtasks

When a promise settles, each registered reaction becomes a **microtask** (a "job" in the specification). If you attach `.then` to a promise that is already settled, the reaction is still queued, never run inline. This guarantee ("Zalgo is never released") means a callback is never sometimes synchronous and sometimes asynchronous, which keeps ordering predictable.

The microtask queue is drained completely after each macrotask (a timer, an event, a native callback) before anything else runs. That is why promise callbacks beat `setTimeout(fn, 0)`, and why an endless chain of microtasks can starve rendering. The full model, including how Hermes and React Native's event loop run it, is in the Event Loop, Microtasks & Timers topic.

### Chaining: every `then` returns a new promise

`p.then(onFulfilled, onRejected)` returns a **new** promise whose fate depends on what the callback does:

| Callback does | Returned promise |
| --- | --- |
| Returns a plain value `v` | Fulfils with `v` |
| Returns a promise or thenable | Adopts its state (costs extra microtask ticks in the specification) |
| Throws `e` | Rejects with `e` |
| Callback missing for this outcome | Passes the outcome through unchanged |

The last row explains error propagation: a rejection skips every `.then` that has no rejection handler until it reaches a `.catch` (which is just `.then(undefined, onRejected)`). It is the promise equivalent of an exception unwinding the stack.

`.finally(fn)` runs `fn` for both outcomes with no argument, then **passes the original outcome through**. The only exception: if `fn` throws or returns a rejected promise, that rejection replaces the original outcome.

### What `async` and `await` compile to

An `async` function always returns a promise:

- `return value` fulfils it (a returned promise is adopted, as above).
- `throw error` rejects it. An `async` function never throws synchronously to its caller.
- The body runs **synchronously** up to the first `await`. That part executes inside the call, before the caller's next line.

`await x` converts `x` to a promise (`Promise.resolve(x)`), registers the rest of the function as a reaction, and returns control to the caller. When the promise settles, the continuation runs as a microtask: it either resumes with the value or throws the reason at the `await` line, so ordinary `try`/`catch` works.

Conceptually, an async function is a **generator plus a runner**. Older toolchains literally compile it that way, and React Native's default Babel preset still does in 0.89, although Hermes V1 can run async functions natively (the SDK 59 Expo preset leaves them to Hermes):

```typescript
// What you write
async function loadUser(id: string): Promise<User> {
  const res = await fetch(`/users/${id}`);
  return res.json();
}

// Roughly what it means: a generator that yields promises, driven by a runner
function loadUserDesugared(id: string): Promise<User> {
  return run(function* () {
    const res: Response = yield fetch(`/users/${id}`);
    return res.json();
  });
}

function run<T>(makeGen: () => Generator<unknown, T, any>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const gen = makeGen();
    function step(method: 'next' | 'throw', arg?: unknown) {
      let result: IteratorResult<unknown, T>;
      try {
        result = gen[method](arg);            // run until the next yield or return
      } catch (error) {
        reject(error);                        // a throw in the body rejects
        return;
      }
      if (result.done) {
        resolve(result.value);                // return fulfils (adopting promises)
        return;
      }
      Promise.resolve(result.value).then(     // "await": resume later, as a microtask
        (value) => step('next', value),
        (error) => step('throw', error),      // rejection is thrown at the yield
      );
    }
    step('next');
  });
}
```

The state machine keeps local variables alive across `yield`s, like Swift's async frame: the JavaScript thread is free between steps, and the function resumes later from where it left off. Unlike Swift, there is only one thread, so "where does it resume" is never a question: always on the JS thread, in a later microtask.

### Eager start and no cancellation

A promise is **eager**. By the time you hold one, the work has already started: calling `fetch(url)` or an async function begins the operation immediately, whether or not anyone ever awaits it. There is no handle with a `cancel()` method, and dropping the promise does not stop the work.

| | JavaScript Promise | Dart Future | Swift async |
| --- | --- | --- | --- |
| Starts | When created or called | When created or called | An async call runs only when awaited; `Task {}` and `async let` start immediately |
| Cancellation | None built in; pass an `AbortSignal` | None built in; `CancelableOperation` in `package:async` | Cooperative, built in, flows to child tasks |
| Parent and child relation | None | None | Structured: children cancelled and awaited with the scope |
| Unobserved failure | "Unhandled rejection" error or event | Uncaught error to the zone | Silently stored in the task |
| Threads | One JS thread | One isolate | Cooperative thread pool |

### Unhandled rejections

A rejection is **unhandled** if no rejection handler is attached by the time the runtime checks: after the microtask queue drains in browsers and Node, and after a short delay (100 ms to 2 seconds, depending on the error type) in React Native. The runtime tracks rejected promises without handlers and reports them; if a handler is attached later, the runtime may report that it was "handled late".

React Native turns on Hermes' promise rejection tracker in development builds only. There, an unhandled rejection shows up in LogBox as an error, "Uncaught (in promise, id: 0)" followed by the message (before 0.82 it was a warning, "Possible unhandled promise rejection"). In a release build it does **not** crash the app and, by default, nobody hears about it unless your crash reporter hooks rejection tracking (Sentry's React Native SDK does). This is a frequent source of "the button does nothing" bugs in production: an async handler threw, the promise rejected, nobody was listening.

### Cancellation with `AbortController`

The platform answer to cancellation is `AbortController`, borrowed from the web and available as a global in React Native:

- `const controller = new AbortController()` owns the right to cancel.
- `controller.signal` is the read-only token you pass down to anything cancellable.
- `controller.abort(reason?)` sets `signal.aborted = true` and fires an `abort` event once.
- Cancellable APIs check the signal and reject, by convention with an error whose `name` is `'AbortError'`. React Native's own `fetch` accepts `{ signal }` and does this. Expo (since SDK 56) replaces the global `fetch` with `expo/fetch`, which rejects with a `FetchError` whose `name` is not `'AbortError'`, so checking your own `signal.aborted` is the test that works everywhere.

It is **cooperative**, exactly like Swift: aborting does nothing unless the callee listens. Your own async functions must check `signal.aborted` between steps and pass the signal to every inner call.

> [!WARNING]
> `AbortSignal.timeout()`, `AbortSignal.any()`, `signal.reason` and `signal.throwIfAborted()` are in React Native core only since 0.87, which brought its own `AbortController`. Up to 0.86 the core used the older `abort-controller` package, which lacks all four, so a library or app that supports those versions needs a small helper. Even in 0.89, React Native's `fetch` always rejects with a plain `AbortError` and ignores `signal.reason`, so a timeout signal does not surface as a `TimeoutError`. `DOMException` became a global in React Native 0.89; older versions need another way to build an `AbortError`.

### The combinators

| Combinator | Settles when | Result | Typical use |
| --- | --- | --- | --- |
| `Promise.all(ps)` | All fulfil, or the **first** rejects | Array of values in input order, or the first reason | Independent requests that are all required |
| `Promise.allSettled(ps)` (ES2020) | All settle | Array of `{ status, value }` or `{ status, reason }` | Best-effort batches, partial success |
| `Promise.race(ps)` | The **first** settles, either way | That value or reason | Timeouts, first response wins |
| `Promise.any(ps)` (ES2021) | The first **fulfils**, or all reject | That value, or `AggregateError` with all reasons | Fallback mirrors, "any one server works" |

None of them cancels the losers. When `Promise.all` rejects early or `Promise.race` picks a winner, the other operations keep running and their results are ignored. If they should stop, pass them a shared `AbortSignal` and abort it.

```mermaid
flowchart LR
  A["Promise.all"] --> B{"Any rejection?"}
  B -->|"Yes, first one"| C["Reject with that reason, others keep running"]
  B -->|"No"| D["Fulfil with all values in input order"]
  E["Promise.allSettled"] --> F["Always fulfils with one outcome per input"]
```

Newer standard helpers worth knowing: `Promise.withResolvers()` (ES2024) returns `{ promise, resolve, reject }` without the constructor callback, and `Promise.try(fn)` (ES2025) runs a function that may throw or return a promise and always gives back a promise. Babel transforms syntax, not built-ins, so check that the Hermes version shipped with your React Native implements a recent built-in, or polyfill it, before depending on it.

## Code examples

### Sequential versus parallel

```typescript
type Profile = { id: string; name: string };
type Order = { id: string; total: number };

declare function getProfile(userId: string): Promise<Profile>;
declare function getOrders(userId: string): Promise<Order[]>;

// Sequential: the second request does not start until the first finishes.
// Total time is the sum. Correct only when the second needs the first's result.
async function loadSequential(userId: string) {
  const profile = await getProfile(userId);
  const orders = await getOrders(userId);
  return { profile, orders };
}

// Parallel: both start immediately (promises are eager), then we wait for both.
// Total time is the slowest of the two. Fails fast if either rejects.
async function loadParallel(userId: string) {
  const [profile, orders] = await Promise.all([getProfile(userId), getOrders(userId)]);
  return { profile, orders };
}

// Parallel without Promise.all: start first, await later.
// Works, but if `orders` rejects while we await `profile`,
// that rejection is briefly unhandled and may be reported.
async function loadParallelRisky(userId: string) {
  const profilePromise = getProfile(userId);
  const ordersPromise = getOrders(userId);
  return { profile: await profilePromise, orders: await ordersPromise };
}
```

Prefer `Promise.all` (or `allSettled`) for parallel work: it attaches handlers to every promise at once, so nothing is ever unhandled.

### Partial success with `allSettled`

```typescript
type Widget = { id: string; title: string };
declare function loadWidget(id: string): Promise<Widget>;

async function loadDashboard(ids: string[]) {
  const results = await Promise.allSettled(ids.map((id) => loadWidget(id)));

  const widgets: Widget[] = [];
  const failures: { id: string; reason: unknown }[] = [];

  results.forEach((result, index) => {
    // TypeScript narrows the union on `status`
    if (result.status === 'fulfilled') widgets.push(result.value);
    else failures.push({ id: ids[index], reason: result.reason });
  });

  if (failures.length > 0) {
    reportNonFatal('dashboard_partial_failure', { count: failures.length });
  }
  return { widgets, failures };
}

declare function reportNonFatal(name: string, data: Record<string, unknown>): void;
```

### Wrapping a callback API, once

```typescript
// A hypothetical callback-style SDK: callback(error, result)
declare function legacyGeocode(
  address: string,
  callback: (error: Error | null, result?: { lat: number; lng: number }) => void,
): void;

function geocode(address: string): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    legacyGeocode(address, (error, result) => {
      // resolve/reject may be called many times by a buggy SDK:
      // only the first call has any effect, which protects us.
      if (error) reject(error);
      else if (!result) reject(new Error('Empty geocode result'));
      else resolve(result);
    });
  });
}

// ES2024 alternative when the resolve and reject functions must escape the callback
function deferred<T>() {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return { promise, resolve, reject };
}
```

`new Promise` is for wrapping non-promise APIs only. Wrapping something that already returns a promise is the "explicit construction anti-pattern": it adds noise and usually loses rejections.

### Cancellable sleep and a cancellable async function

```typescript
// Portable AbortError: works with or without a DOMException global.
export function abortError(message = 'Aborted'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

// Before React Native 0.87 signals have no `reason`, so fall back to our own error.
function reasonOf(signal: AbortSignal): unknown {
  return (signal as AbortSignal & { reason?: unknown }).reason ?? abortError();
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(reasonOf(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(reasonOf(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);  // avoid leaking the listener
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// A multi-step operation that honours cancellation between steps
type Upload = { id: string };
declare function createUpload(signal: AbortSignal): Promise<Upload>;
declare function sendChunk(upload: Upload, index: number, signal: AbortSignal): Promise<void>;

export async function uploadAll(chunkCount: number, signal: AbortSignal) {
  const upload = await createUpload(signal);           // pass the signal down
  for (let i = 0; i < chunkCount; i++) {
    if (signal.aborted) throw reasonOf(signal);         // check between steps
    await sendChunk(upload, i, signal);
  }
  return upload.id;
}
```

### A timeout that actually stops the request

```typescript
// Promise.race alone only stops *waiting*; the request keeps running.
// Aborting stops the request itself.
export async function fetchWithTimeout(
  url: string,
  ms: number,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);

  // Forward an outer signal, if the caller passed one.
  const outer = init.signal;
  const forward = () => controller.abort();
  if (outer?.aborted) controller.abort();
  outer?.addEventListener('abort', forward, { once: true });

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    // Ask the signals, not the error's name: expo/fetch does not throw an 'AbortError'.
    if (outer?.aborted) throw abortError();
    if (controller.signal.aborted) {
      throw new Error(`Request timed out after ${ms} ms`); // distinguish timeout from cancel
    }
    throw error;
  } finally {
    clearTimeout(timer);                                  // always clean up
    outer?.removeEventListener('abort', forward);         // the body is not covered from here on
  }
}
```

Note the `return await` inside `try`: without `await`, the function would return the pending promise, leave the `try` block immediately, run `finally` (clearing the timer) before the request finished, and never convert the abort into a timeout error.

### Using it from a React Native component

```tsx
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';

type Article = { id: string; title: string };

export function ArticleTitle({ id }: { id: string }) {
  const [article, setArticle] = useState<Article | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    (async () => {
      setArticle(null);                                      // never show the previous id's data
      setError(null);
      try {
        const res = await fetchWithTimeout(`https://api.example.com/articles/${id}`, 10_000, {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);  // fetch does not reject on 4xx/5xx
        const data = (await res.json()) as Article;
        if (controller.signal.aborted) return;              // id changed while reading the body
        setArticle(data);
      } catch (e: unknown) {
        if (controller.signal.aborted) return;              // unmounted or id changed: ignore
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    // Cleanup runs on unmount and before the effect re-runs for a new id.
    return () => controller.abort();
  }, [id]);

  if (error) return <Text>{error}</Text>;
  if (!article) return <ActivityIndicator />;
  return <Text>{article.title}</Text>;
}
```

The async work lives in an inner function because an effect callback must return a cleanup function or nothing, not a promise. Effects and their races are covered in depth in the useEffect & the Component Lifecycle topic; in production this kind of fetching usually moves to TanStack Query.

## Pitfalls and interview traps

> [!TRAP]
> "`await` makes the code run in the background." No. There is one JavaScript thread. `await` only lets other queued work run while the promise is pending. A CPU-heavy loop inside an `async` function blocks the JS thread exactly as if it were synchronous, and the UI stops responding to touches that need JS.

> [!TRAP]
> `array.forEach(async (item) => { await save(item); })` does not wait for anything. `forEach` ignores the returned promises, so the code after it runs immediately, and any rejection is unhandled. Use `for...of` with `await` for sequential work, or `await Promise.all(array.map(...))` for parallel work.

> [!TRAP]
> `return promise` versus `return await promise` inside `try`/`catch`/`finally`. Without `await`, the function leaves the `try` block before the promise settles, so its rejection is not caught there and `finally` runs too early. Outside a `try`, the two are equivalent apart from stack traces, and `return await` gives better async stack traces in most engines.

> [!TRAP]
> "`Promise.all` cancels the other requests when one fails." It does not cancel anything; it stops waiting. The other requests finish, use bandwidth and may still write to state or storage. Share an `AbortController` and abort it in the `catch` if they must stop.

> [!TRAP]
> `fetch` does not reject on HTTP errors. A 404 or 500 fulfils with a `Response` whose `ok` is `false`. It rejects only on network failure, abort, or an invalid request. Every API layer must check `res.ok` or `res.status`.

> [!WARNING]
> Floating promises: calling an async function without `await`, `.catch` or `void` is how rejections vanish in production. Enable `@typescript-eslint/no-floating-promises` and `@typescript-eslint/no-misused-promises` (the latter catches an async callback where a `void` one is expected, such as `forEach`; it does not flag `onPress={async () => ...}` in React Native, whose types let `onPress` return `unknown`, so handle errors inside the handler), and route fire-and-forget work through a helper that logs.

> [!TRAP]
> `Promise.race([request, timeout])` "times out" the request. It only stops waiting for it. The request keeps running, and if it later rejects with nobody listening, it becomes an unhandled rejection. Abort the underlying work on timeout.

> [!TRAP]
> `new Promise(async (resolve, reject) => { ... })`. An async executor's thrown errors become a rejection of the executor's own promise, which nobody observes, so the outer promise stays pending forever. Never make the executor async.

## Interview questions

### Q1. What is a promise, and what are its states?

A promise is an object representing the eventual result of an asynchronous operation. It has three states: pending, fulfilled with a value, or rejected with a reason. Fulfilled and rejected are both "settled", and settling happens exactly once: later calls to resolve or reject are ignored.

There is a subtlety people get wrong: "resolved" is not the same as "fulfilled". If you resolve a promise with another promise or any thenable, the first promise locks in to the second and follows it. It is resolved, because its fate is decided, but still pending until the inner one settles. That adoption mechanism is also what lets `async` functions return promises and have them flattened, so you never get a `Promise<Promise<T>>` at runtime.

In React Native almost every async API, from `fetch` to Turbo Native Module methods declared as returning `Promise<T>`, hands you one of these, so this is the async model for the whole app.

### Q2. When does the code inside `new Promise(...)` run, and when do `.then` callbacks run?

The executor function runs synchronously, inside the constructor, before the next line of the caller. If it throws, the promise is rejected with that error.

The callbacks registered with `then`, `catch` and `finally`, and the continuation after an `await`, never run synchronously. When the promise settles, each reaction is queued as a microtask. Even if the promise is already settled when you call `.then`, the callback is queued, not called inline. Microtasks run after the current synchronous code finishes and before the next macrotask, such as a timer or a native event. That guarantee makes ordering predictable: a callback is never sometimes sync and sometimes async.

### Q3. What does this print?

```javascript
console.log('1');
setTimeout(() => console.log('2'), 0);
Promise.resolve().then(() => console.log('3'));
(async () => {
  console.log('4');
  await null;
  console.log('5');
})();
new Promise((resolve) => {
  console.log('6');
  resolve();
}).then(() => console.log('7'));
console.log('8');
```

It prints `1 4 6 8 3 5 7 2`.

The synchronous pass prints 1, schedules the timer, queues the reaction that prints 3, then calls the async function, whose body runs synchronously up to the `await`, so 4 prints, and the continuation is queued. The promise executor runs synchronously, printing 6, and resolving queues the reaction for 7. Then 8 prints. The call stack is now empty, so the microtask queue drains in order: 3, 5, 7. Only then does the event loop take the next macrotask, the timer, which prints 2. The key rules are: executors and async function bodies up to the first `await` are synchronous, and all microtasks run before any timer.

### Q4. What does an `async` function compile to, and what happens at an `await`?

An `async` function always returns a promise. Its body runs synchronously until the first `await`. At `await x`, the engine converts `x` to a promise, registers the rest of the function as a reaction on it, and returns control to the caller, which receives the still-pending promise. When `x` settles, the continuation runs as a microtask: either `await` evaluates to the value, or the rejection reason is thrown at that line, which is why `try`/`catch` works.

Conceptually it is a generator driven by a runner: each `await` is a `yield` of a promise, and the runner calls `next(value)` or `throw(error)` when it settles. Older toolchains compile it exactly that way, and React Native's Babel preset still lists async functions among its transforms. Local variables survive across awaits because the generator's frame is kept on the heap, much like Swift's async frame. The difference from Swift is that there is one JS thread, so resumption is always on that thread; there is no executor or actor hop to reason about.

### Q5. Are JavaScript promises lazy or eager? How does that compare with Swift and Dart?

Eager. The operation starts when the promise is created or when the async function is called, whether or not anybody ever awaits it. `fetch(url)` sends the request on that line.

Dart Futures are the same. Swift is different in a useful way: calling an async function requires `await` at the call site, so nothing starts until you are actually waiting, and concurrency is introduced explicitly with `async let`, task groups or `Task {}`. In JavaScript, concurrency is introduced simply by not awaiting yet.

The practical consequences: to run things in parallel you start them all and then await them together; to run them in sequence you must await each before starting the next; and if you want a lazy, retryable operation, you pass a function that creates the promise (`() => fetch(url)`), not the promise itself. Retry helpers and concurrency pools always take factories for that reason.

### Q6. Compare `Promise.all`, `allSettled`, `race` and `any`.

`Promise.all` waits for every input to fulfil and gives back their values in input order, regardless of completion order. It rejects as soon as any input rejects, with that first reason. It is for independent operations that are all required.

`Promise.allSettled` never rejects. It waits for everything and returns one record per input, `{ status: 'fulfilled', value }` or `{ status: 'rejected', reason }`. It is for best-effort batches: load all dashboard widgets and render what succeeded.

`Promise.race` settles with whichever input settles first, success or failure. Its classic use is a timeout.

`Promise.any` fulfils with the first success and only rejects if everything rejects, with an `AggregateError` holding all reasons. Use it for redundant sources, such as trying two CDN mirrors.

The trade-off nobody mentions unless asked: none of them cancels the others. Losers keep running. If they must stop, they need a shared `AbortSignal` that you abort once you have your answer.

### Q7. What is wrong with this code?

```typescript
async function syncAll(items: Item[]) {
  items.forEach(async (item) => {
    await api.save(item);
  });
  showToast('All saved');
}
```

`forEach` calls the async callback for each item and discards the returned promises. So all saves start at once, `syncAll` does not wait for any of them, the toast appears immediately, and if any save rejects nobody handles it: it becomes an unhandled rejection, and `syncAll`'s own promise fulfils as if everything worked.

The fix depends on what you want. If order matters or the server cannot take parallel writes, use `for (const item of items) { await api.save(item); }`. If parallel is fine, `await Promise.all(items.map((item) => api.save(item)))`. If there are hundreds of items, neither is right: use a concurrency limit, such as five in flight at a time, so you do not flood the network or the server. The `@typescript-eslint/no-misused-promises` rule catches this pattern.

### Q8. Explain the difference between `return promise` and `return await promise`.

Outside a `try` block they behave the same: the async function's promise adopts the returned promise. (There are micro differences: `return await` usually gives better async stack traces, and in spec-compliant engines adoption of a returned promise costs a couple of extra microtask ticks.)

Inside `try`/`catch`/`finally` they are different. With `return promise`, the function returns while the promise is still pending, so execution leaves the `try` block. If the promise later rejects, the local `catch` never sees it, and `finally` has already run, perhaps releasing a lock, clearing a timeout or hiding a spinner too early. With `return await promise`, the function waits inside the `try`, so the `catch` and `finally` behave as written.

So my rule is: always `return await` inside `try`. The `@typescript-eslint/return-await` rule with the `in-try-catch` option enforces exactly that.

### Q9. What does this print, and in what order?

```typescript
async function fails(): Promise<string> {
  throw new Error('boom');
}
async function a() {
  try { return fails(); } catch { return 'a caught'; }
}
async function b() {
  try { return await fails(); } catch { return 'b caught'; }
}
a().then(console.log, (e: Error) => console.log('a rejected:', e.message));
b().then(console.log, (e: Error) => console.log('b rejected:', e.message));
```

In Node and browsers it prints `b caught`, then `a rejected: boom`. On Hermes in React Native 0.89 the same two lines come in the opposite order.

`b` awaits inside the `try`, so the rejection is thrown at the `await` and caught, and `b` fulfils with `'b caught'`. `a` returns the rejected promise without awaiting it, so the `try` block has already been left when the rejection arrives; `a`'s promise adopts it and rejects with `boom`. The order is because adopting a returned promise takes extra microtask ticks (the engine has to call `then` on it first), while `b`'s path is shorter, so in a spec-compliant engine `b` settles first. Hermes adopts its own promises without those ticks, so there `a` settles first. The important part for an interviewer is the first half: the catch in `a` is dead code.

### Q10. How do errors propagate through a promise chain? Where should `.catch` go?

Each `.then` returns a new promise. If a callback throws, or returns a rejected promise, the new promise rejects. A rejection skips every subsequent `.then` that has no rejection handler, until it reaches a `.catch` or a second argument to `.then`, just like an exception unwinding stack frames until a `catch`. After a `.catch` handles it, the chain continues as fulfilled with whatever the handler returned, so a catch that returns nothing turns the result into `undefined`.

Placement matters. `.then(onOk, onErr)` does not catch errors thrown by `onOk`, because `onErr` is attached to the previous promise. `.then(onOk).catch(onErr)` catches both. A catch in the middle of a chain is a recovery point: provide a fallback value and continue. A catch at the end is the boundary where you log or show an error.

In application code I keep the catch at the boundary that knows what to do: the API layer maps transport errors into typed domain errors, and the screen or the data library decides what the user sees. Catching and swallowing deep inside utilities is how errors disappear.

### Q11. What happens to an unhandled promise rejection in React Native?

A rejection is unhandled when no rejection handler has been attached by the time the runtime checks. React Native enables Hermes' promise rejection tracking in development builds only, where you see a LogBox error, "Uncaught (in promise, id: 0)", with the message (a "Possible unhandled promise rejection" warning before 0.82). In a release build the app does not crash; the error is simply lost unless your crash reporting SDK hooks the tracker, which Sentry and similar SDKs do.

That makes unhandled rejections a silent failure mode: a `Pressable` handler calls an async function, it throws, and the user sees nothing happen. My defences are: the `no-floating-promises` lint rule; a small `runSafely(promise, context)` helper for genuine fire-and-forget calls that catches and reports; error states owned by a data library like TanStack Query for fetching; and making sure the crash reporter records unhandled rejections as non-fatal events with source maps, so they show up in release health dashboards.

### Q12. How do you cancel a promise?

You cannot cancel the promise itself: it is a read-only view of a result. You cancel the **operation** that produces it, and the standard tool is `AbortController`. You create a controller, pass `controller.signal` to everything cancellable, and call `controller.abort()`. `fetch` listens to the signal and rejects, with an `AbortError` in React Native core and a `FetchError` in Expo. Your own functions must cooperate: check `signal.aborted` between steps, pass the signal to inner calls, and register an `abort` listener to clear timers or close sockets.

Compared with Swift, it is the same cooperative idea but manual: there is no implicit current task, so the signal is an explicit parameter, and nothing propagates automatically from parent to child. Compared with Dart, it is similar to passing a cancellation token, since Dart futures are not cancellable either.

Two practical points. Treat a cancellation as a normal outcome, not a user-facing error: check your own `signal.aborted` and filter it out before showing messages or reporting. And in React, create the controller inside an effect and abort it in the cleanup, so leaving the screen or changing the query cancels the stale request.

### Q13. How do you implement a timeout for an async operation?

The naive answer is `Promise.race([operation, timeoutPromise])`. It works for the caller, who stops waiting, but the operation keeps running, keeps using the network, and may reject later with nobody listening.

A proper timeout aborts the work. For `fetch`, create an `AbortController`, `setTimeout(() => controller.abort(), ms)`, pass the signal, and clear the timer in `finally`. If the caller also passed a signal, combine them, because the request should stop on either. `AbortSignal.any` and `AbortSignal.timeout` do this on the web and in React Native core since 0.87; for older versions I write a small helper.

I also distinguish a timeout from a user cancel in the error I throw, because the UI handles them differently: a timeout may be retried or shown as "slow connection", a cancel is silent.

### Q14. How would you add retries with exponential backoff?

Retries take a **factory**, a function that creates a fresh promise for each attempt, because a promise represents one attempt that has already started. For each attempt: run it; on success return; on failure decide whether the error is retryable; if so, wait and try again up to a maximum.

The details that make it production-grade:

- **Only retry what is safe.** Network errors, timeouts, 408, 429 and 5xx responses, yes. Other 4xx errors, no. Non-idempotent requests (a payment) only with an idempotency key the server honours.
- **Exponential backoff with jitter**: base delay times two to the attempt, capped, with random jitter, so thousands of phones that lost connectivity together do not retry in lockstep and hammer the backend.
- **Respect `Retry-After`** when the server sends it.
- **Honour cancellation**: the wait between attempts must be abortable, and an `AbortError` is never retried.
- **Budget**: a maximum total time, not just a count, so the user is not left waiting a minute.

On mobile I also make retries aware of connectivity: if the device is offline, pause and resume on reconnect rather than burning attempts. Libraries like TanStack Query implement this policy for reads, and for writes it belongs in an outbox, covered in the Databases & Offline-First Sync topic.

### Q15. How do you limit concurrency when you have 500 promises to run?

You cannot limit concurrency after creating 500 promises, because creating them starts them. So you work with 500 task factories and a pool of N workers. Each worker loops: take the next index, run that factory, store the result at that index, repeat until none remain. `Promise.all` over the N workers resolves when everything is done, and results keep input order because each is stored by index.

Choosing N is the trade-off: on mobile, HTTP/2 multiplexes well, but each request still costs memory, radio time and battery, and the backend may rate-limit. Four to six concurrent uploads is a common choice. You also decide the failure policy: fail fast (stop handing out work after the first error and abort in-flight work), or collect all outcomes like `allSettled`. I write this as a small utility with a signal parameter, or use a library like `p-limit`; Problem 1 below shows the implementation.

### Q16. What does `finally` do with values and errors?

`finally(fn)` calls `fn` with no arguments whether the promise fulfilled or rejected, and then passes the original outcome through unchanged. So `Promise.resolve(1).finally(() => 2)` still fulfils with 1; the return value of `fn` is ignored. And a rejection stays a rejection: `finally` is not a catch.

The exception: if `fn` throws or returns a rejected promise, that new rejection replaces the original outcome, even a success. If `fn` returns a pending promise, the chain waits for it. That is useful (await a cleanup) and dangerous (a slow cleanup delays the result). Typical uses are hiding a loading indicator, releasing a lock, or closing a resource, the same role as Swift's `defer`, but asynchronous.

### Q17. What is wrong with this code?

```typescript
function loadConfig(): Promise<Config> {
  return new Promise(async (resolve, reject) => {
    const res = await fetch(CONFIG_URL);
    const json = await res.json();
    resolve(parseConfig(json));
  });
}
```

Two things. First, it is the explicit construction anti-pattern: `fetch` already returns a promise, so wrapping it in `new Promise` adds nothing. Second, and worse, the executor is `async`. If `fetch` fails or `parseConfig` throws, the error rejects the **executor's** own promise, which nobody observes, and `reject` is never called. The returned promise stays pending forever: a hang, not an error, plus an unhandled rejection report in development.

The fix is simply an async function:

```typescript
async function loadConfig(): Promise<Config> {
  const res = await fetch(CONFIG_URL);
  if (!res.ok) throw new Error(`Config HTTP ${res.status}`);
  return parseConfig(await res.json());
}
```

Use `new Promise` only to wrap callback or event APIs, with a synchronous executor.

### Q18. How do Turbo Native Module promises map to native code?

In a Turbo Native Module spec written in TypeScript, a method declared to return `Promise<T>` is generated by Codegen with a native signature that receives a resolve and reject pair: on iOS an `RCTPromiseResolveBlock` and `RCTPromiseRejectBlock` in the Objective-C++ implementation, and on Android a `Promise` object with `resolve` and `reject`. The JS side gets an ordinary promise. When native code calls resolve, the result crosses back through JSI and the promise settles on the JS thread, so its reactions run as microtasks there like any other.

The rules on the native side mirror the promise rules: call resolve or reject exactly once, always reject with a stable error code so JS can branch on it, and never leave it uncalled on an error path, because the JS caller would wait forever. Since there is no cancellation in the contract, if an operation can be cancelled, expose a separate `cancel(id)` method or accept a request id. Writing these modules end to end is covered in the Turbo Native Modules in Practice topic.

### Q19. How would you explain JS promises and async/await to a Swift developer, including where the analogy breaks?

The surface is the same: `async` functions, `await` at suspension points, `try`/`catch` for failures, and the thread is not blocked while waiting. A promise is like the result of a `Task` you can only await, and `Promise.all` is like a task group that collects results.

The analogy breaks in four places. First, there is a single JavaScript thread, so there is no isolation model, no `Sendable`, no data races between JS functions, but also no parallelism: CPU work blocks everything. Second, promises are eager: calling an async function starts it, while in Swift the call itself requires `await`. Third, no structured concurrency: nothing ties a promise to a parent scope, so "fire and forget" is the default, and leaks and stale updates are easy. Fourth, cancellation is not built in: you thread an `AbortSignal` through manually, and nothing checks it unless you do.

So the habits I bring from Swift are: always know who owns an async operation, give it a cancellation path, and make error handling explicit. The habit I drop is worrying about which thread code resumes on.

### Q20. Your team's React Native app has many "nothing happens when I tap" bugs that trace back to async code. How would you fix this at the codebase level?

I would treat it as a systemic problem, not a series of bug fixes.

First, visibility: make sure unhandled rejections reach crash reporting in release builds as non-fatal events with source maps, and add breadcrumbs so we can see which action triggered them. That turns silent failures into a ranked list.

Second, prevention through tooling: enable `no-floating-promises`, `no-misused-promises` and `return-await` (in-try-catch) from typescript-eslint, with type-aware linting in CI. These catch the async `forEach`, the un-awaited call in a press handler, and the `return` inside `try`.

Third, conventions: a typed API layer that never throws raw transport errors but a small set of domain errors; server state through TanStack Query or RTK Query so loading, error and retry states are handled uniformly; user actions through a hook or React 19 Actions (`useActionState`) that expose pending and error state, so every button has a visible failure path; and a `runSafely` helper for the rare true fire-and-forget calls.

Fourth, cancellation: every request started from a screen is tied to that screen's lifetime with an `AbortSignal`, so stale responses do not overwrite fresh state.

I would roll this out incrementally: lint rules as warnings with a baseline, fix by feature area, then promote to errors. The measurable outcome is the count of unhandled rejection events per thousand sessions trending down.

## Problem solving

### Problem 1: Map with a concurrency limit

Write `mapWithLimit<T, R>(items, limit, fn, signal?)` that calls the async `fn(item, index)` for every item with at most `limit` calls in flight, returns results in input order, fails fast on the first error (stops starting new work and aborts in-flight work through a signal it passes to `fn`), and honours an outer `AbortSignal`.

#### Solution

```typescript
export async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number, signal: AbortSignal) => Promise<R>,
  outer?: AbortSignal,
): Promise<R[]> {
  if (limit < 1) throw new RangeError('limit must be at least 1');

  const results = new Array<R>(items.length);
  const controller = new AbortController();           // aborts our own in-flight work
  const forward = () => controller.abort();
  if (outer?.aborted) controller.abort();
  outer?.addEventListener('abort', forward, { once: true });

  let next = 0;                                       // shared cursor: safe, one JS thread

  async function worker(): Promise<void> {
    while (next < items.length) {
      if (controller.signal.aborted) throw abortError();
      const index = next++;                           // claim an index synchronously
      results[index] = await fn(items[index], index, controller.signal);
    }
  }

  try {
    const workerCount = Math.min(limit, items.length);
    const workers = Array.from({ length: workerCount }, () => worker());
    await Promise.all(workers);                       // first failure rejects here
    return results;
  } catch (error) {
    controller.abort();                               // stop the other workers' requests
    throw error;
  } finally {
    outer?.removeEventListener('abort', forward);
  }
}

function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

// Usage: upload 200 photos, 4 at a time, cancelled if the screen closes.
// const urls = await mapWithLimit(photos, 4, (p, _i, signal) => uploadPhoto(p, signal), screenSignal);
```

Why it is correct: `next++` happens synchronously between awaits, and JavaScript runs one piece of code at a time, so two workers never claim the same index; no mutex is needed. Results are stored by index, so order matches the input regardless of completion order. `Promise.all` over workers rejects on the first error, and the `catch` aborts the shared signal so other in-flight calls stop instead of finishing silently. The rejections of the other workers are still observed by `Promise.all`, so they do not become unhandled.

### Problem 2: Retry with exponential backoff, jitter and cancellation

Write `retry(factory, options)` that retries a failing async operation with full-jitter exponential backoff, a maximum number of attempts, a predicate deciding which errors are retryable, and an `AbortSignal` that stops both the current attempt and the waiting.

#### Solution

```typescript
type RetryOptions = {
  attempts?: number;                         // total attempts, including the first
  baseMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
};

class HttpError extends Error {
  constructor(public readonly status: number) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
  }
}

const defaultShouldRetry = (error: unknown): boolean => {
  if (error instanceof Error && error.name === 'AbortError') return false; // never retry a cancel
  if (error instanceof HttpError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return true;                               // network failures and timeouts
};

export async function retry<T>(
  factory: (signal: AbortSignal | undefined, attempt: number) => Promise<T>,
  {
    attempts = 4,
    baseMs = 300,
    maxDelayMs = 5_000,
    signal,
    shouldRetry = defaultShouldRetry,
  }: RetryOptions = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (signal?.aborted) throw abortError();
    try {
      return await factory(signal, attempt);          // `return await`: we are inside try
    } catch (error) {
      if (signal?.aborted) throw abortError();         // a cancel, whatever error it surfaced as
      lastError = error;
      const isLast = attempt === attempts;
      if (isLast || !shouldRetry(error, attempt)) throw error;
      // Full jitter: random delay between 0 and the capped exponential value.
      const cap = Math.min(maxDelayMs, baseMs * 2 ** (attempt - 1));
      await sleep(Math.random() * cap, signal);       // abortable wait
    }
  }
  throw lastError;                                    // unreachable, keeps TypeScript happy
}

function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Usage
// const user = await retry(async (signal) => {
//   const res = await fetch(url, { signal });
//   if (!res.ok) throw new HttpError(res.status);
//   return (await res.json()) as User;
// }, { signal: controller.signal });
```

Points an interviewer looks for: the factory creates a fresh attempt each time (a promise cannot be re-run); cancellations are never retried; client errors are not retried; jitter spreads retries from many devices; the wait itself is cancellable. A senior follow-up is honouring a `Retry-After` header: have `HttpError` carry it and use `max(jitteredDelay, retryAfterMs)`.

### Problem 3: Single-flight deduplication

Several screens call `getSession()` at the same time on app start, and each triggers a token refresh. Write `singleFlight(fn)` so concurrent callers with the same key share one in-flight promise, and the next call after it settles starts a fresh one. A failure must not be cached.

#### Solution

```typescript
export function singleFlight<K, T>(fn: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const inFlight = new Map<K, Promise<T>>();

  return (key: K) => {
    const existing = inFlight.get(key);
    if (existing) return existing;                    // join the running call

    const promise = fn(key).finally(() => {
      // Remove on success and on failure, so errors are not cached
      // and the next caller after settlement gets a fresh attempt.
      inFlight.delete(key);
    });
    inFlight.set(key, promise);                       // set synchronously, before any await
    return promise;
  };
}

// Usage: one refresh no matter how many requests got a 401 at once.
type Tokens = { accessToken: string; refreshToken: string };
declare function refreshTokens(userId: string): Promise<Tokens>;

export const refreshOnce = singleFlight(refreshTokens);
// await Promise.all([refreshOnce('u1'), refreshOnce('u1'), refreshOnce('u1')]); // one network call
```

Why it works: the map entry is written synchronously in the same turn that starts the call, so any caller arriving before it settles finds it; there is no window for a duplicate. Every caller receives the same promise, so all get the same result or the same rejection. Using `finally` to delete preserves the original outcome for callers (finally passes it through). A caveat to mention: if callers can cancel, one caller aborting must not abort the shared request for the others; give the shared call its own controller and abort it only when the last interested caller leaves, or not at all. The token refresh flow itself is covered in the Networking & API Layer topic.

## Recap

- A promise is pending, then settles once as fulfilled or rejected; "resolved" can still mean pending when it is locked in to another promise or thenable.
- The executor and an async function's body up to the first `await` run synchronously; every reaction runs later as a microtask, before any timer.
- Each `.then` returns a new promise; rejections skip handlers until a `.catch`; `.finally` passes the outcome through unless it throws.
- `async`/`await` is a generator plus a runner: a returned promise, `await` as a microtask continuation, errors thrown at the `await` line. One JS thread, so `await` is not "background".
- Promises are eager and not cancellable. Pass factories for laziness and retries, and `AbortSignal` for cancellation; aborting is cooperative.
- `all` fails fast, `allSettled` never rejects, `race` takes the first settlement, `any` the first success. None cancels the others.
- Classic bugs: async `forEach`, `return` instead of `return await` inside `try`, async executors, `fetch` not rejecting on 4xx/5xx, `race`-only timeouts.
- Unhandled rejections show as a LogBox error in development but are silent in release unless crash reporting hooks them; lint with `no-floating-promises` and `no-misused-promises`.
- `AbortSignal.timeout`, `AbortSignal.any` and `signal.reason` exist in React Native core since 0.87 only; older versions need a helper. Detect a cancel with your own `signal.aborted`, not the error's name.
- Production patterns: concurrency-limited maps, retries with jittered backoff that never retry cancels or 4xx, single-flight deduplication for token refresh.
