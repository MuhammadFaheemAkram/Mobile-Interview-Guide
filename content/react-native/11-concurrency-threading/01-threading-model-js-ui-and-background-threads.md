---
title: "Threading Model: JS, UI and Background Threads"
summary: Which thread runs what in a New Architecture React Native app, what blocks what, how dropped frames happen, and how the model maps to Dart isolates, Swift actors and GCD queues.
level: advanced
tags: [react-native, threading, js-thread, ui-thread, fabric, turbomodules, hermes, jsi, performance]
checked: 2026-12-23
---

## Overview

A React Native app is a native app with a JavaScript engine inside it. The native side owns the main thread (also called the UI thread), the views, touches, scrolling and native animations. Your React code runs in a single JavaScript runtime (Hermes) on its own thread, the **JS thread**. Between them sits the C++ core of the New Architecture: Fabric (the renderer), TurboModules (native modules) and JSI (the interface that lets C++ and JavaScript call each other directly).

The single most important fact: **all of your React and JavaScript code runs on one thread**. Components render there, effects run there, event handlers run there, promise callbacks and timers run there, and `JSON.parse` of a 5 MB response runs there. JavaScript has no shared-memory threads that app code can spawn. Concurrency in JavaScript means interleaving work on one thread through an event loop, not running two pieces of JavaScript at the same time.

Interviewers ask about this because almost every React Native performance problem and many correctness problems come back to it: why a list stutters when a reducer is slow, why a button feels dead during a sync, why scrolling stays smooth while taps are ignored, why an animation freezes when the JS thread is busy but another one does not, why a synchronous native call can deadlock, and what you would move to a worklet, a native thread or the server.

This topic covers the threads, what runs on each, the path from `setState` to pixels, what blocks what, how to measure it and how the model compares with Flutter and Swift. The event loop itself (tasks, microtasks, the rendering step) is covered in the "Bridgeless Mode and the Event Loop" topic and the JavaScript "Event Loop, Microtasks and Timers" topic. Async correctness is in the next topic, and moving work off the JS thread in the one after.

> [!NOTE]
> **Coming from Flutter or iOS:** the JS thread is to React Native what the root isolate is to Flutter: your app logic and your UI description run there, one event at a time. But React Native has no raster thread of its own: the views it creates are real `UIView` and `android.view.View` objects, drawn by the platform on the main thread like any native app. In Swift terms, think of all JavaScript as isolated to one actor: there are no data races inside JavaScript, but every `await` is a point where other work can interleave, exactly like actor reentrancy.

## How it works under the hood

### The threads in a running app

Since React Native 0.82 every app runs the New Architecture in bridgeless mode; there is no other mode. The threads you need to know:

| Thread | What runs there | Who owns it |
| --- | --- | --- |
| **Main / UI thread** | Touch delivery, native view creation and updates (the Fabric mount phase), scrolling, native-driver Animated, Reanimated UI worklets, UIKit and Android view APIs | The platform |
| **JS thread** | The Hermes runtime: React render, reconciliation, effects, event handlers, timers, promise callbacks, your business logic, `JSON.parse`, most of Fabric's render and commit work (Yoga layout and, on Android, the tree diff, in C++) for React updates | React Native |
| **Native module threads** | Asynchronous TurboModule methods. On iOS modules that do not supply their own `methodQueue` share one serial GCD queue; on Android async methods run on a shared native-modules background thread | React Native |
| **Platform worker threads** | Networking (`NSURLSession`, OkHttp), image decoding and caching, file I/O, database drivers, media, anything a library dispatches itself | The platform and libraries |
| **Hermes GC thread** | Most of the work of Hermes's concurrent garbage collector (Hades), so collections rarely pause the JS thread for long | Hermes |
| **Worklet worker runtimes** | Optional extra JavaScript runtimes created by `react-native-worklets`, each on its own thread with its own heap | `react-native-worklets` |

A few points matter more than the table suggests.

**The JS runtime is single-threaded by contract.** A Hermes `jsi::Runtime` is not thread-safe. Only one thread may touch it at a time, and in practice only the JS thread does. Native code that finishes work on another thread must schedule a callback back onto the JS thread (through the `CallInvoker` that every TurboModule receives) before it can resolve a promise or call a JavaScript function. This is why you never "call into JS from a background thread": you post a job to the JS thread and it runs when the event loop gets to it.

**Fabric is thread-agnostic, React is not.** Fabric's shadow tree lives in C++ and its trees are immutable, so a commit can be computed on any thread and then swapped in atomically. For updates that start in React, the render (your components) and the Yoga layout happen on the JS thread, and the view mutations are applied on the UI thread. The tree diff in between, which produces the list of mutations, runs on the JS thread on Android and on the UI thread on iOS. Libraries like Reanimated can also commit to the shadow tree from the UI thread. The details are in the "Fabric Renderer and Yoga" topic.

**There is no shadow thread any more.** In the legacy architecture, layout ran on a separate "shadow queue" and every call between JavaScript and native went through an asynchronous, batched JSON bridge. Both are gone: layout runs where the commit runs, and calls go through JSI. Interviewers still ask about the bridge to check that you know why it was replaced (covered in "The Legacy Bridge and the New Architecture").

### From `setState` to pixels

```mermaid
sequenceDiagram
  participant UI as UI thread
  participant JS as JS thread
  participant CPP as Fabric C++
  UI->>JS: touch event dispatched
  JS->>JS: onPress runs and calls setState
  JS->>JS: React renders components
  JS->>CPP: new shadow tree, Yoga layout
  CPP->>UI: diff the trees, mount the view mutations
  UI->>UI: create and update native views
  UI->>UI: platform draws the next frame
```

1. A touch arrives on the UI thread. Fabric turns it into an event and dispatches it to JavaScript (since 0.88 with W3C-style capture and bubble phases).
2. Your handler runs on the JS thread and calls `setState`.
3. React renders the affected components (still on the JS thread), producing a new React element tree.
4. Fabric clones the changed shadow nodes in C++, runs Yoga layout and diffs the new tree against the old one, producing a list of mutations (create, update props, insert, remove). On iOS this diff runs on the UI thread, at the start of step 5.
5. The mutations are handed to the UI thread, which applies them to real native views in the **mount** phase.
6. The platform draws the next frame.

Steps 2 to 4 are JS-thread work (except for the diff on iOS), step 5 is UI-thread work. If the JS thread is busy when the touch arrives, step 2 waits. If step 3 takes 120 ms, nothing on screen changes for 120 ms. If step 5 is heavy (thousands of views mounted at once), the UI thread misses frames even though JavaScript is idle.

### The frame budget and the two frame rates

At 60 Hz a frame is 16.7 ms; at 120 Hz (ProMotion iPhones, many Android phones) it is 8.3 ms. React Native has two independent frame rates:

- **UI frame rate**: does the main thread produce a frame every vsync? It drops when mounting is heavy, when native code does work on the main thread, or when large images decode on the main thread.
- **JS frame rate**: can the JS thread run its per-frame work (JS-driven animations, `requestAnimationFrame` callbacks, responding to events) every frame? It drops whenever any single piece of JavaScript runs longer than a frame.

This split explains a classic observation: **a `ScrollView` keeps scrolling smoothly while the JS thread is frozen**, because scrolling is native and lives entirely on the UI thread. But `onScroll` handlers, `onEndReached`, `FlatList` rendering of new rows, and taps on rows all need JavaScript, so a long list can scroll smoothly into blank space (the virtualised list cannot render rows fast enough) while taps do nothing.

### What blocks what

| If this is busy | Still works | Stops or lags |
| --- | --- | --- |
| **JS thread** (long reducer, big `JSON.parse`, heavy render, sync crypto in JS) | Native scrolling, native-driver Animated, Reanimated animations and gestures running on the UI runtime, native views, video playback | Touch handlers, `setState` updates, JS-driven animations, timers and promise callbacks, `FlatList` row rendering, navigation transitions that wait on JS, network results being applied |
| **UI thread** (huge mount, main-thread native work, sync image decode, layout of a giant native view) | JavaScript keeps running and queueing updates (on Android its timers wait too, because the UI thread fires them) | Everything visible: scrolling, animations of every kind, touches |
| **The default native module queue** (slow disk or SQLite call in an async method) | JS and UI threads | Later async calls to every module on that queue, because it is serial; their promises resolve late |
| **The JS thread waiting on a synchronous native call** | UI thread, unless the native call itself waits for the UI thread | Everything on the JS thread for the duration of the call |

The last row is where deadlocks come from. A synchronous TurboModule method runs **on the JS thread** and blocks it until it returns. If that method synchronously dispatches to the main thread (to read a `UIView` property, for example) while the main thread is synchronously waiting for JavaScript (for example a worklet inside a `runOnRNSync` call, or a native component that synchronously asks JS for something), both threads wait for each other forever.

### Native module threading in more detail

| Method kind | iOS | Android |
| --- | --- | --- |
| Synchronous (returns a value directly) | Runs on the JS thread, blocks it | Runs on the JS thread, blocks it |
| Asynchronous (`void` or `Promise`) | Enqueued on the module's `methodQueue`: by default one serial GCD queue shared by all modules without their own, or the queue the module returns (often `dispatch_get_main_queue()` for UIKit work) | Runs on the shared native-modules background thread. UI work must be posted with `UiThreadUtil.runOnUiThread` |
| Expo Modules `AsyncFunction` | Runs off the JS thread on a background queue by default; `.runOnQueue(.main)` pins it to the main queue | Runs off the JS thread by default; can be pinned to the main thread |
| C++ TurboModule | Sync methods on the JS thread; for async work you start your own thread or executor and come back with `CallInvoker` | Same, shared C++ code |

Two senior consequences follow. First, the default iOS queue is **serial and shared**: in the legacy architecture each module got its own queue, but in 0.89 one slow call in a "Storage" module delays later async calls to every module that did not bring its own `methodQueue`. Second, the Android background thread is **shared** in the same way, so one module doing blocking I/O there delays other modules' async methods. Heavy native work should be moved to the module's own executor (a GCD queue, Swift concurrency, a Kotlin coroutine dispatcher) and the promise resolved from there. Promise resolution is thread-safe: the runtime schedules the actual JavaScript continuation onto the JS thread.

### Why the JS thread has no shared-memory threads

JavaScript as a language was designed around run-to-completion: a function, once started, runs until it returns without any other JavaScript interrupting it. That rule makes reasoning simple (no locks, no torn writes) and it is baked into every engine, including Hermes. The web added parallelism through **Web Workers**: separate runtimes with separate heaps that communicate by message passing. React Native core does not ship the Web Worker API. Libraries fill the gap with the same idea: separate runtimes on separate threads, values copied or serialised between them. `react-native-worklets` worker runtimes, Margelo's React Native Runtimes and community Web Worker implementations all follow that shape (covered in "Offloading Work, Worklets and Background Tasks").

So the honest summary of JavaScript concurrency in React Native is:

- **Concurrency** (many operations in flight at once): yes, through async I/O handled by native threads and an event loop that interleaves callbacks on the JS thread.
- **Parallelism inside one runtime** (two JavaScript functions executing at the same instant on the same heap): never.
- **Parallelism across runtimes**: yes, with separate heaps and copying, like Dart isolates.

### Comparing with Flutter and Swift

| Concept | React Native | Flutter / Dart | Swift / iOS |
| --- | --- | --- | --- |
| Where app logic and UI description run | One JS thread, one Hermes runtime | The root isolate (since Flutter 3.29 it runs on the platform thread by default on iOS and Android) | Main actor for UI, other actors and the cooperative pool for the rest |
| Who draws | Platform views drawn by UIKit or Android on the main thread | Flutter's engine rasterises on its raster thread | UIKit or SwiftUI on the main thread, Core Animation render server |
| Event loop | Task queue plus microtask queue, run by React Native's C++ `RuntimeScheduler` | Event queue plus microtask queue per isolate | Main run loop plus actors' executors |
| Parallel code | Separate runtimes (worklet runtimes, library workers), native threads | Isolates (`Isolate.run`, `compute`) with separate heaps | Threads with shared memory, made safe by actors and `Sendable` |
| Data between parallel units | Serialised copies (or library shared-memory primitives) | Message passing, copies; some objects transferable | Shared references checked by `Sendable` |
| Data races possible in app code | No, inside one runtime | No, inside one isolate | Prevented at compile time in Swift 6 language mode |
| Logical races at suspension points | Yes, at every `await` | Yes, at every `await` | Yes, at every `await` on an actor (reentrancy) |

> [!NOTE]
> **Coming from Flutter or iOS:** a TurboModule's iOS `methodQueue` is literally a `DispatchQueue`, and the shared default one is serial, so everything you know about serial queues applies: FIFO order, no parallelism between methods on it, and a deadlock if code on that queue does `sync` back onto itself. The JS thread is closest to a Dart isolate's event loop: same task queue and microtask queue model, same "never block it" rule, same reason (`Future` and `Promise` are near twins).

### Measuring it

- **Perf Monitor** (dev menu) shows UI and JS frame rates separately. Two numbers, two threads.
- **React Native DevTools Performance panel** records the JS thread's work and, since 0.89, a Frames track that shows dropped frames next to the tasks that caused them.
- **`PerformanceObserver` with `longtask` entries**, stable since React Native 0.83 and available in production builds, reports any task on the JS thread that ran longer than 50 ms. It is the cheapest way to measure JS thread blocking in the field.
- **Platform profilers** (Xcode Instruments Time Profiler, Android Studio CPU profiler, Perfetto) show every thread, including the main thread and native module queues. Use them when the UI frame rate drops but the JS thread looks idle.

The tools themselves are covered in the "Debugging and Profiling Tools" topic.

## Code examples

### Watching for long tasks in production

```typescript
// src/perf/longTaskMonitor.ts
// PerformanceObserver and the Long Tasks API are stable since React Native 0.83
// and work in release builds. React Native's own TypeScript types do not declare
// PerformanceObserver, so add a small global declaration for it.

type LongTaskReport = { durationMs: number; startTime: number; screen: string | null };

export function startLongTaskMonitor(
  getCurrentScreen: () => string | null,
  report: (entry: LongTaskReport) => void,
): () => void {
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      // Every entry here is a task on the JS thread that ran for more than 50 ms.
      if (entry.duration < 100) continue; // keep the signal, drop the noise
      report({
        durationMs: Math.round(entry.duration),
        startTime: entry.startTime,
        screen: getCurrentScreen(),
      });
    }
  });

  observer.observe({ entryTypes: ['longtask'] });
  return () => observer.disconnect();
}
```

Attach the current screen name from your navigation state so the dashboard can say "the Orders screen blocks the JS thread for 400 ms on open", which is actionable. Sample the reports: sending every entry from every device is its own performance problem.

### A JS-thread lag probe for older targets and tests

```typescript
// A heartbeat that measures how late a timer fires. If the JS thread is blocked,
// the callback runs late by roughly the blocking time.
export function startJsLagProbe(onLag: (lagMs: number) => void, intervalMs = 100) {
  let expected = performance.now() + intervalMs;

  const id = setInterval(() => {
    const now = performance.now();
    const lag = now - expected;   // time the event loop could not get to us
    expected = now + intervalMs;
    if (lag > 50) onLag(Math.round(lag));
  }, intervalMs);

  return () => clearInterval(id);
}
```

This is cruder than the Long Tasks API (it only sees blocking that overlaps the timer) but it works on any engine, including plain Node with real timers, which makes it useful in performance regression tests. (With Jest's fake timers it always reports zero, because the clock only moves when the test moves it.)

### Seeing the difference between JS-driven and native-driven animation

```tsx
import { useEffect, useRef } from 'react';
import { Animated, Button, Easing, StyleSheet, View } from 'react-native';

function useSpin(useNativeDriver: boolean) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(value, {
        toValue: 1,
        duration: 1000,
        easing: Easing.linear,
        useNativeDriver, // true: frames computed on the UI thread
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [value, useNativeDriver]);
  return value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
}

function blockJsThread(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Busy loop: nothing else can run on the JS thread until this returns.
  }
}

export function ThreadDemo() {
  const jsSpin = useSpin(false);
  const nativeSpin = useSpin(true);

  return (
    <View style={styles.row}>
      {/* Freezes during the block: every frame needs JavaScript. */}
      <Animated.View style={[styles.box, { transform: [{ rotate: jsSpin }] }]} />
      {/* Keeps spinning: the animation was handed to the UI thread at start. */}
      <Animated.View style={[styles.box, { transform: [{ rotate: nativeSpin }] }]} />
      {/* The press itself is handled on the JS thread, then blocks it for 2 s. */}
      <Button title="Block JS for 2 s" onPress={() => blockJsThread(2000)} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 24, padding: 24 },
  box: { width: 48, height: 48, backgroundColor: '#3b82f6' },
});
```

Run it on a device and press the button: the left square stops, the right one keeps turning, and the button stays visually pressed because showing it released needs the JS thread too, which is busy until the loop returns. This one demo answers half of the threading questions you will be asked.

### Keeping a native module's work off its serial queue (Kotlin)

```kotlin
// android/src/main/java/com/acme/imaging/NativeImagingModule.kt
// A Turbo Native Module whose async method would otherwise run on the shared
// native-modules thread. Heavy work moves to a coroutine dispatcher instead.
package com.acme.imaging

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class NativeImagingModule(context: ReactApplicationContext) :
    NativeImagingSpec(context) {           // generated by Codegen from the TS spec

    // Our own scope: CPU work on Dispatchers.Default, never on the shared thread.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    override fun blurhash(uri: String, promise: Promise) {
        scope.launch {
            try {
                val hash = BlurhashEncoder.encode(uri)   // CPU heavy, 50 to 200 ms
                promise.resolve(hash)                    // thread-safe; JS runs it on the JS thread
            } catch (e: Exception) {
                promise.reject("E_BLURHASH", e.message, e)
            }
        }
    }

    override fun invalidate() {
        scope.cancel()                                   // module torn down with the runtime
        super.invalidate()
    }

    companion object { const val NAME = NativeImagingSpec.NAME }
}
```

The iOS equivalent either returns a dedicated concurrent queue from `methodQueue` or, more commonly in Swift, starts a `Task` (or a `@concurrent` function) and resolves the promise from it. Writing the module end to end is covered in "Turbo Native Modules in Practice".

### Coming back to the JS thread from C++

```cpp
// shared/NativeHasher.cpp: a C++ TurboModule method that hashes a large buffer
// off the JS thread and resolves a Promise when done.
#include "NativeHasher.h"
#include <react/bridging/Promise.h>
#include <thread>

namespace facebook::react {

AsyncPromise<std::string> NativeHasher::sha256(jsi::Runtime& rt, std::string input) {
  auto promise = AsyncPromise<std::string>(rt, jsInvoker_);

  // Never touch `rt` from the worker: the runtime belongs to the JS thread.
  std::thread([input = std::move(input), promise]() mutable {
    std::string digest = computeSha256(input);  // pure C++, no JSI here
    promise.resolve(std::move(digest));         // AsyncPromise hops to the JS thread via CallInvoker
  }).detach();

  return promise;
}

} // namespace facebook::react
```

In production you would use a bounded thread pool rather than a detached thread per call, but the rule the example shows is the one that matters: compute anywhere, touch the `jsi::Runtime` only on the JS thread.

## Pitfalls and interview traps

> [!TRAP]
> **"`async` functions run in the background."** In JavaScript, `async` only means the function returns a promise and can pause at `await`. Every line of it runs on the JS thread. A CPU-heavy loop inside an `async` function blocks the JS thread exactly as much as the same loop in a normal function. What runs elsewhere is the native work behind some awaits (network I/O, disk I/O), not your JavaScript.

> [!TRAP]
> **"`Promise.all` runs the requests in parallel threads."** It starts several operations and waits for all of them. The network requests really do proceed concurrently because native networking threads handle them. Any JavaScript in their `.then` callbacks still runs one callback at a time on the JS thread. `Promise.all` over CPU-bound JavaScript gives no speed-up at all.

> [!TRAP]
> **"`fetch` blocks the JS thread."** It does not: the request runs on native networking threads. But turning the response into objects does run on the JS thread: `await response.json()` on a multi-megabyte payload can be a 100 ms long task. Paginate, ask the server for less, or parse off-thread (a worker runtime or native code).

> [!TRAP]
> **"Scrolling is smooth, so the JS thread is fine."** Native scrolling does not need JavaScript. The JS thread can be frozen while the list scrolls; you notice only when rows go blank, `onEndReached` fires late, or taps are ignored. Check the JS frame rate or long tasks, not just how the scroll feels.

> [!TRAP]
> **"`useNativeDriver: true` makes every animation run off the JS thread."** It moves the per-frame interpolation of that animation to the UI thread after start. Starting it, stopping it, and anything that reacts to its value in JavaScript (listeners, `onScroll` handlers that set state) still need the JS thread. Before React Native 0.89 layout properties could not use the native driver at all; since 0.89 the shared animation backend allows layout props with `useNativeDriver: true`.

> [!WARNING]
> A synchronous native method runs on the JS thread and blocks it until it returns. Disk reads, keychain access, SQLite queries and anything that waits for the main thread do not belong in synchronous methods. Synchronous calls are for cheap, in-memory answers (a cached value, a device constant).

> [!TRAP]
> **"Calling into JavaScript from a native background thread is fine because JSI is synchronous."** JSI calls are synchronous on the thread that owns the runtime. Touching a `jsi::Runtime`, a `jsi::Value` or a `jsi::Function` from any other thread is undefined behaviour and crashes in ways that are hard to reproduce. Post a job with the `CallInvoker` (or resolve a `Promise`, which does it for you).

> [!TRAP]
> **"Hermes is multithreaded because its garbage collector runs on another thread."** Hermes uses a concurrent collector that does most of its marking on a background thread, but your JavaScript still runs on one thread. The GC thread never runs your code.

> [!WARNING]
> On iOS the default `methodQueue` is one serial queue shared by all modules without their own. A slow operation in one method (a full-database export) delays every later async method on that queue, including quick ones in other modules. Users see "the app is slow to save settings" with no JS-thread signal at all.

## Interview questions

### Q1. Which threads does a React Native app use, and what runs on each?

The main thread, also called the UI thread, is owned by the platform. It receives touches, scrolls native scroll views, runs native-driver and Reanimated animations, and applies Fabric's view mutations in the mount phase. The JS thread runs the Hermes runtime: all React rendering, effects, event handlers, timers, promise callbacks and business logic, plus, for React-initiated updates, Fabric's Yoga layout and, on Android, its tree diff in C++. Native modules run their asynchronous methods off the JS thread: on iOS on one shared serial GCD queue by default, on Android on a shared background thread. Then there are platform and library threads: networking, image decoding, database drivers, and the Hermes concurrent GC thread.

In the New Architecture there is no separate shadow thread and no bridge: layout runs where the commit runs, and calls between JavaScript and C++ go through JSI. If the app uses `react-native-worklets`, there is also the UI runtime (a second JavaScript runtime executed on the main thread) and optionally worker runtimes on their own threads.

### Q2. Walk me through what happens between a tap and the screen updating.

The touch arrives on the UI thread. Fabric's event system turns it into an event and dispatches it to JavaScript, which since 0.88 follows the W3C model with capture and bubble phases. When the JS thread reaches that task in its event loop, the `onPress` handler runs and calls `setState`. React then renders the affected components on the JS thread and hands the new element tree to Fabric, which clones the changed shadow nodes in C++, runs Yoga layout, and diffs old against new to produce view mutations. Those mutations are scheduled onto the UI thread, which creates and updates the native views, and the platform draws the next frame.

Everything up to the layout is JS-thread time; the diff is too on Android, while on iOS it runs on the UI thread just before the mutations are applied. So the user perceives latency as "JS thread queue time plus handler time plus render time plus mount time". When someone says "taps feel laggy", I first ask whether the JS thread was busy before the tap (queue time), then whether the render is heavy, and only then look at mounting.

### Q3. Why does a ScrollView keep scrolling smoothly when the JS thread is blocked, but a FlatList shows blank rows?

Scrolling is implemented natively: the platform scroll view tracks the finger and moves its content on the UI thread with no JavaScript involved. A blocked JS thread does not affect it.

`FlatList` is a virtualised list written in JavaScript. It renders only a window of rows and renders more as you scroll, which requires `onScroll` events to reach JavaScript and React to render new rows. If the JS thread is busy, scroll events queue up, new rows are not rendered, and the native scroll view scrolls into empty space. The fix is to keep the JS thread free during scrolling (cheap `renderItem`, memoised rows, no heavy `onScroll` handlers that set state), increase the render window where memory allows, or use FlashList, whose recycling reduces the JavaScript work per new row. The list topic covers the tuning.

### Q4. What does "the JS thread is blocked" actually mean, and how do you detect it?

It means some piece of JavaScript is running and has not returned, so the event loop cannot take the next task: no event handler, timer, promise callback or React update can run. JavaScript is run-to-completion, so a single long function, a heavy render or a big `JSON.parse` blocks everything for its whole duration.

In development I look at the Perf Monitor's JS frame rate and record the JS thread in the React Native DevTools Performance panel, which since 0.89 has a Frames track lining up dropped frames with the tasks that caused them. In production I use `PerformanceObserver` with `longtask` entries, stable since 0.83 and available in release builds, and attach the current screen to each report. On older setups a timer-drift heartbeat does a rougher version of the same job.

### Q5. How is JavaScript concurrency different from Swift concurrency or Dart isolates?

Inside one JavaScript runtime there is exactly one thread of execution. Concurrency comes from the event loop: many operations are in flight, native threads do the I/O, and their completions are queued as tasks or microtasks that run one at a time. So there are never data races between two pieces of JavaScript, but there are logical races at every `await`, because other tasks can run while a function is suspended.

Swift has real shared-memory threads. Swift concurrency makes them safe with actors and `Sendable` checking, and the closest equivalent to the JS thread is a single actor such as the main actor: serial, reentrant at `await`. Dart is the closest relative: each isolate has one thread of execution, an event queue and a microtask queue, and parallelism means spawning another isolate with its own heap and copying messages between them. JavaScript in React Native works the same way, except that core does not give you an isolate API; worklet runtimes and library workers provide it.

### Q6. Can two pieces of JavaScript ever run at the same time in a React Native app?

Within one runtime, never. Across runtimes, yes. If the app uses `react-native-worklets`, the UI runtime runs worklets on the main thread while the main runtime runs React on the JS thread, at the same instant. Worker runtimes add more. Each runtime has its own heap, globals and module instances, so they cannot see each other's variables. Data crosses between them by serialisation (closures captured into a worklet are copied when it is scheduled) or through explicit shared primitives such as the Worklets `Synchronizable`, which uses locks under the hood.

So the precise answer is: "JavaScript code that can see the same variables never runs in parallel. Parallel JavaScript exists only in separate runtimes that share nothing by default."

### Q7. Where do asynchronous native module methods run on iOS and Android?

On iOS, an asynchronous TurboModule method (returning `void` or a `Promise`) is enqueued on the module's method queue. By default that is one serial GCD queue shared by all modules that do not supply their own (the legacy architecture made one per module); a module can return another queue from `methodQueue`, typically the main queue when it must call UIKit. On Android, asynchronous methods run on a shared native-modules background thread, and UI work has to be posted to the main thread explicitly. Synchronous methods on both platforms run on the JS thread itself.

The production implications: the default place is shared and serial on both platforms, so one slow method delays the async methods of other modules too. For anything heavy I give the module its own executor (a coroutine dispatcher, a concurrent queue, Swift concurrency) and resolve the promise from there. Resolving is thread-safe because the runtime hops back to the JS thread to run the JavaScript continuation.

### Q8. What is wrong with this native module method?

```swift
// iOS, inside a TurboModule
@objc func currentScreenBrightness() -> NSNumber {   // synchronous method
  var value: CGFloat = 0
  DispatchQueue.main.sync {
    value = UIScreen.main.brightness
  }
  return NSNumber(value: Double(value))
}
```

A synchronous method runs on the JS thread and blocks it until it returns. Here it then blocks again waiting for the main thread with `DispatchQueue.main.sync`. In the normal case that just costs a thread hop while JavaScript is frozen. In the bad case the main thread is itself synchronously waiting for the JS thread (a native component that synchronously calls into JavaScript, or a worklet inside `runOnRNSync`), and the two threads deadlock: the app freezes with no crash log until the watchdog kills it.

The fix is to make the method asynchronous and let it run on the main queue (return the main queue from `methodQueue` or dispatch asynchronously to main and resolve a promise), or to cache the value natively and observe changes so the synchronous method can answer from memory without touching the main thread.

### Q9. Why was the old bridge a threading problem, and what did the New Architecture change?

In the legacy architecture every call between JavaScript and native was serialised to JSON, batched, and sent asynchronously across the bridge. There was no way for JavaScript to call native synchronously (apart from a few hacks), so things like measuring a view always took at least one round trip. Layout ran on a separate shadow thread, which meant three threads had to hand data around for every update, and the batches could pile up under load ("bridge congestion").

The New Architecture replaced that with JSI: JavaScript holds references to C++ host objects and calls them directly, synchronously, with no serialisation. Fabric moved the shadow tree into C++, with immutable trees that can be committed from any thread, and layout happens as part of the commit. TurboModules load lazily and get typed interfaces from Codegen. The threading consequence is that synchronous calls are now possible and cheap, which is both a gift (synchronous layout reads, `useLayoutEffect` measurement before paint) and a responsibility (a slow synchronous call now blocks the JS thread directly).

### Q10. A senior engineer says "just make the native call synchronous, JSI is fast". How do you respond?

JSI makes the call itself fast: no JSON, no queue. It does nothing for the work the native side does. A synchronous method that takes 30 ms blocks the JS thread for 30 ms, which is two dropped frames at 60 Hz and nearly four at 120 Hz, and every touch and timer waits behind it. So I would ask what the method does. If it returns something already in memory (a cached flag, a constant, a value maintained by a native observer), synchronous is the right choice: it avoids an async round trip and simplifies the JavaScript. If it does I/O, takes a lock that other threads hold, or needs the main thread, it should be asynchronous.

The team-level answer is a convention: synchronous methods must be constant time and non-blocking, enforced in code review and documented in the spec file, because once JavaScript code depends on a synchronous API it is expensive to make it async later.

### Q11. What does this print, and in what order?

```typescript
console.log('A');
setTimeout(() => console.log('B'), 0);
Promise.resolve().then(() => console.log('C'));
const start = Date.now();
while (Date.now() - start < 500) {}  // busy for 500 ms
console.log('D');
```

It prints `A`, `D`, `C`, `B`, and `D` appears about 500 ms after `A`. The busy loop is part of the current task, and JavaScript runs to completion, so neither the timer nor the promise callback can run until the script finishes, even though the timer's 0 ms delay has long passed. When the task ends, the microtask queue is drained (`C`), and only then does the event loop take the next task, the timer (`B`).

The threading lesson: the timer's delay is a minimum, not a promise. Every timer, promise callback, touch handler and React update in the app was delayed by that loop.

### Q12. How do Animated with the native driver, Reanimated, and JS-driven animations differ in threading terms?

A JS-driven animation (`useNativeDriver: false`, or a manual `requestAnimationFrame` loop that calls `setState`) computes every frame on the JS thread and sends the new values to native. If the JS thread is busy for one frame, that frame is dropped.

With `useNativeDriver: true`, Animated serialises the whole animation graph (values, interpolations, timing configuration) to native when the animation starts, and from then on the UI thread computes each frame. A busy JS thread no longer affects it, but reacting to the value in JavaScript (listeners, chaining that depends on JS logic) still needs the JS thread. React Native 0.85 introduced a shared animation backend; in 0.89 it is on by default for Animated and lets the native driver animate layout props, while Reanimated can opt into it.

Reanimated runs worklets, small JavaScript functions, in a separate runtime on the UI thread. Animation logic, gesture handling and even conditional logic can run there every frame without touching the JS thread. The cost is the discipline that comes with a second runtime: captured values are copied, and talking back to React requires scheduling onto the JS thread (`scheduleOnRN` in current Worklets). Details are in the Reanimated topic.

### Q13. How would you explain the JS thread to a Flutter engineer?

I would say it is the root isolate. It has an event queue and a microtask queue that behave like Dart's: a microtask scheduled now runs before any timer or event, and an `await` resumes as a microtask. Your widgets' equivalent, React components, build there, and expensive work there causes jank the same way expensive `build` methods do.

The differences are where it gets interesting. Flutter draws its own pixels on the raster thread, so a slow `build` delays the frame but rasterisation runs separately. React Native uses platform views drawn by the platform on the main thread, so the second half of the pipeline is UIKit or Android, not Skia or Impeller. And Flutter gives you `Isolate.run` in the language; React Native gives you nothing in core and relies on worklet runtimes or native modules for parallel work.

### Q14. What does a JSON parse of a large response cost, and what are the options?

`JSON.parse` is synchronous and runs on the JS thread. Hermes parses quickly, but on a mid-range Android phone a few megabytes of JSON plus the allocation of the resulting objects can take tens to hundreds of milliseconds, and it adds GC pressure afterwards. During that time the app is unresponsive.

Options in order of preference: ask for less data (pagination, field selection, GraphQL queries tailored to the screen); move the parsing and reduction to native code that returns only what the screen needs (for example a native SQLite query rather than a JSON dump); parse in a worker runtime and send back the small result; or split processing into chunks between frames if the parsing itself is small but the follow-up transformation is large. I would also check whether the payload is parsed twice: a common bug is a logging interceptor that clones and parses the response body in development builds and, by mistake, in production.

### Q15. What is the difference between concurrency and parallelism, and which does React Native give you?

Concurrency means several tasks make progress over the same period, possibly by interleaving on one thread. Parallelism means they execute at literally the same instant on different cores. JavaScript on the JS thread gives you concurrency: twenty requests can be in flight, the event loop interleaves their callbacks. The I/O behind them is parallel, done by native threads. Your JavaScript code itself only runs in parallel if you put it in a separate runtime (worklets) or move it into native code (TurboModules on their own threads).

The practical consequence for design: use JavaScript concurrency for coordination (starting requests, combining results, updating state), and reach for parallelism only for CPU-bound work that measurably blocks the JS thread.

### Q16. What happens to the UI thread when you mount a very large tree at once?

The JS thread produces the tree, but the mount phase, creating and configuring each native view, runs on the UI thread. Creating thousands of views in one commit can take longer than a frame, so animations and scrolling stutter even after JavaScript has finished, and the Perf Monitor shows the UI frame rate dropping while the JS frame rate is fine.

Fabric reduces the cost with view flattening (layout-only views do not become native views) and by computing everything except the mount in C++, but the platform still has to create the views it needs. The fixes are architectural: virtualise long content, render below-the-fold content after the first frame (`<Activity>` or a deferred state flag), avoid deep wrapper hierarchies, and keep screens on the navigation stack shallow so that transitions do not mount huge screens in the same frame as the animation starts.

### Q17. Senior: the product team wants a real-time filter preview on a camera feed in a React Native app. How do you decide where each piece runs?

I start from the frame budget: 30 or 60 camera frames per second, each needing processing, and the UI must stay responsive. That immediately excludes the JS thread for per-frame work: one slow render or a GC pause would drop camera frames and jank the UI together.

So I would split it. Frame processing runs natively or in a dedicated worklet runtime close to the camera pipeline: VisionCamera-style frame processors exist exactly for this, and the heavy pixel work goes to the GPU (Metal, Vulkan through Skia or a native shader) rather than JavaScript loops. The UI thread only composites the preview. React on the JS thread owns only low-frequency state: which filter is selected, its intensity slider value, recording state. Values that change every frame (filter parameters driven by a gesture) live in shared values on the UI runtime so they never go through React. The boundary between them is small, typed and asynchronous.

The team-level point is ownership: this design needs at least one person comfortable with native graphics, and a clear rule that per-frame code never imports from the React layer, enforced by putting it in its own package.

### Q18. Senior: after a release, Android users report "the app freezes for a second after login", but iOS is fine and the JS profiler shows nothing unusual. How do you investigate?

"JS profiler shows nothing" points away from the JS thread, and "Android only" points at native code or device class. I would reproduce on a low-end Android device with the Android Studio CPU profiler or Perfetto recording all threads, not just JavaScript. Likely suspects: an Android native module whose asynchronous method blocks the shared native-modules thread (for example a synchronous SQLite migration on first login), so every other module's promise resolves late; a synchronous method doing disk I/O on the JS thread that the JS profiler shows only as a gap; a large mount on the UI thread when the home screen appears; or main-thread work in a third-party SDK initialised at login (analytics, push registration).

I would also check the release diff for new libraries and for changed `methodQueue` or initialisation behaviour. Once found, the fix is usually moving the work to its own executor and adding a long-task and slow-frame metric to the login flow so the regression is caught next time. The process lesson is that "the JS thread is fine" is a useful clue, not the end of the investigation.

### Q19. Senior: how would you set guidelines for a team of mixed native and React engineers so threading bugs do not ship?

I would write down a short contract and back it with tooling. The contract: JavaScript owns UI state and orchestration, never CPU-heavy loops over large data; synchronous native methods must be in-memory and constant time; asynchronous native methods do heavy work on their own executors, never on the shared or default queues; per-frame code lives on the UI runtime or in native code; nothing touches `jsi::Runtime` off the JS thread.

Tooling: lint rules that ban importing heavy libraries into components, a review checklist item for every new native method ("sync or async, which thread, what is the worst case"), long-task and frame-rate metrics per screen in production with alerting, and a performance test on a low-end Android device in CI for critical flows. The native engineers bring threading discipline, the React engineers bring rendering discipline; the contract makes each side's assumptions explicit, which is where most bugs come from.

### Q20. How does the New Architecture make `useLayoutEffect` measurement safe, and what does it cost?

Because Fabric's layout runs in C++ during the commit and JSI allows synchronous calls, a layout effect can read a native node's position (`measure` or, since 0.82, DOM-like methods such as `getBoundingClientRect` on refs) synchronously, compute something, and set state. React processes that state update synchronously before the commit is mounted, so the user never sees the intermediate frame: no flicker for tooltips and popovers positioned from a measurement.

The cost is JS-thread time in the critical path: the extra synchronous render happens before anything is mounted. Use layout effects for genuinely layout-dependent positioning and keep them cheap. The mechanics are covered in "Bridgeless Mode and the Event Loop" and "Refs and Imperative APIs".

## Problem solving

### Problem 1: Diagnose the frozen button

A screen shows a list of 2,000 transactions. Tapping "Export CSV" runs this handler. Users report the button stays highlighted for several seconds, the activity indicator only flashes briefly at the very end, and the list still scrolls. Explain each symptom and fix it.

```tsx
const onExport = async () => {
  setExporting(true);
  const csv = transactions
    .map((t) => [t.id, t.date, t.merchant, t.amount.toFixed(2)].join(','))
    .join('\n');
  const encrypted = encryptInJs(csv, key);   // pure JavaScript AES, about 3 s
  await saveFile('export.csv', encrypted);
  setExporting(false);
};
```

#### Solution

Each symptom maps to a thread:

- **The button stays highlighted.** Removing the highlight is JS-thread work too (a render, or an animation started from JavaScript), so it has to wait for the handler. The handler runs synchronously for about 3 seconds before its first `await`, so nothing else on the JS thread can run.
- **The indicator only flashes at the end.** `setExporting(true)` only schedules a React update. React can render it only once the handler yields, which first happens at `await saveFile(...)`, after the 3-second CPU work. The indicator therefore appears when the expensive part is already over, stays up only while the file is written, and disappears with `setExporting(false)`. Calling `setState` is not the same as painting.
- **The list still scrolls.** Scrolling is native and lives on the UI thread, which is idle.

Fix it by moving the CPU work off the JS thread, not by sprinkling `await`:

```tsx
const onExport = async () => {
  setExporting(true);
  try {
    // Native module: builds the CSV from the local database and encrypts with
    // platform crypto (CommonCrypto, javax.crypto) on its own background executor.
    const path = await NativeExporter.exportTransactionsCsv({ encrypt: true });
    await shareFile(path);
  } catch (error) {
    showExportError(error); // without this, a failure is an unhandled rejection
  } finally {
    setExporting(false);
  }
};
```

If the data only exists in JavaScript, send it to a worker runtime (`runOnRuntimeAsync` with a worklet that formats and encrypts) or at minimum use native crypto through a module instead of a JavaScript AES implementation, which is both slower and easier to get wrong. A senior answer also questions the data flow: if the transactions are in a local database, export from the database natively and never materialise 2,000 objects in JavaScript.

### Problem 2: Plan the threads for an offline map screen

You are building a screen that shows a vector map with thousands of delivery points, lets the driver pan and zoom with gestures, highlights the nearest point as the map moves, and syncs points from the server every 30 seconds. Assign each responsibility to a thread or runtime and justify it.

#### Solution

| Responsibility | Where | Why |
| --- | --- | --- |
| Map rendering, panning, zooming | Native map SDK on the UI thread and its own render threads | Per-frame, gesture-driven, already optimised natively |
| Gesture handling that drives overlays | Gesture Handler with worklets on the UI runtime | Every frame; must not wait for the JS thread |
| Nearest-point query as the camera moves | Native spatial index (R-tree in the map SDK or a native module), called with throttling | A linear scan over thousands of points in JavaScript per frame would block; a native index answers in microseconds |
| Highlighted point id in React state | JS thread, updated at most a few times per second | React only needs to know when the answer changes, not every frame |
| Sync every 30 seconds | Network on native threads, `await` on the JS thread, diff applied in a database transaction natively | I/O is native; JavaScript coordinates and handles errors |
| Merging the downloaded points | Native database layer (SQLite on its own thread) | Thousands of writes; keep them off both the JS and UI threads |
| Showing sync status | JS thread | Low frequency UI state |

The principle: per-frame work never touches the JS thread, the JS thread owns coordination and low-frequency state, and bulk data work happens where the data lives. Then add measurement: a long-task observer on this screen and a slow-frame metric, because the first heavy-data feature usually regresses here.

### Problem 3: Explain the deadlock

A native component on iOS calls a synchronous JavaScript-provided callback while handling layout on the main thread. At the same time, JavaScript calls this synchronous TurboModule method. The app freezes. Draw what each thread is waiting for and propose two fixes.

```objectivec
- (NSNumber *)visibleItemCount {
  __block NSInteger count = 0;
  dispatch_sync(dispatch_get_main_queue(), ^{
    count = self.collectionView.visibleCells.count;
  });
  return @(count);
}
```

#### Solution

```mermaid
flowchart LR
  JS["JS thread: in visibleItemCount"] -->|"dispatch_sync, waits for"| UI["Main thread"]
  UI -->|"synchronous call into JS, waits for"| JS
```

The JS thread is inside a synchronous method and blocked in `dispatch_sync` until the main thread runs the block. The main thread is blocked in a synchronous call that needs the JS thread. Neither can proceed: a classic lock-order deadlock between two serial executors, the same shape as calling `DispatchQueue.main.sync` from a queue that the main thread is synchronously waiting on.

Fixes:

1. **Make the method asynchronous on the main queue.** Return `dispatch_get_main_queue()` from `methodQueue` (or dispatch asynchronously) and resolve a promise. JavaScript awaits the count; no thread waits for another.
2. **Keep the value cached natively.** Update an atomic counter whenever the collection view's visible cells change (in `scrollViewDidScroll` or `willDisplayCell`), and let the synchronous method return the cached value without touching the main thread.

And remove the other half of the cycle if possible: native code should not synchronously wait for JavaScript on the main thread. A rule worth writing down for the team is "no thread ever waits synchronously for another thread that might wait for it", which in practice means never pairing synchronous calls in both directions.

## Recap

- All React and app JavaScript runs on **one JS thread** with one Hermes runtime; the runtime is not thread-safe and only the JS thread touches it.
- The **UI thread** handles touches, native scrolling, native-driver and Reanimated animations, and the Fabric **mount** phase; React render and Yoga layout for React updates happen on the JS thread, and so does the tree diff on Android (on iOS it is part of the mount).
- **Async native methods** run by default on one shared serial GCD queue on iOS and one shared background thread on Android; **sync methods** run on and block the JS thread.
- A busy JS thread freezes handlers, state updates and JS animations but not native scrolling or UI-thread animations; a busy UI thread freezes everything visible.
- `async`, `await` and `Promise.all` give **concurrency, not parallelism**; parallel JavaScript only exists in separate runtimes that share nothing by default.
- Never touch `jsi::Runtime` off the JS thread; resolve promises or use the `CallInvoker` to hop back.
- Synchronous native calls must be cheap and in-memory; synchronous waits in both directions between JS and main threads deadlock.
- Measure with the Perf Monitor (two frame rates), DevTools Performance with the Frames track (0.89), and `PerformanceObserver` `longtask` entries (stable since 0.83, works in production).
- Mapping: JS thread is like a Dart isolate's event loop or a single Swift actor; the default TurboModule queue on iOS is a serial `DispatchQueue`; worker runtimes are like isolates.
