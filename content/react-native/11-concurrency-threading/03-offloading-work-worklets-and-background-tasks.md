---
title: Offloading Work, Worklets and Background Tasks
summary: How to keep the JS thread free in React Native 0.89, from deferring and chunking work (and what replaced InteractionManager) to worklet runtimes, native threads behind TurboModules, and real background execution with expo-background-task and react-native-background-fetch.
level: senior
tags: [react-native, performance, worklets, react-native-worklets, requestidlecallback, interactionmanager, background-tasks, expo-background-task, turbomodules]
checked: 2026-12-23
---

## Overview

"Run it in the background" means three different things in a React Native interview, and mixing them up is the most common mistake candidates make:

1. **Later, on the JS thread.** The work still runs in JavaScript on the JS thread, but you schedule it so it does not compete with a navigation transition, a gesture or the first frame of a screen: idle callbacks, chunking, transitions. Nothing runs in parallel; you only change *when* it runs.
2. **Now, on another thread.** The work runs in parallel with the JS thread: in a separate JavaScript runtime (worklets), or in native code on its own threads (TurboModules, Expo Modules, Nitro). This is the equivalent of `Isolate.run` in Flutter or a `@concurrent` function in Swift.
3. **While the app is not in the foreground.** The operating system decides whether your app may run at all: iOS suspends apps seconds after they leave the screen and Android restricts background work heavily. Here the tools are `expo-background-task`, `react-native-background-fetch`, Headless JS, background URL sessions and push notifications, and the real constraint is the OS scheduler, not threads.

A senior answer starts by asking which of the three the problem needs, then picks the cheapest tool that solves it, and knows the costs: copying data into another runtime is itself JS-thread work, a worklet on the UI runtime blocks the main thread, and background tasks are opportunistic, short and can be skipped entirely.

This topic is the toolbox. The threads themselves are in "Threading Model: JS, UI and Background Threads", and Reanimated's use of the UI runtime for animation is covered in the Reanimated topic.

> [!NOTE]
> **Coming from Flutter or iOS:** a `react-native-worklets` worker runtime is the closest thing React Native has to a Dart isolate: its own thread, its own heap, its own event loop, and values copied in and out. A TurboModule doing work on its own dispatch queue or coroutine dispatcher is just native code you already know how to write. Background execution has exactly the same OS limits you know from `BGTaskScheduler` and WorkManager; React Native adds the cost of booting a JavaScript runtime inside that small budget.

## How it works under the hood

### Choosing the tool

```mermaid
flowchart TD
  A["Work is blocking the JS thread"] --> B{"Does it need to run now?"}
  B -->|"No, can wait"| C["Defer: idle callback, after transition, chunk it"]
  B -->|"Yes"| D{"Is it per-frame UI work?"}
  D -->|"Yes"| E["UI runtime worklet or native driver"]
  D -->|"No, heavy compute or I/O"| F{"Is it native-shaped?"}
  F -->|"Yes: crypto, images, DB, compression"| G["Native module on its own thread"]
  F -->|"No: JS logic on JS data"| H["Worker runtime or library worker"]
  A --> I{"Must it run with the app closed?"}
  I -->|"Yes"| J["OS background task, background transfer, push"]
```

Before any of these, ask the cheaper questions: can the server do it, can it be done once and cached, can the screen ask for less data, can the algorithm be better? Most "we need threads" problems in React Native are solved by not doing the work at all on the device.

### Deferring work on the JS thread

#### InteractionManager: what it was and what happened to it

`InteractionManager.runAfterInteractions(cb)` was React Native's original answer to "do this after the navigation animation". Touches and JS-driven animations registered "interaction handles", and queued callbacks ran only when no handles were open. Its history matters because legacy code is full of it:

- The documentation marks it **deprecated** from React Native 0.80 with the guidance "avoid long-running work and use `requestIdleCallback` instead".
- The same release changed its behaviour to that of `setImmediate`, so the implementation was only a **stub**: `runAfterInteractions` scheduled the callback with `setImmediate` straight away, `createInteractionHandle` returned a dummy value and tracked nothing, and `setDeadline` did nothing. Code that relied on it to wait for a transition had silently lost that protection.
- **React Native 0.87 removed it.** The release notes say to use `requestIdleCallback` instead.

The lesson interviewers like: modern navigation transitions run natively (native stack, native tabs) or on the UI thread (Reanimated), so "wait until animations are done" lost most of its meaning. What you actually need is "do not run heavy JavaScript while the user is waiting for the next frame", and `requestIdleCallback` is not a drop-in replacement for the old semantics: it waits for idle time on the JS thread, not for a navigation transition to end. When you truly need "after the transition", use the navigator's own event, for example `transitionEnd` on a native stack screen.

#### `requestIdleCallback`

`requestIdleCallback(cb, { timeout })` runs `cb` when the JS thread has no more urgent work, passing a deadline object with `timeRemaining()` (milliseconds left in the idle period) and `didTimeout`. The `timeout` option guarantees the callback eventually runs even if the thread is never idle. It is not an exact limit: the callback's deadline is the timeout plus 10 seconds, and the scheduler always runs the task with the earliest deadline, so on a busy thread the callback starts seconds after the timeout. `cancelIdleCallback(id)` cancels it. React Native implements it as a global with the web API's shape, but it has no real idle periods: every callback gets its own 50 ms deadline, so `timeRemaining()` is a fixed budget counting down, not a measure of how free the thread is. Stopping earlier than 50 ms is your job if a frame matters. On iOS a callback that keeps rescheduling itself also holds back timers and `requestAnimationFrame` until its last step, because iOS fires them only when no other task is waiting. Touches and renders still get through.

Good uses: prefetching the next screen's data, warming caches, sending analytics batches, building secondary indexes. Bad uses: anything the user is waiting for.

#### Chunking and yielding

JavaScript is run to completion, so the only way to let input and rendering in between steps of a long computation is to **split it into tasks**. Process a slice, then yield back to the event loop with a macrotask (`setTimeout(resolve, 0)` or an idle callback), then continue. A microtask (`await Promise.resolve()`, `queueMicrotask`) does **not** yield: the microtask queue is drained before the event loop takes the next task, so awaiting a resolved promise in a loop still blocks everything.

Chunking turns one 800 ms block into, say, 80 tasks of 10 ms. Total time goes up, here to about 1.3 s, because each `setTimeout(0)` waits for the next frame. But touches and frames get handled between chunks. It is the right tool when the work is moderately heavy, must use JavaScript data, and the user can tolerate it finishing a bit later.

#### Letting React do the scheduling

React's concurrent features are a form of deferral for **rendering**:

- `startTransition` and `useDeferredValue` mark updates as non-urgent. React renders them in small units, yields to the event loop when another task is waiting, and abandons a stale render if newer input arrives.
- `<Activity mode="hidden">` (React 19.2) keeps a subtree mounted but hidden and renders updates to it at low priority, so a likely next screen can be prepared without blocking the visible one.

What React cannot do is interrupt **your** code: a 300 ms `sort` inside a component body or a `useMemo` is one indivisible piece of work. Transitions help when the cost is spread across many components, not when one function is slow. Details are in the "Concurrent React, Suspense and React 19" topic.

### Running JavaScript on another thread: worklets

`react-native-worklets`, from Software Mansion, started as the engine inside Reanimated and is now a standalone package (Reanimated 4 depends on it). The current line in December 2026 is **0.15**. It provides additional JavaScript runtimes and a Babel plugin that turns functions marked with a `'worklet'` directive into code that can be shipped to those runtimes.

#### Runtime kinds

| Runtime | Thread | How many | Use it for |
| --- | --- | --- | --- |
| **RN runtime** | JS thread | One | React, your app, everything normal |
| **UI runtime** | Mostly the main thread | One | Animations, gesture callbacks, anything that must run every frame in sync with the UI |
| **Worker runtimes** | Each on its own thread, created with `createWorkletRuntime` | As many as you create | Heavy computation, data processing, background work that does not touch the UI |

Each worklet runtime is a separate JavaScript runtime with its own heap. It shares no memory with the RN runtime or with other worklet runtimes by default, and it has no access to React, your components or most React Native APIs.

#### The threading API in Worklets 0.15

| Function | Target | Returns | Notes |
| --- | --- | --- | --- |
| `scheduleOnUI(worklet, ...args)` | UI runtime | `void` | Fire and forget. Replaces the deprecated `runOnUI` |
| `runOnUIAsync(worklet, ...args)` | UI runtime | `Promise` of the result | Await a value computed on the UI runtime |
| `runOnUISync(worklet, ...args)` | UI runtime | The result | **Blocks the calling thread** until done |
| `createWorkletRuntime(config)` | New worker runtime | `WorkletRuntime` | Options include `name`, `initializer`, `enableEventLoop` (timers, `queueMicrotask`), `enableNetworking` (`fetch`, XHR, and WebSocket since 0.14; Bundle Mode only). Both default to on |
| `scheduleOnRuntime(runtime, worklet, ...args)` | Worker runtime | `void` | Queued on the runtime's async queue. Replaces `runOnRuntime` |
| `runOnRuntimeAsync(runtime, worklet, ...args)` | Worker runtime | `Promise` of the result | Available since 0.8 |
| `runOnRuntimeSync(runtime, worklet, ...args)` | Worker runtime | The result | Blocks the caller |
| `scheduleOnRN(fn, ...args)` | RN runtime (JS thread) | `void` | How a worklet talks back to React, for example to call `setState`. Replaces `runOnJS` |

The naming convention is worth remembering: `schedule*` is fire and forget, `run*Async` returns a promise, `run*Sync` blocks the caller.

#### What crosses the boundary

When you schedule a worklet, the Babel plugin has already recorded which outer variables the function captures. At scheduling time, those captured values and the arguments are **serialised and copied** into the target runtime. (Calls to the UI runtime are batched to the end of the current task, so never mutate an object you have just passed. In development Worklets freezes such objects to catch it: writing to a key only warns, `push` throws.) The worklet sees a snapshot; later changes on the JS thread are not visible, and changes the worklet makes to its copies are not visible to the JS thread. The return value is copied back the same way. It is message passing with automatic closure capture, which is exactly the Dart isolate model with nicer syntax.

Two consequences matter for performance:

- **Copying is not free and happens on the sending thread.** Sending a 20 MB array into a worker runtime costs JS-thread time to serialise it. If the data is large, the worker should load it itself (from the network in Bundle Mode, or through a native module that is available in its runtime) and send back only the small result.
- **Functions cross only if they are worklets.** A worklet can call other worklets it captures. It cannot call an arbitrary library function unless that code is available in its runtime.

For the cases where copying is wrong, Worklets offers explicit shared-memory primitives:

- **`Shareable`** (since 0.8): a value owned by one runtime (the host) that other runtimes can read and write through `getSync`, `getAsync`, `setSync`, `setAsync`, each access crossing the runtime boundary.
- **`Synchronizable`** (since 0.6): memory not owned by any runtime, with `getBlocking` and `setBlocking` (exclusive, may block), `getDirty` (non-blocking, may be stale) and explicit `lock` and `unlock`. It is not reactive: other runtimes must poll it. Forgetting to unlock deadlocks.

These are locks and shared state, with all the usual hazards, introduced deliberately. Most apps never need them.

#### Bundle Mode versus Legacy Eval Mode

By default (**Legacy Eval Mode**), a worklet runtime receives only the worklet functions you send it, so worklets cannot import modules and many threading functions are callable only from the RN runtime. **Bundle Mode** is an opt-in setup (a `bundleMode: true` option on the Worklets Babel plugin plus a Metro config wrapper; with Metro 0.87.4 or newer the Metro patches of earlier versions are no longer needed) in which every runtime has access to the full JavaScript bundle. That lets worklets use imported code and lets runtimes call each other more freely, and some features, such as the networking module added in 0.13, need it. It is newer and more involved to set up, so treat it as an explicit architectural decision rather than a default.

#### Other multithreading options

React Native core does not implement the Web Worker API. Options outside Worklets follow the same model of separate runtimes on separate threads:

- **Margelo's React Native Runtimes**: spawns additional Hermes runtimes that run the same bundle on their own threads, with their own heaps, and can even mount components on a secondary runtime. Each runtime costs memory, so a few are fine and dozens are not.
- **Community Web Worker implementations** expose the familiar `Worker` and `postMessage` API backed by JSI and background threads.

Evaluate maturity, New Architecture support and maintenance before adopting any of them; the standard answer in 2026 is Worklets for JavaScript you want off-thread and native modules for native-shaped work.

#### Worker runtimes compared with Dart isolates and Swift

| | Worklets worker runtime | Dart isolate | Swift `@concurrent` function or actor |
| --- | --- | --- | --- |
| Own thread | Yes | Yes (from a pool) | Runs on the cooperative pool |
| Own heap | Yes | Yes | No, shared heap |
| Data in and out | Serialised copies, automatic closure capture | Message copies (some objects transferable, `Isolate.exit` can pass without copy) | Shared references checked by `Sendable` |
| Shared mutable state | Only through explicit `Shareable` or `Synchronizable` | No (apart from native memory) | Through actors |
| Event loop and timers | Optional (`enableEventLoop`) | Always | Not applicable |
| Can touch UI | No (UI runtime can drive animations) | No, only the root isolate | Only on the main actor |
| Startup cost | A new runtime, so create once and reuse | Spawning an isolate is relatively cheap; `Isolate.run` spawns per call | Negligible |

### Running native code on its own threads

When the work is natively shaped (hashing a file, resizing an image, compressing, encrypting, running an ML model, querying SQLite), do it in native code. Native code is faster than JavaScript for these jobs, has access to platform libraries (CryptoKit, Core Image, Android's `MessageDigest`), and can use every core.

The pattern is always the same: an asynchronous method returns a promise, the native implementation runs the work on an executor it owns, and resolves the promise when done. The runtime hops back to the JS thread to run the JavaScript continuation. The pieces:

- **Turbo Native Modules**: the core mechanism with a Codegen spec. Async methods start on the module's method queue (iOS) or the native-modules thread (Android); move heavy work to your own queue, task or dispatcher.
- **Expo Modules API**: `AsyncFunction` bodies already run off the JS thread, and Swift `async` closures are supported, so a Swift implementation can simply be an async function.
- **Nitro Modules**: functions return typed promises and can run their body on a separate thread, with very low call overhead through JSI.
- **C++ TurboModules**: shared C++ that starts work on a thread pool and resolves an `AsyncPromise`, which hops back with the module's `CallInvoker`.

The choice between them is covered in "Expo Modules API and Nitro"; the threading rule is the same for all: compute on your own executor, never touch the JavaScript runtime off the JS thread, and keep synchronous methods cheap.

### Running while the app is in the background

Here the constraint is the operating system, and both platforms are designed to stop you.

**iOS.** An app is suspended a few seconds after it leaves the foreground. When it is suspended, no thread runs: not the JS thread, not your native queues. Ways to get time:

| Mechanism | Time you get | Who decides when |
| --- | --- | --- |
| `beginBackgroundTask` | A short grace period to finish work in progress (tens of seconds, not guaranteed) | You call it before the app is suspended; iOS sets the limit |
| `BGTaskScheduler` app refresh task | Around 30 seconds | iOS, based on usage patterns; may be hours apart or never |
| `BGTaskScheduler` processing task | Minutes, often while charging and idle | iOS |
| Background `URLSession` transfers | The transfer itself continues even while the app is suspended or terminated by the system | The system; the app is woken when it finishes |
| Silent push (`content-available`) | About 30 seconds | Your server sends, iOS throttles |
| Background modes (audio, location) | Continuous while playing or tracking, for apps that genuinely need them | You start it; App Review checks the need |

If the user force-quits the app from the app switcher, iOS will not launch it for background fetch until the user opens it again.

**Android.** WorkManager is the standard for deferrable work: periodic work with a minimum interval of 15 minutes, constraints (network, charging), persistence across reboots, and vendor-specific battery optimisations that can delay it. Long-running user-visible work uses a **foreground service** with a notification, which since Android 14 must declare a service type. **Headless JS** is React Native's own Android mechanism for running a JavaScript task (registered with `AppRegistry.registerHeadlessTask`) from a service when the app is not in the foreground.

**What React Native adds.** A background task that needs JavaScript must start (or reuse) a JavaScript runtime, load the bundle and run your task inside the OS budget. On a cold start that is a large fraction of a 30-second iOS refresh window. So background tasks must be small, idempotent, persist their progress, and never assume they will run on schedule.

#### `expo-background-task`

The Expo module for deferrable periodic work, which replaced the deprecated `expo-background-fetch`:

- Uses **WorkManager** on Android and a **`BGTaskScheduler`** processing task on iOS (so runs can last minutes, but iOS can end one at any time). Both require a network connection. JavaScript runs through `expo-task-manager`.
- The task is defined with `TaskManager.defineTask(name, fn)` **in the global scope** (module level), not inside a component, because the OS may start the app headlessly with no React tree. Registration (`BackgroundTask.registerTaskAsync(name, { minimumInterval })`) can happen anywhere.
- `minimumInterval` is in **minutes**, defaults to 12 hours, and cannot go below 15 minutes. It is a minimum: the OS decides the real schedule, and on iOS short intervals are often ignored.
- One worker runs all registered JavaScript tasks, and the last registered task's interval sets the worker's schedule.
- iOS needs the `processing` background mode and the module's task identifier in `BGTaskSchedulerPermittedIdentifiers`; prebuild adds both when you use Continuous Native Generation.
- The iOS background tasks API does not work in the simulator; test on a device. `triggerTaskWorkerForTestingAsync()` runs tasks on demand in development builds only, and on Android only while the app is in the background.
- Tasks stop if the user kills the app and resume after it is opened again. On iOS, `addExpirationListener` tells you the system is about to stop the task.

#### `react-native-background-fetch`

Transistorsoft's long-standing library offers a similar periodic fetch with more knobs. On Android it can keep running after the app is terminated through Headless JS when `enableHeadless` is on and `stopOnTerminate` is off; on iOS events stop after termination, iOS throttles them by usage, and it can take days before iOS starts firing them regularly. It also supports one-shot and periodic custom tasks via `scheduleTask`, which on iOS tends to run only when the device is plugged in. Every event handler must call `BackgroundFetch.finish(taskId)`, or the OS penalises the app.

## Code examples

### Chunked processing that yields and can be cancelled

```typescript
// utils/chunked.ts
// Process a large array in slices, yielding to the event loop between slices
// so touches, timers and React updates can run.

const yieldToEventLoop = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0)); // a macrotask, not a microtask

export async function processInChunks<T, R>(
  items: readonly T[],
  work: (item: T) => R,
  { budgetMs = 8, signal }: { budgetMs?: number; signal?: AbortSignal } = {},
): Promise<R[]> {
  const results: R[] = [];
  let i = 0;

  while (i < items.length) {
    signal?.throwIfAborted();                   // cooperative cancellation between slices
    const sliceStart = performance.now();
    // Do as much as fits in roughly half a frame, then give the thread back.
    while (i < items.length && performance.now() - sliceStart < budgetMs) {
      results.push(work(items[i]));
      i += 1;
    }
    if (i < items.length) await yieldToEventLoop();
  }
  return results;
}
```

A time budget is better than a fixed item count because item cost varies and devices vary by a factor of five or more. Note what it would do with `await Promise.resolve()` instead of `setTimeout`: nothing useful, because microtasks run before the event loop picks the next task.

### Replacing `runAfterInteractions` after a navigation transition

```tsx
import { useEffect } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

type Props = NativeStackScreenProps<RootStackParamList, 'OrderDetails'>;

export function OrderDetailsScreen({ navigation, route }: Props) {
  useEffect(() => {
    let idleId: number | null = null;

    // Fires when the push animation has finished (native stack runs it natively).
    const unsubscribe = navigation.addListener('transitionEnd', (e) => {
      if (e.data.closing) return;
      // Then wait for the JS thread to be idle. The timeout makes sure it runs in the end.
      idleId = requestIdleCallback(() => prefetchRelatedOrders(route.params.orderId), {
        timeout: 2000,
      });
    });

    return () => {
      unsubscribe();
      if (idleId !== null) cancelIdleCallback(idleId);
    };
  }, [navigation, route.params.orderId]);

  return <OrderDetails orderId={route.params.orderId} />;
}
```

This states both intentions explicitly: "after the transition" comes from the navigator, "when the JS thread is idle" comes from `requestIdleCallback`. The old `InteractionManager` call tried to mean both and, by its last versions, meant neither.

### Idle-time prefetching with a deadline

```typescript
// Warm the image cache for the next page during idle time, a few items per idle period.
type IdleDeadline = { timeRemaining(): number; readonly didTimeout: boolean };

export function prefetchWhenIdle(urls: string[], prefetch: (url: string) => void) {
  const queue = [...urls];
  let handle: number | null = null;

  const step = (deadline: IdleDeadline) => {
    // Use the idle time we were given, leaving a little margin.
    while (queue.length > 0 && (deadline.timeRemaining() > 2 || deadline.didTimeout)) {
      prefetch(queue.shift()!);
      if (deadline.didTimeout) break;          // forced run: do one item, then reschedule
    }
    handle = queue.length > 0 ? requestIdleCallback(step, { timeout: 5000 }) : null;
  };

  handle = requestIdleCallback(step, { timeout: 5000 });
  return () => {
    if (handle !== null) cancelIdleCallback(handle);
  };
}
```

### Building a search index in a worker runtime

```typescript
// search/indexWorker.ts
import { createWorkletRuntime, runOnRuntimeAsync } from 'react-native-worklets';

type Doc = { id: string; title: string; body: string };
type Index = Record<string, string[]>;

// Create once at module load and reuse: a runtime is a whole JS VM.
const indexRuntime = createWorkletRuntime({ name: 'search-index' });

function buildIndex(docs: Doc[]): Index {
  'worklet';                                   // compiled so it can run on another runtime
  const index: Index = {};
  for (const doc of docs) {
    const words = `${doc.title} ${doc.body}`.toLowerCase().split(/[^a-z0-9]+/);
    for (const word of words) {
      if (word.length < 3) continue;
      const ids = index[word] || (index[word] = []);
      if (ids[ids.length - 1] !== doc.id) ids.push(doc.id); // docs are processed in order
    }
  }
  return index;                                // serialised and copied back
}

export function buildIndexOffThread(docs: Doc[]): Promise<Index> {
  // `docs` is serialised into the worker runtime here, on the JS thread.
  return runOnRuntimeAsync(indexRuntime, buildIndex, docs);
}
```

The worker does the CPU work in parallel with React, but the call still pays for copying `docs` in and the index out on the JS thread. For a few thousand documents that is a good trade. For hundreds of thousands, move the whole feature to a native full-text index (SQLite FTS) and query it, so the data never enters JavaScript at all.

### Talking back to React from a worklet

```tsx
import { useState } from 'react';
import { Button, Text, View } from 'react-native';
import { createWorkletRuntime, scheduleOnRN, scheduleOnRuntime } from 'react-native-worklets';

const mathRuntime = createWorkletRuntime({ name: 'math' });

function countPrimes(limit: number, onDone: (count: number) => void) {
  'worklet';
  let count = 0;
  for (let n = 2; n <= limit; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) { prime = false; break; }
    }
    if (prime) count++;
  }
  scheduleOnRN(onDone, count);                 // run the callback on the JS thread
}

export function PrimeCounter() {
  const [result, setResult] = useState<number | null>(null);

  const start = () => {
    setResult(null);
    // `setResult` is defined on the RN runtime, so it can be scheduled back there.
    scheduleOnRuntime(mathRuntime, countPrimes, 5_000_000, setResult);
  };

  return (
    <View>
      <Button title="Count primes up to 5 million" onPress={start} />
      <Text>{result === null ? 'No result yet' : `${result} primes`}</Text>
    </View>
  );
}
```

The function passed to `scheduleOnRN` must live on the RN runtime (a component's state setter or a module-level function). A function defined inside the worklet exists only on the worker runtime and cannot be called on the JS thread.

### A native async function with the Expo Modules API

```swift
// ios/HasherModule.swift
import CryptoKit
import ExpoModulesCore

public class HasherModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Hasher")

    // AsyncFunction bodies run off the JS thread; a Swift async closure is fine.
    AsyncFunction("sha256File") { (path: String) async throws -> String in
      let url = URL(fileURLWithPath: path)
      // Memory-map large files instead of reading them into a buffer.
      let data = try Data(contentsOf: url, options: .mappedIfSafe)
      let digest = SHA256.hash(data: data)
      return digest.map { String(format: "%02x", $0) }.joined()
    }
  }
}
```

```typescript
// src/hasher.ts
import { requireNativeModule } from 'expo';

const Hasher = requireNativeModule<{ sha256File(path: string): Promise<string> }>('Hasher');

export const sha256File = (path: string) => Hasher.sha256File(path); // never blocks the JS thread
```

Hashing a 200 MB video in JavaScript would freeze the app for seconds and allocate the whole file in the JS heap; natively it streams from a memory map on a background thread and returns 64 characters.

### Periodic background sync with `expo-background-task`

```typescript
// src/background/outboxSync.ts: imported from the app entry file so it runs at startup
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { flushOutbox } from '../sync/outbox';

const OUTBOX_SYNC = 'outbox-sync';

// Must be at module scope: the OS can start the app headlessly with no React tree.
TaskManager.defineTask(OUTBOX_SYNC, async () => {
  try {
    // Keep it short and idempotent: the system can end the run at any time,
    // and starting the JS runtime uses part of it.
    await flushOutbox({ timeBudgetMs: 15_000 });
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function enableOutboxSync() {
  const status = await BackgroundTask.getStatusAsync();
  if (status === BackgroundTask.BackgroundTaskStatus.Restricted) return false; // iOS simulator, Expo Go or web

  if (!(await TaskManager.isTaskRegisteredAsync(OUTBOX_SYNC))) {
    // Minutes. A hint, not a schedule: the OS decides when (if ever) it runs.
    await BackgroundTask.registerTaskAsync(OUTBOX_SYNC, { minimumInterval: 60 });
  }
  return true;
}
```

The outbox flush must already be safe to run at any time, from any entry point (foreground, background, after a crash), because the background task is only one of the triggers. The others are app start, return to foreground and network reconnection.

### `react-native-background-fetch` with Android headless support

```typescript
// index.js (entry file)
import { AppRegistry } from 'react-native';
import BackgroundFetch from 'react-native-background-fetch';
import App from './src/App';
import { flushOutbox } from './src/sync/outbox';

AppRegistry.registerComponent('Field', () => App);

// Android only: runs when the app was terminated and enableHeadless is on.
BackgroundFetch.registerHeadlessTask(async ({ taskId, timeout }) => {
  if (timeout) {
    BackgroundFetch.finish(taskId);           // out of time: stop immediately
    return;
  }
  try {
    await flushOutbox({ timeBudgetMs: 20_000 });
  } finally {
    BackgroundFetch.finish(taskId);           // also when the flush throws
  }
});

export async function configureBackgroundFetch() {
  await BackgroundFetch.configure(
    {
      minimumFetchInterval: 15,               // minutes, the platform minimum
      stopOnTerminate: false,                 // Android: keep going after the app is killed
      enableHeadless: true,                   // Android: use the headless task above
      startOnBoot: true,                      // Android: reschedule after reboot
      requiredNetworkType: BackgroundFetch.NETWORK_TYPE_ANY,
    },
    async (taskId) => {
      try {
        await flushOutbox({ timeBudgetMs: 20_000 });
      } finally {
        BackgroundFetch.finish(taskId);       // always finish, or the OS penalises the app
      }
    },
    async (taskId) => {
      BackgroundFetch.finish(taskId);         // the OS is about to end our time
    },
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Use `InteractionManager.runAfterInteractions` to defer heavy work."** It was deprecated, became a stub that no longer waited for interactions (since 0.80 it just behaved like `setImmediate`), and was removed in React Native 0.87. Use the navigator's `transitionEnd` event for "after the transition" and `requestIdleCallback` for "when the JS thread is idle". Neither moves work off the JS thread.

> [!TRAP]
> **"`await Promise.resolve()` inside a loop yields to the UI."** It yields to other microtasks only. The microtask queue is drained completely before the event loop handles touches, timers or rendering. To yield, schedule a macrotask (`setTimeout(..., 0)`) or an idle callback.

> [!TRAP]
> **"Put heavy work in a worklet so it runs in the background."** A worklet on the **UI runtime** runs on the main thread. Heavy work there blocks scrolling, animations and touches, which is worse than blocking the JS thread. Heavy work belongs in a **worker runtime** created with `createWorkletRuntime`, or in native code.

> [!TRAP]
> **"Worklets share variables with the component."** Captured values are copied when the worklet is scheduled. Changing a variable on the JS thread afterwards does not affect the worklet, and assignments inside the worklet do not change the JS-thread variable. Return results or call back with `scheduleOnRN`.

> [!WARNING]
> Moving work to another runtime does not make the data transfer free. Serialising a large array into a worker runtime runs on the JS thread and can cost as much as the work you wanted to move. Send small inputs, let the worker load large data itself, and return small results.

> [!TRAP]
> **"`startTransition` moves work off the main thread."** It changes the priority of a React render and allows React to interrupt it between components. It runs on the JS thread and cannot split one slow function. A 400 ms `useMemo` is 400 ms in a transition too.

> [!TRAP]
> **"The background task runs every 15 minutes."** `minimumInterval` and `minimumFetchInterval` are minimums. iOS decides based on how often the user opens the app, battery and network; it can be hours or never. Android delays work under Doze and vendor battery savers. Design for "eventually, maybe".

> [!WARNING]
> `TaskManager.defineTask` inside a component is a bug that works in development: when the OS starts the app in the background, no component mounts, so the task is never defined and the run fails. Define tasks at module scope in a file imported by the entry point.

> [!TRAP]
> **"A `setInterval` keeps syncing in the background."** On iOS the JS thread stops when the app is suspended, seconds after backgrounding; on Android React Native stops JavaScript timers and the process can be killed. Timers are foreground-only. Use background transfer sessions, `BGTaskScheduler` or WorkManager, or push.

## Interview questions

### Q1. When someone says "move it to the background" in React Native, what are the possible meanings, and how do you decide?

There are three. "Later on the same thread": schedule JavaScript so it does not compete with something the user is waiting for, using idle callbacks, chunking or React transitions; no parallelism. "Now on another thread": run the work in parallel, in a worker runtime for JavaScript logic or in native code for native-shaped work. "While the app is not in the foreground": ask the OS for execution time with background tasks, background transfers or push.

I decide by asking what the user is waiting for and what the work touches. If the user is not waiting for it and it is cheap per item, deferring is enough. If the user is waiting and it is CPU-heavy, it must run in parallel, and if it is hashing, image processing or database work it should be native. If it must happen without the app open, it is an OS scheduling problem, and the design must tolerate the task never running.

### Q2. What happened to `InteractionManager`, and what do you use instead?

`InteractionManager.runAfterInteractions` used to queue callbacks until touches and registered animations had finished, so heavy work would not jank a navigation transition. The docs marked it deprecated from 0.80 with the advice to use `requestIdleCallback`. In the same release its implementation became a stub that scheduled callbacks with `setImmediate` and ignored interaction handles, so it no longer waited for anything, and React Native 0.87 removed it.

Replacements depend on what the code actually meant. "After the screen transition": subscribe to the navigator's transition event, such as `transitionEnd` on a native stack screen. "When the JS thread is idle": `requestIdleCallback` with a `timeout` so it always runs eventually. "Do not block the UI at all": move the work off the JS thread. When migrating, I would not do a find-and-replace to `requestIdleCallback`, because it has different semantics; I would look at each call site and ask which of the three it needs.

### Q3. How does `requestIdleCallback` work, and what is it good for?

It schedules a callback to run when the JS thread has no more urgent work, and passes it a deadline object: `timeRemaining()` says how many milliseconds of idle time are left, and `didTimeout` says whether it ran because the optional `timeout` expired rather than because the thread was idle. `cancelIdleCallback` cancels it.

It is good for work that is useful but not urgent: prefetching, cache warming, analytics batching, building secondary data structures. The correct way to use it is incremental: do units of work while `timeRemaining()` allows, then reschedule for the rest. It is not good for anything the user is waiting for, because a busy app may never be idle, and it does not move work off the JS thread: one long callback still blocks everything while it runs.

### Q4. Why does chunking work, and why must you yield with a macrotask?

JavaScript runs each task to completion. The event loop handles input, timers and rendering only between tasks. So a single 800 ms computation blocks everything for 800 ms, but the same work split into 80 tasks of 10 ms each lets the event loop handle a touch or a frame between any two of them. The total time is longer, about 1.3 s, because each zero-delay timer waits for the next frame, but the app stays responsive.

The yield has to be a new task. Awaiting a resolved promise schedules a microtask, and the microtask queue is drained completely before the event loop moves on, so a loop of `await Promise.resolve()` is still one long block from the event loop's point of view. `setTimeout(resolve, 0)` or an idle callback ends the current task and lets the event loop run other tasks before continuing. A time budget per slice (for example 8 ms) adapts better than a fixed number of items.

### Q5. What is a worklet, and what are the runtimes it can run on?

A worklet is a JavaScript function marked with the `'worklet'` directive. The Worklets Babel plugin compiles it so it can be serialised, along with the values it captures, and executed in a different JavaScript runtime. React Native Worklets defines three kinds of runtime: the RN runtime on the JS thread where React lives, a single UI runtime that runs mostly on the main thread, and any number of worker runtimes created with `createWorkletRuntime`, each on its own thread.

Each worklet runtime has its own heap and shares no memory with the others by default. The UI runtime is for code that must run every frame in sync with the UI: animations, gesture callbacks, reacting to scroll position. Worker runtimes are for heavy computation that would otherwise block the JS thread. React itself only runs on the RN runtime, so worklets communicate results back with `scheduleOnRN` or by returning values through `runOnRuntimeAsync` and `runOnUIAsync`.

### Q6. What does this log?

```tsx
import { scheduleOnUI } from 'react-native-worklets';

let counter = 1;
scheduleOnUI(() => {
  'worklet';
  console.log('worklet sees', counter);
});
counter = 2;
console.log('JS sees', counter);
```

It logs `JS sees 2` first, then `worklet sees 1`. `scheduleOnUI` is fire and forget: it queues the worklet on the UI runtime and returns immediately, so the JS thread carries on and logs first. The worklet captured `counter` when the function was created, with the value 1, and that value is copied to the UI runtime, so the later assignment on the JS thread is invisible to it.

Strictly, the relative order of the two logs is a cross-thread timing question, and on a different runtime there is no guarantee. What is guaranteed is the value the worklet sees: the captured copy. In an interview I would say both: "the value is deterministic, the interleaving of logs from two threads is not".

### Q7. When would you use a worker runtime and when a native module?

A worker runtime is right when the work is JavaScript logic over JavaScript data and you want to keep writing it in TypeScript: building a search index, diffing two large lists, running a rules engine, parsing a moderately large payload. It keeps the team in one language and avoids two native implementations.

A native module is right when the work maps onto platform libraries or needs native performance: cryptography, image and video processing, compression, ML inference, database queries, file hashing. Native code runs faster, streams data without loading it into a JavaScript heap, and can use hardware acceleration. It costs two implementations (or shared C++) and native expertise.

The deciding questions: where does the data live (if it is in SQLite, query it natively rather than pulling it into any JavaScript runtime), how big is it (copying into a worker costs JS-thread time), and who maintains it.

### Q8. What is the cost of sending data to a worker runtime?

Arguments and captured values are serialised on the sending thread and recreated in the target runtime; the result comes back the same way. For small inputs this is negligible. For large ones it can eat the benefit: serialising tens of megabytes on the JS thread is itself a long task, and the data now exists twice in memory.

So the design rule is to move computation to the data rather than data to the computation. Pass identifiers, file paths or URLs, let the worker load the data itself (worker runtimes have `fetch` in Bundle Mode; files and databases can be read natively), and return a small result. If even that is too heavy, the feature belongs in native code where the data never enters JavaScript.

### Q9. How do worklet runtimes compare with Dart isolates?

They are the same idea. Both are separate executions of the language with their own heap and their own event loop, running on another thread. Neither shares memory with the main context by default; data moves by copying. Neither can touch the UI directly: in Flutter only the root isolate builds widgets, in React Native only the RN runtime runs React.

The differences are ergonomic and in the escape hatches. Worklets capture closures automatically: you write a function with a directive and the plugin works out what to copy, while Dart requires an entry point and explicit messages (though `Isolate.run` with a closure is close). Worklets have explicit shared-memory primitives, `Shareable` and `Synchronizable`, which Dart does not offer for Dart objects. Dart's `Isolate.exit` can transfer a result without copying. And the UI runtime has no Dart equivalent: it is a JavaScript runtime that runs on the main thread in lock-step with frames.

### Q10. What is the difference between `scheduleOnUI`, `runOnUIAsync` and `runOnUISync`, and why is the last one dangerous?

All three run a worklet on the UI runtime. `scheduleOnUI` queues it and returns immediately with no result. `runOnUIAsync` queues it and returns a promise of the result. `runOnUISync` runs it and blocks the calling thread until it finishes, returning the result directly.

`runOnUISync` called from the JS thread runs the worklet right there, on the JS thread, while it holds the lock of the UI runtime. So it does not wait for native work on the main thread, but it does wait for a worklet that is running on the UI runtime at that moment. If that worklet takes long, the JS thread stalls, and if it waits synchronously for the JS thread (`runOnRNSync`), the two deadlock. Prefer the asynchronous forms; use synchronous cross-thread calls only for trivial reads, and never in code that might run while the other thread is waiting on you.

### Q11. What are `Shareable` and `Synchronizable` for, and why are they not the default?

They are the Worklets answers to "copying is the wrong model for this data". A `Shareable` is a value owned by one runtime that other runtimes can read and write, each access crossing the boundary; it suits data mostly used on its host and occasionally read elsewhere. A `Synchronizable` is memory not owned by any runtime, accessed with blocking reads and writes, non-blocking dirty reads, and explicit locks; it suits flags, counters and progress values polled by several runtimes.

They are not the default because shared mutable state across threads brings back everything JavaScript's single-threaded model was protecting you from: blocking, stale reads, lost updates with dirty writes, and deadlocks if you forget to unlock. They are also not reactive, so other runtimes must poll. I would use them for narrow cases, such as a cancellation flag a long worker loop checks or a progress value the UI runtime displays, and keep everything else as message passing.

### Q12. Does React Native support Web Workers?

Not in core. React Native 0.89 does not implement the `Worker` API. Its JavaScript runtime model is one Hermes runtime on the JS thread, and parallel JavaScript comes from libraries that create additional runtimes: `react-native-worklets` worker runtimes, Margelo's React Native Runtimes, and community packages that expose a Web Worker-style `Worker` and `postMessage` API over JSI and background threads.

All of them share the Web Worker model: separate heaps, message passing, copies. So code written for Web Workers ports conceptually, but not literally. Before adopting one, I would check New Architecture support, maintenance activity, how module imports work inside the worker, debugging support, and memory cost per runtime. For most apps Worklets is the safe default because Reanimated already depends on it and it is actively maintained.

### Q13. How do you move CPU-heavy work into native code without blocking anything?

Expose it as an asynchronous method that returns a promise. On iOS a TurboModule's async methods start on the module's serial method queue, and on Android on the shared native-modules thread; for heavy work I hand it off to an executor the module owns: a Swift `Task` or `@concurrent` function, a dedicated `DispatchQueue`, or a Kotlin coroutine on `Dispatchers.Default` with a scope cancelled in `invalidate()`. When done, resolve the promise from that thread; React Native schedules the JavaScript continuation on the JS thread.

With the Expo Modules API it is simpler: `AsyncFunction` bodies already run off the JS thread and Swift `async` closures are supported. In C++ TurboModules you run the work on a thread pool and resolve an `AsyncPromise`, which hops back through the `CallInvoker`. The rules in all cases: never touch the JS runtime off the JS thread, avoid sharing the default serial queue with quick calls, and stream large data from files or memory maps rather than passing it through JavaScript.

### Q14. How does `expo-background-task` work, and what are its limits?

It schedules deferrable periodic work through WorkManager on Android and `BGTaskScheduler` on iOS, and runs a JavaScript task defined with `TaskManager.defineTask` when the OS grants time. You register with `registerTaskAsync(name, { minimumInterval })`, where the interval is in minutes, defaults to 12 hours and cannot be less than 15 minutes.

The limits are the OS's limits. The interval is a minimum; iOS schedules based on usage, battery and network and may delay runs for hours or skip them. There is one worker for all JavaScript tasks. The task must be defined at module scope because the app may be started without any UI. It does not work in the iOS simulator. Tasks stop if the user force-quits the app. And the JavaScript runtime has to start within the OS budget, so tasks must be short, idempotent and resumable. It replaced `expo-background-fetch`, which is deprecated.

### Q15. iOS users say "offline changes only sync when I open the app". Is that a bug?

Mostly it is how iOS works, and the right response is to design for it rather than fight it. An iOS app is suspended seconds after leaving the foreground. `expo-background-task` uses a `BGTaskScheduler` processing task, which iOS runs only when the device is idle and conditions such as network are met, often at night, and not after a force quit. A native refresh task follows how often the user opens the app instead. Either way, for an app opened twice a day a background sync may rarely run.

What I can do: sync immediately when changes are made while online; on backgrounding, request a short grace period (`beginBackgroundTask`) to flush the outbox; use background `URLSession` uploads for large payloads, which continue while the app is suspended; register a background task as a bonus; and if the product truly needs prompt server-to-device updates, use push notifications. Then set expectations in the UI with a clear "pending sync" indicator. Promising "always synced" on iOS without push is promising something the platform does not provide.

### Q16. How do `react-native-background-fetch` and `expo-background-task` differ?

Both provide periodic background execution of JavaScript using the platforms' schedulers, both have the 15-minute minimum and the same iOS throttling. `expo-background-task` is the Expo-maintained module with a small API built on `expo-task-manager`, configured by prebuild in CNG projects, with a single worker for all tasks.

`react-native-background-fetch` is Transistorsoft's library with more options: on Android it can continue after the app is terminated using Headless JS, start on boot, and require a network type; it can schedule one-shot and custom periodic tasks with `scheduleTask`; and every handler must call `finish(taskId)`. On iOS neither can run after the user kills the app. I would pick the Expo module in an Expo app with simple needs, and the Transistorsoft library when Android needs terminated-state execution and fine control, accepting a native dependency and its configuration.

### Q17. Senior: your app must upload large inspection photos reliably even if the user locks the phone right after taking them. Design it.

The upload must not depend on JavaScript running, because the JS thread will be suspended. So JavaScript only enqueues: when a photo is taken, it writes the file and a record to a local outbox (SQLite) with an idempotency key, then hands the upload to a native mechanism that survives suspension.

On iOS, that is a background `URLSession` upload task from a file. The system performs the transfer even while the app is suspended and relaunches the app in the background to deliver completion, where native code marks the outbox record done. On Android, that is a WorkManager job with a network constraint, or a user-visible foreground service for very large batches with progress. The server accepts uploads idempotently, ideally resumable (chunked uploads or a resumable protocol) so a 50 MB photo on a bad connection does not restart from zero.

JavaScript's role is the UI: reading the outbox state and showing progress and failures. A periodic background task and app-foreground events re-enqueue anything stuck. The key decision is that durability lives in native code and the database, not in a JavaScript promise.

### Q18. Senior: a dashboard screen takes two seconds to become interactive on low-end Android. Profiling shows a 900 ms long task computing aggregates from 50,000 records in JavaScript. What do you do, in order?

First, question the work. Do we need 50,000 records on the device, or could the server return the aggregates? Can the aggregates be computed incrementally as records arrive and stored, so opening the screen only reads them? If the records live in SQLite, a `GROUP BY` query runs natively and returns a few rows, which is usually the biggest win and changes the data flow rather than the threading.

Second, if JavaScript must compute it, get it off the critical path: render the screen shell immediately with skeletons, then compute. If the computation is still needed quickly, move it to a worker runtime and pass only identifiers or have the worker load the data, so we are not trading a 900 ms computation for a 400 ms serialisation. If it is fine for it to arrive a little later, chunk it with a time budget so input stays responsive.

Third, guard against regression: a long-task metric for this screen in production, sampled by device class, and a performance budget in CI on a low-end device. And I would write the decision down, because the next developer will add a second aggregate in the component body.

### Q19. Senior: a team wants to adopt Worklets Bundle Mode across the app. What questions do you ask?

What problem it solves for us: Bundle Mode gives every runtime the full bundle, so worklets can import shared code and runtimes can call each other more freely, and some features such as worker-runtime networking need it. If our worklets are small animation functions, we do not need it.

Then cost and risk: it changes the Babel and Metro configuration, needs Metro 0.87.4 or newer, and affects Fast Refresh, so I would want to know how it behaves with our monorepo, our Metro version, our upgrade cadence and our CI caching. I would check memory, because each runtime evaluating the full bundle costs more than a runtime holding a few worklets, and startup if runtimes are created early. And ownership: who on the team understands it well enough to debug a "worklet not found" error at release time. My recommendation would be a spike on one feature with measurable benefit, with the configuration isolated so it can be reverted.

### Q20. Senior: how would you explain to a product manager why a "sync every 5 minutes in the background" requirement cannot be met as written?

I would explain that both operating systems decide when background work runs, to protect battery: iOS lets an app run for seconds after it leaves the screen and then schedules background refreshes on its own judgement, often hours apart, and not at all if the user swiped the app away. Android allows periodic work every 15 minutes at best, delayed further in battery saving modes. No app can guarantee five minutes, including the native apps the PM is comparing us with.

Then I would offer what achieves the underlying goal. If the goal is "users see fresh data when they open the app", sync on open and on return to foreground, which is fast and reliable. If it is "the server gets the user's changes promptly", sync immediately on change and use background transfer for large uploads. If it is "the device learns about server changes promptly", use push notifications. The conversation moves from an implementation detail to the user outcome, which is the senior part.

## Problem solving

### Problem 1: Migrate the legacy `InteractionManager` calls

An upgrade to React Native 0.87 fails because `InteractionManager` no longer exists. These are the three call sites. Migrate each one according to what it was trying to do.

```tsx
// 1. In a screen
useEffect(() => {
  const task = InteractionManager.runAfterInteractions(() => setShowHeavyChart(true));
  return () => task.cancel();
}, []);

// 2. In a list
const onEndReached = () => {
  InteractionManager.runAfterInteractions(() => loadNextPage());
};

// 3. In an analytics module
export function track(event: AnalyticsEvent) {
  InteractionManager.runAfterInteractions(() => queue.push(event));
}
```

#### Solution

1. **"Render the heavy chart after the push animation."** The intent is "after the transition". Use the navigator's event, then render at low priority:

```tsx
useEffect(() => {
  const unsubscribe = navigation.addListener('transitionEnd', (e) => {
    if (!e.data.closing) startTransition(() => setShowHeavyChart(true));
  });
  return unsubscribe;
}, [navigation]);
```

If the screen can also be reached without a transition (deep link on cold start), add a fallback such as an idle callback with a short timeout. Even better, make the chart cheaper or render it in a hidden `<Activity>` so it is ready when needed.

2. **"Load the next page."** Deferring a load the user is waiting for only makes the list feel slower. Remove the wrapper and call `loadNextPage()` directly, guarded against duplicate calls. If loading janks scrolling, the problem is the rendering of new rows (memoise rows, use FlashList), not the timing of the request.

3. **"Do not let analytics compete with interactions."** Pushing to an array is trivial; the expensive part is serialising and sending the batch. Push synchronously and flush with `requestIdleCallback` plus a `timeout`, and flush on background via `AppState`:

```typescript
export function track(event: AnalyticsEvent) {
  queue.push(event);
  if (flushHandle === null) {
    flushHandle = requestIdleCallback(() => {
      flushHandle = null;
      void flushQueue();
    }, { timeout: 5000 });
  }
}
```

The general lesson: `runAfterInteractions` was used for three different intents, and a mechanical replacement would preserve none of them.

### Problem 2: Choose the offloading strategy

For each feature, choose where the work runs and justify it in two sentences:

1. Fuzzy search over 3,000 contacts as the user types.
2. Generating a thumbnail grid for 200 photos picked from the gallery.
3. A drawing canvas where the stroke follows the finger with smoothing applied per point.
4. Nightly cleanup of cached files older than 30 days.
5. Verifying the signature of a 15 MB downloaded content pack.

#### Solution

1. **JS thread, debounced, with a precomputed index.** 3,000 short strings is small; a fuzzy matcher over a prebuilt lowercased index takes a few milliseconds per query. If profiling shows long tasks on low-end devices, build the index once in a worker runtime and keep querying there, returning only the top 50 ids.
2. **Native, on background threads, with caching.** Thumbnail generation is image decoding and resizing, which platform APIs do with hardware help; an image library like `expo-image` or a native module produces the thumbnails off the JS thread and caches them, and JavaScript only receives URIs.
3. **UI runtime worklets with Gesture Handler (and Skia for drawing).** Per-point smoothing must run every frame in sync with the finger, so it belongs on the UI runtime; React state is updated only when a stroke ends, through `scheduleOnRN`.
4. **OS background task, native file operations.** Register an `expo-background-task` (or WorkManager job) with a long interval; the task lists and deletes files with native file system calls and is idempotent, because it may run rarely or be cut short.
5. **Native code.** Hashing and signature verification are cryptographic work that platform libraries (CryptoKit, `java.security`) do fast while streaming from disk; doing it in JavaScript would load 15 MB into the heap and block for seconds, and JavaScript crypto implementations are easier to get wrong.

### Problem 3: Design a resumable background sync for a field service app

Technicians work offline for hours, editing job records and attaching signatures. Design how changes reach the server: what runs in JavaScript, what runs natively, how background execution is used, and how you guarantee nothing is lost or duplicated.

#### Solution

**Data.** All edits write to a local SQLite database in a transaction that also appends an outbox entry: `{ id, jobId, operation, payload, idempotencyKey, attempt, createdAt }`. Attachments are files on disk referenced by the entry. The UI reads from the database, never from in-flight requests.

**Flushing.** One `flushOutbox(budget)` function processes entries in order per job (a keyed serial queue), sends each with its idempotency key, deletes it on success, and backs off on failure with a capped exponential delay stored in the entry. It checks the time budget before each entry and stops cleanly, so any trigger can call it safely.

**Triggers.** App start, return to foreground (`AppState`), network reconnection, immediately after a local edit when online, and a periodic `expo-background-task` (or `react-native-background-fetch` when Android needs terminated-state runs). The background task is a bonus, not the guarantee.

**Large files.** Signatures and photos upload through native background transfer (background `URLSession` on iOS, WorkManager with a network constraint on Android), so they continue while the app is suspended. The outbox entry records the native transfer id; completion updates the database natively.

**Correctness.** Idempotency keys make retries safe. Per-job ordering keeps "create job note" before "edit job note". The server returns a version per record, and conflicts (another technician edited the same job) are surfaced in the UI for resolution rather than silently overwritten.

**Visibility.** The UI shows a pending count and last successful sync time, and a manual "sync now". Metrics: outbox age at flush, failure reasons, background task run frequency by platform. Those numbers usually end the debate about how often background tasks really run.

## Recap

- "Background" means **later on the JS thread**, **now on another thread**, or **while the app is not in the foreground**; pick the tool for the one you need.
- `InteractionManager` was deprecated (0.80 docs), became a stub that no longer waited for interactions, and was **removed in 0.87**; use navigator transition events and `requestIdleCallback`, chosen per call site.
- **Chunk** long JavaScript with a time budget and yield with a **macrotask**; microtasks do not yield.
- React transitions and `<Activity>` reprioritise **rendering**; they cannot split one slow function.
- **Worklets 0.15**: UI runtime for per-frame work on the main thread, **worker runtimes** (`createWorkletRuntime`, `scheduleOnRuntime`, `runOnRuntimeAsync`) for heavy JavaScript, `scheduleOnRN` to talk back to React; `runOnJS`, `runOnUI` and `runOnRuntime` are deprecated.
- Worklet inputs and captured values are **copied**; copying is JS-thread work, so send small inputs and return small results. `Shareable` and `Synchronizable` are explicit, lock-based exceptions.
- React Native core has **no Web Workers**; worker runtimes and libraries such as Margelo's React Native Runtimes provide isolate-like parallelism.
- Native-shaped work (crypto, images, DB, compression) goes to **native modules on their own executors**, resolving promises back to the JS thread.
- **Background execution** is OS-scheduled and opportunistic: `expo-background-task` (WorkManager and `BGTaskScheduler`, minimum 15 minutes, define tasks at module scope), `react-native-background-fetch` (Android headless runs, always `finish`), background transfers for large uploads, push for prompt server updates.
