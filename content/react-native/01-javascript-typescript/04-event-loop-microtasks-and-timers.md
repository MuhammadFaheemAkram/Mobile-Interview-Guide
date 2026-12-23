---
title: The Event Loop, Microtasks & Timers
summary: How one JavaScript thread runs everything through tasks and microtasks, how React Native's bridgeless event loop and Hermes schedule promises, timers, setImmediate, requestAnimationFrame and idle callbacks in 0.89, and a dozen print-order puzzles with the reasoning interviewers expect.
level: advanced
tags: [javascript, event-loop, microtasks, timers, hermes, setimmediate, requestanimationframe, react-native, concurrency]
---

## Overview

JavaScript runs your code on **one thread** and never interrupts a function halfway through. Everything asynchronous, a timer firing, a network response, a tap, a resolved promise, is turned into a piece of work that waits in a queue until the thread is free. The **event loop** is the mechanism that picks the next piece of work. Two kinds of queue matter: **tasks** (also called macrotasks: timers, events, native callbacks) and **microtasks** (promise reactions, `await` continuations, `queueMicrotask`). The rule that explains almost every ordering question is: **after each task, the engine runs every microtask, including ones added along the way, before anything else happens.**

In React Native this is not academic. The JavaScript thread runs your components, effects, state updates, business logic and most event handlers. If it is busy, taps feel ignored and JavaScript-driven animations stutter. Since the New Architecture, React Native has a real event loop modelled on the web's: run a task, drain microtasks, then update the rendering. Knowing that model tells you why `useLayoutEffect` no longer flickers, why `await Promise.resolve()` does not let the screen repaint, why `setImmediate` behaves differently on a device than in Jest, and why `requestAnimationFrame` is not tied to the frame being drawn in React Native 0.89.

Interviewers ask "what does this print" puzzles because they are fast and hard to bluff. Senior rounds go further: how Hermes and React Native split the job, what happens when the JS thread is blocked, how to chunk heavy work, and what changed when `InteractionManager` was removed in 0.87. This topic covers the language-level model, the React Native implementation in 0.89, and a set of puzzles. Promise APIs and `async`/`await` in depth are in the promises and async/await topic, threads beyond the JS thread in the threading model topic, and render-order puzzles with React state in the concurrency patterns and puzzles topic.

> [!NOTE]
> **Coming from Flutter:** you already know this model. Dart's isolate runs one event loop with an **event queue** (timers, I/O, `Future(() {})`) and a **microtask queue** (`scheduleMicrotask`, completions of already-completed futures, `await` continuations), and it drains all microtasks before taking the next event. JavaScript's tasks map to Dart's events, and JavaScript's microtasks to Dart's microtasks. The differences are in the host: React Native's rendering step, its idle callbacks, and the absence of isolates for parallel JavaScript.

## How it works under the hood

### One thread, run to completion

The JavaScript engine executes on a single thread with a **call stack**. When a function is called, a frame is pushed; when it returns, the frame is popped. A function, once started, runs to completion: no other JavaScript can run in the middle of it, not a timer, not a promise callback, not an event handler. That is why there are no data races on plain JavaScript variables, and also why a long synchronous loop freezes every other piece of JavaScript work.

The engine (Hermes in React Native) does not decide what runs next. The **host**, the browser, Node.js or React Native, owns the event loop. The language specification only defines **jobs** (what everyone calls microtasks) and requires that promise reactions are queued as jobs. Everything else, timers, events, rendering, is defined by the host.

### Tasks and microtasks

| | Tasks (macrotasks) | Microtasks |
| --- | --- | --- |
| Examples | Timer callbacks, touch and native events, network and native module callbacks, React's scheduled render work | Promise `then`/`catch`/`finally` reactions, code after an `await`, `queueMicrotask`, and in React Native 0.89 `setImmediate` |
| When they run | One per event loop iteration | All of them, after the current task, before the next task and before rendering |
| Added during processing | Waits for a later iteration | Runs in the same drain |
| Risk | A long task blocks everything behind it | An endless chain starves tasks and rendering forever |

The loop, in its general form:

1. Pick the next task from the task queue (by priority, in React Native) and run it to completion.
2. **Microtask checkpoint**: run microtasks until the microtask queue is empty, including microtasks queued by microtasks.
3. **Update the rendering** if the host has a rendering step.
4. Repeat.

```mermaid
flowchart TD
  A["Pick highest priority task"] --> B["Run task to completion"]
  B --> C{"Microtask queue empty?"}
  C -->|"No"| D["Run next microtask"]
  D --> C
  C -->|"Yes"| E["Update the rendering"]
  E --> A
```

Two consequences to state in every interview: a promise callback always runs **before** a `setTimeout(fn, 0)` scheduled in the same task, and code after `await` never runs synchronously, even if the awaited value is already available.

### What `async` and `await` turn into

An `async` function runs **synchronously** until its first `await`. At an `await`, the function saves its state and returns a promise to its caller; the rest of the function is scheduled as a microtask once the awaited value settles. The ordering rules that follow:

- `await x` where `x` is not a promise, or is an already-resolved native promise, still costs **one microtask tick**: the continuation is queued, never run inline.
- Returning a promise from a `then` callback, or `return somePromise` from an `async` function, costs **two extra ticks** in the specification compared with returning a plain value, because the engine must adopt the inner promise's state through an extra job, so there `return await somePromise` costs fewer ticks than `return somePromise`. The Hermes version shipped with React Native 0.89 takes a shortcut and adopts one of its own promises with **no** extra tick.
- The `new Promise(executor)` executor runs synchronously; only the reactions are asynchronous. Resolving twice is ignored.

The specification's counts are what Node and browsers follow and what interview puzzles test. Production code must never depend on them: Hermes already differs, and refactoring a helper can change them.

### Timers

`setTimeout(fn, ms)` asks the host to queue `fn` as a task **no earlier than** `ms` milliseconds from now. It is a minimum, never a guarantee: if the thread is busy when the timer expires, the callback waits until the current task and its microtasks finish. Other rules:

- Timers with the same delay normally fire in the order they were scheduled, but React Native does not promise it: on Android, three or more timers due in the same millisecond can swap places, because the native queue has no tie-breaker. Do not build logic on that.
- Browsers clamp nested timers to a minimum of 4 ms after several levels of nesting. React Native's timer manager (0.89) has no such rule and only turns negative or `NaN` delays into `0`, but the native side collects expired timers once per display frame (`CADisplayLink` on iOS, `Choreographer` on Android), so even `setTimeout(fn, 0)` waits for about the next frame.
- `setInterval` does not compensate for drift. If you need "seconds since start", compute it from timestamps (`Date.now()` or `performance.now()`), never by counting interval ticks.
- Timers do not run while the app is suspended. iOS suspends a backgrounded app's process, and React Native's Android timers stop firing by default while the app is in the background, unless a Headless JS task is running. Expect a burst of late callbacks on resume, and use `AppState` (or the `useAppState()` hook added in 0.89) to pause and resume time-based logic.

### React Native's event loop (New Architecture, bridgeless)

With the legacy bridge, React Native had no true microtask checkpoint. JavaScript ran in batches triggered by messages from native; a JavaScript-side queue of "immediates" was flushed at the end of each batch, before the response went back to native, and the `Promise` polyfill used `setImmediate` for its callbacks. Ordering differed from the web in ways that surprised people.

**Bridgeless mode**, on by default with the New Architecture since 0.76 and the only mode since 0.82, brought an event loop aligned with the web's. It lives in C++, in React Native's **RuntimeScheduler**, and runs on the JavaScript thread:

1. **Select a task** from a priority queue. Priorities follow React's scheduler: immediate, user-blocking, normal, low and idle, each with a timeout after which a waiting task is treated as expired so it cannot starve. Work from native, such as touch events, timer callbacks and native module responses, normally enters this queue as immediate-priority tasks. React's scheduled renders are usually normal priority, and idle callbacks are idle priority.
2. **Run the task** on the Hermes runtime.
3. **Microtask checkpoint**: React Native asks the engine to drain its microtask queue (through JSI's `drainMicrotasks`), repeating until it is empty.
4. **Update the rendering**: apply the UI updates that the task produced (React commits that need mounting), and run steps such as `IntersectionObserver` updates and event timing entries. The Fabric commit has already computed layout on the JS thread during the commit, so the mounting work handed to the UI thread is a consistent, finished tree.

```mermaid
sequenceDiagram
  participant UI as UI thread
  participant S as RuntimeScheduler
  participant H as Hermes
  UI->>S: touch event queued as an immediate priority task
  S->>H: run the onPress handler task, setState queues a microtask
  S->>H: microtask checkpoint
  H->>H: React renders and commits, layout effects run, promise reactions run
  S->>UI: update the rendering, mount the committed tree
  UI-->>UI: draw the next frame
```

Practical consequences:

- **`useLayoutEffect` is reliable.** React runs layout effects synchronously as part of the commit, and state updates they make are flushed before the rendering step of the same loop iteration, so the user never sees the intermediate layout. In the legacy architecture, layout was asynchronous and layout effects could not prevent a flicker; that is why tooltips and popovers positioned in `useLayoutEffect` used to jump.
- **React batches through microtasks.** For updates from discrete events such as a tap, React's Fabric renderer uses `queueMicrotask` to flush the render at the end of the current task, instead of scheduling a regular task. So several `setState` calls in one handler produce one render, flushed in the same event loop iteration as the event.
- **A microtask yield is not a frame yield.** `await Promise.resolve()` inside long work does not let the rendering step run or let touch events through, because microtasks drain before rendering. Only finishing the task, for example with `setTimeout` or `requestIdleCallback`, does.
- **Priorities let urgent work cut in line.** A tap arrives as an immediate-priority task, so it runs before queued normal-priority render work. Long single tasks still cannot be pre-empted: priority only decides which task starts next.

### Where Hermes fits

Hermes is the engine, not the host. Its jobs in this picture:

- It provides the built-in `Promise` (React Native's `Promise` polyfill is skipped when Hermes reports native promise support) and the microtask queue where promise reactions, `async` function continuations and `queueMicrotask` callbacks all go, in one FIFO queue.
- It runs those microtasks only when the host asks: React Native's RuntimeScheduler calls the JSI `drainMicrotasks` API at each checkpoint. Hermes does not run a loop of its own.
- It compiles JavaScript to bytecode ahead of time in release builds, so startup does not parse source. That reduces time to the first task, but it does not change ordering.

Hermes V1, the default since 0.84, supports modern syntax such as classes, block scoping and `async` functions natively. What reaches it depends on Babel: in 0.89 the default React Native preset keeps classes but still lowers `let` and `const` to `var` and `async` functions to generators plus promises, while the SDK 59 Expo preset keeps `async` functions. The observable ordering is meant to be the same, which is one more reason not to write code that depends on exact tick counts.

### Timer and scheduling APIs in React Native 0.89

| API | How React Native 0.89 implements it | Runs | Use it for |
| --- | --- | --- | --- |
| `queueMicrotask(fn)` | Native, through the runtime's microtask queue | Microtask, FIFO with promise reactions | Deferring work to the end of the current task while staying before rendering |
| `Promise.then`, `await` | Hermes built-in promises | Microtask | Async flow |
| `setImmediate(fn)` | Deprecated shim: one `queueMicrotask` per call | Microtask, FIFO with promises | Legacy code only; prefer `queueMicrotask` or `setTimeout` |
| `setTimeout`, `setInterval` | JSI host functions in the C++ timer manager, backed by platform timers that are checked once per frame | Task, after at least the delay | Delays, debouncing, yielding to the event loop |
| `requestAnimationFrame(fn)` | Same as `setTimeout(fn, 0)`, with `performance.now()` passed to the callback | Task, about once per frame but **not** tied to the frame being drawn | Code ported from the web; not for animation timing |
| `requestIdleCallback(fn, { timeout })` | Native idle callbacks | Idle-priority task when the loop has nothing else to do, or on timeout | Non-urgent work such as prefetching, cache warming, analytics batching |
| `InteractionManager.runAfterInteractions` | **Removed in 0.87** | Not available | Migrate to `requestIdleCallback`, or to explicit transition-end events |

Three facts here regularly surprise even experienced React Native engineers:

1. **`setImmediate` is a microtask in bridgeless React Native.** It runs before any timer and interleaves with promise callbacks in FIFO order. In Node.js, and therefore in Jest, `setImmediate` is a macrotask that runs in a later phase, after promise callbacks and around timers.
2. **`requestAnimationFrame` is `setTimeout(0)`.** The timer manager's own comment says the implementation "is the same as setTimeout(0)" and "may change in the future". The callback comes about once per frame while the JS thread is free, but late or not at all for a given frame when it is busy, and its timestamp is not the frame's. Animations must not be driven from JavaScript frame callbacks; use the native driver of `Animated` or Reanimated worklets, which run on the UI thread.
3. **`InteractionManager` stopped waiting for interactions before it was removed.** Since 0.80 `runAfterInteractions` simply scheduled the callback with `setImmediate`, so it protected nothing. Code that "waited for the navigation transition" through it was already running immediately. The 0.87 release replaced it with a one-line instruction: use `requestIdleCallback`.

> [!NOTE]
> **Coming from iOS:** there is no microtask concept in GCD. `DispatchQueue.main.async` is closest to a JavaScript task: it runs on a later turn of the main run loop. A Swift `Task { @MainActor in }` is also a later job on the main actor, and Swift does not promise FIFO ordering between `Task {}` and `DispatchQueue.main.async`. JavaScript does give strict guarantees: microtasks before tasks, and FIFO within the microtask queue. The JS thread plays the role your main thread plays for UIKit logic, while the real iOS main thread stays free to scroll native views and run native-driven animations.

### Starvation and blocking

Two failure modes look similar to users but have different causes:

- **A long task** (parsing a large JSON payload, sorting thousands of items, a heavy render) blocks the JS thread for its duration. Taps queue up, JavaScript-driven animations freeze, and the DevTools performance panel shows a long task. In React Native the UI thread still renders, so a native `ScrollView` keeps scrolling and native-driven animations continue, but anything waiting on JavaScript waits.
- **Microtask starvation** (a promise chain or `queueMicrotask` that keeps scheduling more microtasks) never lets the checkpoint finish. No timer fires, no event is handled, nothing is mounted. It is effectively an infinite loop, harder to spot because each microtask is short.

React Native 0.89's DevTools Performance panel includes a Frames track alongside the JavaScript timeline, which makes it easier to line up long tasks with dropped frames; the profiling tools are covered in the debugging and profiling topic.

### Comparing the three runtimes you know

| Concept | JavaScript in React Native | Dart and Flutter | Swift on iOS |
| --- | --- | --- | --- |
| Thread running app logic | JS thread, one per runtime | One isolate's thread (the UI isolate) | Main thread or main actor, plus the cooperative pool |
| Later work | Task: `setTimeout`, native events | Event: `Future(() {})`, `Timer.run` | `DispatchQueue.main.async`, `Task {}` |
| End-of-turn work | Microtask: `queueMicrotask`, promise reactions | Microtask: `scheduleMicrotask`, `Future.microtask` | No direct equivalent |
| Frame callback | No vsync-aligned JS callback in 0.89 | `SchedulerBinding.scheduleFrameCallback` on vsync | `CADisplayLink` |
| Idle work | `requestIdleCallback` | `SchedulerBinding.scheduleTask` with idle priority | Low QoS queue |
| Parallel JavaScript or Dart | Not in core: worklet runtimes and native threads | `Isolate.run` | Task groups, actors, GCD |

## Code examples

### The core ordering rule in one snippet

```typescript
console.log('1: sync, the current task');

setTimeout(() => console.log('6: task, after every microtask'), 0);

Promise.resolve()
  .then(() => {
    console.log('3: microtask');
    // Queued while 3 is still running, so it is ahead of the next link in the chain.
    queueMicrotask(() => console.log('4: microtask queued by a microtask, same drain'));
  })
  .then(() => console.log('5: next link in the chain, queued only when 3 returned'));

console.log('2: sync, still the current task');
// Output order: 1, 2, 3, 4, 5, 6
```

### Yielding: a task yield lets the screen update, a microtask yield does not

```typescript
// Resolves on a later task, so the event loop can run rendering and handle touches first.
export const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// Resolves at the end of the current task: rendering and input are still blocked.
export const yieldToMicrotasks = (): Promise<void> => Promise.resolve();

// Process a large array in chunks so a progress indicator can update between chunks.
export async function processInChunks<T>(
  items: readonly T[],
  work: (item: T) => void,
  { chunkMs = 8, onProgress }: { chunkMs?: number; onProgress?: (done: number) => void } = {},
): Promise<void> {
  let index = 0;
  while (index < items.length) {
    const start = performance.now();
    // Work until the time budget for this chunk is used up.
    while (index < items.length && performance.now() - start < chunkMs) {
      work(items[index]);
      index++;
    }
    onProgress?.(index); // a setState here is rendered in a task of its own, once this one ends
    await yieldToEventLoop(); // end the task: rendering and touches can happen until the next timer frame
  }
}
```

### Idle work with `requestIdleCallback` (the `InteractionManager` replacement)

```tsx
import { useEffect } from 'react';

type Prefetcher = { prefetch: (id: string) => void };
// The shape React Native passes to idle callbacks, matching the web's IdleDeadline.
type Deadline = { didTimeout: boolean; timeRemaining: () => number };

// Prefetch details for visible items when the JS thread is idle, never during a busy moment.
export function useIdlePrefetch(ids: readonly string[], prefetcher: Prefetcher) {
  useEffect(() => {
    let index = 0;
    let handle: number | null = null;

    const step = (deadline: Deadline) => {
      // Do small units while idle time remains; always make some progress if we timed out.
      while (index < ids.length && (deadline.timeRemaining() > 2 || deadline.didTimeout)) {
        prefetcher.prefetch(ids[index]);
        index++;
        if (deadline.didTimeout) break; // one unit per forced run, then yield again
      }
      if (index < ids.length) handle = requestIdleCallback(step, { timeout: 2000 });
    };

    handle = requestIdleCallback(step, { timeout: 2000 }); // run within 2 s even if never idle
    return () => {
      if (handle !== null) cancelIdleCallback(handle); // stop when the list changes or unmounts
    };
  }, [ids, prefetcher]);
}
```

### A drift-free countdown that survives backgrounding

```tsx
import { useEffect, useState } from 'react';
import { AppState, Text } from 'react-native';

// Derives remaining time from a fixed deadline instead of counting ticks,
// so late or skipped timer callbacks (busy JS thread, app in background) cannot drift.
export function useCountdown(deadlineMs: number): number {
  const compute = () => Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
  const [secondsLeft, setSecondsLeft] = useState(compute);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = () => {
      const left = compute();
      setSecondsLeft(left);
      if (left > 0) {
        // Schedule the next tick at the next whole-second boundary, not a fixed 1000 ms later.
        const msToNextSecond = (deadlineMs - Date.now()) % 1000 || 1000;
        timer = setTimeout(tick, msToNextSecond);
      }
    };
    tick();

    // Timers do not run while suspended; recompute immediately when the app returns.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        clearTimeout(timer);
        tick();
      }
    });

    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [deadlineMs]);

  return secondsLeft;
}

export function OtpResendLabel({ deadlineMs }: { deadlineMs: number }) {
  const s = useCountdown(deadlineMs);
  return <Text>{s > 0 ? `Resend code in ${s}s` : 'Resend code'}</Text>;
}
```

### Polling without overlapping requests

```typescript
// setInterval + async can start a new request while the previous one is still running.
// A self-scheduling timeout waits for each run to finish before scheduling the next.
export function startPolling(run: (signal: AbortSignal) => Promise<void>, intervalMs: number): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const loop = async () => {
    try {
      await run(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) console.warn('poll failed', error); // report, keep polling
    }
    if (!controller.signal.aborted) timer = setTimeout(loop, intervalMs); // next run after this one ends
  };
  void loop();

  return () => {
    controller.abort(); // cancels an in-flight fetch that honours the signal
    clearTimeout(timer);
  };
}
```

## Pitfalls and interview traps

> [!TRAP]
> "`setTimeout(fn, 0)` runs immediately" or "runs before promises". It schedules a task, which runs only after the current task and **all** microtasks. Promise callbacks scheduled in the same task always run first.

> [!TRAP]
> "`setImmediate` runs after promises, like in Node." In bridgeless React Native (0.82 and later, and by default since 0.76), `setImmediate` is a deprecated shim on `queueMicrotask`, so it runs in FIFO order with promise reactions, before any timer. Tests running in Jest use Node's `setImmediate`, which is a macrotask, so the same code can order differently in tests and on a device.

> [!TRAP]
> "`requestAnimationFrame` gives me a callback per frame in React Native." In 0.89 it is implemented as `setTimeout(0)`: roughly once per frame when the JS thread is free, with no guarantee and no link to the frame being drawn. Use `Animated` with the native driver or Reanimated for animation, and `onLayout` or layout effects for measuring.

> [!WARNING]
> `InteractionManager.runAfterInteractions` was removed in 0.87, and in the releases before that it no longer waited for interactions. Code that relied on it to defer heavy work until after a navigation transition has been running that work during the transition. Use `requestIdleCallback`, React Navigation's `transitionEnd` event, or `useTransition` for render work.

> [!TRAP]
> "`await` makes the code wait without blocking, so I can yield with `await Promise.resolve()` in a loop." That only yields to other microtasks. Rendering and touch handling happen after the microtask queue is empty, so the screen stays frozen. Yield with a timer or an idle callback.

> [!TRAP]
> An `async` function runs entirely asynchronously. It runs synchronously until its first `await`, so an expensive loop before the first `await` blocks the caller exactly like a normal function.

> [!WARNING]
> `setInterval(async () => { await fetchStatus(); }, 1000)` overlaps requests when the network is slower than the interval, and responses can arrive out of order. Use a self-scheduling `setTimeout` after each run, and cancel with `AbortController` on unmount.

> [!TRAP]
> Counting ticks to measure time. Interval callbacks are delayed by busy JavaScript and skipped while the app is suspended. Derive elapsed time from timestamps, and recompute when `AppState` becomes active.

## Interview questions

### Q1. What is the event loop, and why does JavaScript need one?

JavaScript executes on a single thread and every function runs to completion. Anything that completes later, a timer, a network response, a tap, a resolved promise, has to be turned into work that runs when the thread is free. The event loop is the host's mechanism for that: it repeatedly takes the next task, runs it to completion, then drains the microtask queue, then, in hosts that render, updates the rendering.

The engine and the host split the responsibility. The language specification defines promise jobs (microtasks); the host, a browser, Node or React Native, defines tasks, timers, events and rendering. In React Native, Hermes is the engine and React Native's C++ RuntimeScheduler is the host's event loop. The benefit of the model is that there are no data races between pieces of JavaScript. The cost is that one long piece of work blocks everything else on the JS thread, which in an app means delayed taps and stuttering JavaScript-driven animations.

### Q2. What is the difference between a task and a microtask?

A task is a unit of work from the task queue: a timer callback, an event from native, a network or native module callback, or scheduled React work. The loop runs one task per iteration. A microtask is a small continuation that must run as soon as the current task finishes: promise reactions, the code after an `await`, `queueMicrotask` callbacks, and in bridgeless React Native also `setImmediate`.

The rule is that after every task the engine drains the whole microtask queue, including microtasks queued during the drain, before it starts the next task or updates the rendering. So microtasks always beat timers scheduled in the same task, microtasks run in FIFO order, and an endless chain of microtasks starves everything. Dart has exactly the same split between its event queue and microtask queue, which is the easiest way to explain it to a Flutter engineer.

### Q3. What does this print?

```javascript
console.log('1 sync');
setTimeout(() => console.log('2 timeout'), 0);
Promise.resolve().then(() => console.log('3 then'));
queueMicrotask(() => console.log('4 microtask'));
console.log('5 sync');
```

It prints `1 sync`, `5 sync`, `3 then`, `4 microtask`, `2 timeout`.

The two `console.log` calls run synchronously as part of the current task. The `then` callback and the `queueMicrotask` callback are both microtasks, queued in that order, so they run in FIFO order as soon as the task ends. The timeout is a new task, so it runs only after the microtask queue is empty, even with a delay of zero.

### Q4. What does this print?

```javascript
setTimeout(() => {
  console.log('A');
  Promise.resolve().then(() => console.log('B'));
}, 0);
setTimeout(() => console.log('C'), 0);
Promise.resolve().then(() => {
  console.log('D');
  setTimeout(() => console.log('E'), 0);
});
```

It prints `D`, `A`, `B`, `C`, `E`. (On an Android device `C` and `E` can swap if all three timers fall in the same millisecond.)

The script itself is the first task. It schedules two timers and one microtask. When the script ends, the microtask runs: it prints `D` and schedules a third timer, which goes behind the first two. The first timer's task prints `A` and queues a microtask; that microtask runs right after this task, before the next timer, so `B` comes before `C`. Then the second timer prints `C`, and finally `E`. The key insight is that the microtask queue is drained after **each** task, not once per batch of timers.

### Q5. What does this print, and why?

```javascript
async function first() {
  console.log('f1');
  await second();
  console.log('f2');
}
async function second() {
  console.log('s');
}
console.log('start');
setTimeout(() => console.log('timeout'), 0);
first();
Promise.resolve().then(() => console.log('then'));
console.log('end');
```

It prints `start`, `f1`, `s`, `end`, `f2`, `then`, `timeout`.

`first()` runs synchronously until its first `await`, so it prints `f1` and calls `second()`, which also runs synchronously and prints `s`. `second` returns an already-resolved promise; awaiting it suspends `first` and queues its continuation as a microtask. Control returns to the script, which queues the `then` callback (behind `first`'s continuation) and prints `end`. Then the microtasks run in order: `f2`, then `then`. The timer runs last. The trap is assuming the whole `async` function is deferred; only the part after the first `await` is.

### Q6. What does this print? Why does the returned promise come out late?

```javascript
Promise.resolve()
  .then(() => { console.log(1); return Promise.resolve(2); })
  .then((v) => console.log(v));
Promise.resolve()
  .then(() => console.log(3))
  .then(() => console.log(4))
  .then(() => console.log(5))
  .then(() => console.log(6));
```

In Node and browsers it prints `1`, `3`, `4`, `5`, `2`, `6`. On Hermes in React Native 0.89 it prints `1`, `3`, `2`, `4`, `5`, `6`.

Both chains start with a microtask, so `1` and `3` print first. The first callback returns a promise instead of a value. The promise returned by that `then` cannot simply take the value: the specification queues a job that calls the inner promise's `then`, and that call queues another job to deliver the value. Those two extra ticks let the second chain print `4` and `5` in between. Only then is the outer promise resolved, queuing the `console.log(v)` reaction, which prints `2` alongside the `6` from the other chain, and since `2`'s reaction was queued first, `2` comes before `6`. Hermes' built-in `Promise` skips those two jobs when the returned value is one of its own promises, so there `2` is queued straight after `3`.

The interview point is the mechanism, adopting a promise costs extra microtask ticks in the specification, plus the engineering point: never write code whose correctness depends on how many ticks a promise chain takes.

### Q7. What does this print?

```javascript
async function a() { return 'a'; }
async function b() { return Promise.resolve('b'); }
async function c() { return await Promise.resolve('c'); }
b().then(console.log);
c().then(console.log);
a().then(console.log);
```

In Node and browsers it prints `a`, `c`, `b`, even though `b` was called first. On Hermes in React Native 0.89 it prints `b`, `a`, `c`, because Hermes adopts its own promises without the extra ticks.

`a` returns a plain value, so its promise is fulfilled immediately and its reaction is queued at once. `c` awaits an already-resolved promise, which costs one tick before the function resumes and returns a plain value. `b` returns a promise from an `async` function, which means its result promise must adopt the inner promise, costing the same two extra ticks as in the previous question (none on Hermes). So `return await` is not just a stylistic choice: it changes timing slightly, and more importantly it keeps the `async` function on the stack trace and lets a surrounding `try`/`catch` catch a rejection, which is why linters recommend it inside `try` blocks.

### Q8. How does React Native's event loop work in the New Architecture?

Bridgeless mode, the default with the New Architecture since 0.76 and the only mode since 0.82, has an event loop modelled on the web's, implemented in C++ in the RuntimeScheduler on the JS thread. Each iteration selects the highest-priority task from a priority queue, runs it on Hermes, performs a microtask checkpoint by asking Hermes to drain its microtask queue through JSI, and then runs an "update the rendering" step that mounts the UI updates the task produced and runs steps such as `IntersectionObserver` updates.

Tasks have priorities like React's scheduler: immediate, user-blocking, normal, low and idle, with timeouts so low-priority work cannot starve forever. Native events, timer callbacks and native module responses normally enter at immediate priority. React's own scheduled work goes through the same scheduler, usually at normal priority, and React flushes updates from discrete events such as taps through `queueMicrotask`.

The consequences I would call out: one atomic UI update per iteration instead of intermediate states, reliable `useLayoutEffect` because layout is available synchronously in the commit and its updates flush before mounting, and priorities that let a tap run before queued background render work. What it does not do is pre-empt a long task: once a task starts, it runs to completion.

### Q9. What role does Hermes play in scheduling, compared with React Native?

Hermes is the JavaScript engine. It executes bytecode, provides the built-in `Promise`, and owns the microtask queue that promise reactions, `await` continuations and `queueMicrotask` all share. It does not run an event loop by itself; it drains microtasks only when the host calls `drainMicrotasks` through JSI.

React Native is the host. It owns the task queue and priorities (RuntimeScheduler), timers (a C++ timer manager that installs `setTimeout`, `setInterval` and `requestAnimationFrame` as JSI host functions on top of platform timers), idle callbacks, the rendering step and the threads. The split is the same as V8 inside Chrome or Node. It matters in interviews because questions like "why is `setImmediate` a microtask" or "why is `requestAnimationFrame` not vsync-aligned" are answered by React Native's host implementation, not by Hermes. Hermes V1, the default since 0.84, changed performance and native support for modern syntax, not the task and microtask model.

### Q10. What does this print in a React Native 0.89 app, and what does it print in a Jest test?

```javascript
setTimeout(() => console.log('timeout'), 0);
setImmediate(() => console.log('immediate'));
Promise.resolve().then(() => console.log('promise'));
queueMicrotask(() => console.log('microtask'));
console.log('sync');
```

On a device with React Native 0.89 it prints `sync`, `immediate`, `promise`, `microtask`, `timeout`. In bridgeless mode `setImmediate` is a shim that calls `queueMicrotask` once per call, so it is just the first microtask in the queue, and all three microtasks run in FIFO order before the timer.

In Jest, which runs on Node, it prints `sync`, `promise`, `microtask` and then `timeout` and `immediate`. Node's `setImmediate` is a macrotask in its "check" phase, and from the main script the relative order of `setTimeout(0)` and `setImmediate` is not even guaranteed by Node. This is a real source of "passes in tests, fails on device" bugs, and why I avoid `setImmediate` entirely: `queueMicrotask` when I mean "end of this task" and `setTimeout` when I mean "a later task" behave the same in both environments.

| Runtime | Order |
| --- | --- |
| React Native 0.89, bridgeless | sync, immediate, promise, microtask, timeout |
| Node and Jest | sync, promise, microtask, then timeout and immediate in an order Node does not guarantee |
| Legacy architecture, before bridgeless | Immediates flushed at the end of the JS batch, with the promise polyfill riding on them; do not rely on it |

### Q11. How does `requestAnimationFrame` work in React Native, and how should you drive animations?

In 0.89, React Native's timer manager implements `requestAnimationFrame` as a zero-delay timer that passes `performance.now()` to the callback; the source comments say it is "the same as setTimeout(0)" and may change. The native side fires expired timers once per display frame and then queues them on the JS thread, so a loop gets about one call per frame while JavaScript is idle. But the callback is not tied to the frame being drawn: it arrives late or skips frames when the JS thread is busy, and its timestamp is not the frame's.

More fundamentally, animations should not be driven from the JS thread at all, because any long task would freeze them. `Animated` with `useNativeDriver: true` hands the animation to native, and since 0.85 the shared animation backend serves both `Animated` and Reanimated, with layout props animatable natively by default in 0.89. Reanimated runs worklets on the UI thread, which is the closest equivalent of a Flutter `Ticker` or a `CADisplayLink`. I use `requestAnimationFrame` only for code shared with the web, never for timing.

### Q12. `InteractionManager` was removed in React Native 0.87. What did it do, and what replaces it?

It existed because there is one JS thread: `runAfterInteractions` let you defer expensive work until touches and animations registered as "interactions" had finished, so a navigation transition would not stutter. Over time its tracking stopped mattering: by 0.86 it simply scheduled the callback with `setImmediate`, which in bridgeless mode is a microtask, and the interaction handle APIs did nothing. The 0.87 release removed it with the guidance to use `requestIdleCallback`.

Migrating well means migrating by intent, not by search and replace. If the goal is "do non-urgent work when the thread is idle", use `requestIdleCallback` with a timeout so it eventually runs. If the goal is "start heavy work after the screen transition", listen for React Navigation's `transitionEnd` event. If the goal is "keep the UI responsive while rendering a big list", use `useTransition` or `useDeferredValue`, virtualise the list, or move work off the JS thread. The uncomfortable senior observation is that apps relying on it had lost that protection releases earlier without anyone noticing, which argues for performance tests on key transitions.

### Q13. What is microtask starvation? What does this print?

```javascript
let ticks = 0;
setTimeout(() => console.log('timeout after', ticks), 0);
function spin() {
  if (++ticks < 1_000_000) queueMicrotask(spin);
}
spin();
```

It prints `timeout after 1000000`. Each microtask queues another one, and the checkpoint drains the queue until it is truly empty, so all one million microtasks run before the timer task gets a turn. With no limit, the timer would never fire.

That is starvation: a microtask chain that keeps feeding itself blocks every task, every event, and in React Native the rendering step, because rendering happens after the checkpoint. It is worse than an ordinary long task because no single callback looks slow in a profiler; you see one enormous block of tiny microtasks. Causes in real code include recursive promise-based retry loops without delays and "polling" written with `await Promise.resolve()` instead of a timer. The fix is to make each round a task: `await new Promise((r) => setTimeout(r, delay))`.

### Q14. Is `setTimeout(fn, 1000)` guaranteed to run after one second?

No. It guarantees that `fn` will not run before roughly one second has passed. When the timer expires, its callback is queued as a task, and it runs only when the current task and the microtask checkpoint have finished, and after the tasks queued ahead of it. A blocked JS thread delays it by however long the block lasts.

There are app-specific delays too: while the app is in the background the process can be suspended (iOS), and React Native's Android timers stop firing in the background by default, so callbacks fire late in a burst on resume. So I never use timers as clocks. Countdown timers, session expiry and rate limits derive time from timestamps, recompute when `AppState` returns to active, and anything that must happen at a specific time while the app is closed uses a local notification or a server-side job instead.

### Q15. How do you keep a long computation from freezing the UI in React Native?

First, decide whether it belongs on the JS thread at all. Image processing, cryptography, large JSON transforms and database queries often belong in native code or a native library, exposed through a TurboModule with an asynchronous API, or in a worklet runtime. Those options are covered in the offloading work topic.

If it must stay in JavaScript, split it into chunks that each end the current task: process for a time budget of a few milliseconds, then yield with `setTimeout(resolve, 0)` or schedule the next chunk with `requestIdleCallback`. Ending the task lets the event loop handle taps and run the rendering step between chunks. A microtask yield such as `await Promise.resolve()` does not work, because rendering waits for the microtask queue to empty. For render-heavy work, React's `useTransition` and `useDeferredValue` mark updates as interruptible between components, and virtualised lists bound how much is rendered. Then I measure with the DevTools Performance panel to verify the long tasks are actually gone.

### Q16. What is wrong with this code?

```tsx
useEffect(() => {
  const id = setInterval(async () => {
    const status = await api.getRideStatus(rideId);
    setStatus(status);
  }, 2000);
  return () => clearInterval(id);
}, [rideId]);
```

Three problems. If a request takes longer than two seconds, a new one starts while the previous is in flight, so requests pile up on a slow network, and responses can arrive out of order, showing an older status after a newer one. Clearing the interval on unmount or when `rideId` changes stops new requests but not the in-flight one, which can still call `setStatus` with the old ride's status. And errors from `getRideStatus` become unhandled rejections because nothing catches them inside the async callback.

The fix is a self-scheduling loop: await each request, then schedule the next with `setTimeout`, so there is never more than one in flight; pass an `AbortSignal` and abort it in the cleanup; ignore results if the signal is aborted; and catch errors inside the loop. For production I would usually use TanStack Query's `refetchInterval`, which already handles overlap, cancellation and focus. For live ride status, a WebSocket or server-sent events is often better than polling at all.

### Q17. What does this print?

```javascript
const p = Promise.resolve();
p.then(() => console.log('t1')).then(() => console.log('t3'));
p.then(() => console.log('t2')).then(() => console.log('t4'));
(async () => {
  console.log('a1');
  await p;
  console.log('a2');
  await p;
  console.log('a3');
})();
```

It prints `a1`, `t1`, `t2`, `a2`, `t3`, `t4`, `a3`.

The async function prints `a1` synchronously, then awaits the already-resolved `p`, which queues its continuation behind the two `then` callbacks registered earlier. The first round of microtasks runs `t1`, `t2` and `a2` in registration order; each queues its next step (`t3`, `t4`, and the second `await` resuming to `a3`) in the order they ran, so the second round prints `t3`, `t4`, `a3`. Independent promise chains interleave one step at a time, which is why "concurrent" async functions in JavaScript are cooperative: they only switch at `await`.

### Q18. What does this print? Is anything reported?

```javascript
const p = Promise.reject(new Error('x'));
setTimeout(() => p.catch(() => console.log('caught late')), 0);
Promise.resolve().then(() => console.log('then'));
```

By the language rules it prints `then` and later `caught late`: the rejection reaction only exists once the timer task attaches the `catch`. What differs is how the host treats the window in between, when a rejected promise has no handler. The specification lets the host track "rejected without a handler" and "handler added later", and hosts choose when to report. Browsers report after the microtask checkpoint and retract if a handler arrives. Node, since version 15, treats an unhandled rejection as fatal by default, so the process exits after `then` and never prints `caught late`. React Native turns its rejection tracker on in development only, and it waits before reporting (100 ms for type, reference and range errors, 2 seconds for others), so here it prints both lines and reports nothing. In a release build nothing is reported unless your crash reporter hooks the tracker.

The lesson is that attaching handlers in a later task is fragile everywhere: attach them in the same task that creates the promise, or `await` it immediately. The full treatment of rejection tracking and error handling is in the promises and async/await topic.

### Q19. How does the JavaScript event loop compare with Dart's and with Swift's main actor?

Dart's model is nearly identical. A Dart isolate has an event queue and a microtask queue; it drains all microtasks before taking the next event. `scheduleMicrotask` is `queueMicrotask`, `Future(() {})` and `Timer.run` are `setTimeout(fn, 0)`, and an `await` continuation is a microtask in both. The differences are around the loop: Flutter drives frames from vsync through the scheduler binding, while React Native's JS thread has no vsync-aligned callback in 0.89; and Dart offers isolates for parallel Dart code, while React Native has no general-purpose parallel JavaScript in core.

Swift is different in kind. The main actor runs jobs on the main thread's run loop, and `Task {}` and `DispatchQueue.main.async` both schedule later work, but there is no microtask queue and no strict ordering guarantee between those two mechanisms. Swift concurrency also runs non-isolated work in parallel on a thread pool, with actors and `Sendable` preventing races. JavaScript gets race freedom by having one thread, and pays for it by needing chunking, native modules or worklets for heavy work.

### Q20. Senior: users report that the "Book ride" button sometimes takes a second to respond. How do you investigate in React Native?

A delay between tap and response almost always means the JS thread was busy when the tap arrived: the tap is a task waiting behind a long task, or the handler itself does heavy work before the first visible update. The UI thread received the touch on time, which is why a native pressed state may appear while nothing else happens.

I reproduce on a low-end Android device in a release build with profiling enabled, record with the React Native DevTools Performance panel and its Frames track, and look at what is on the JS thread around the tap. Typical culprits: a large re-render triggered by a map or location update every second, a JSON parse of a big response, synchronous storage reads, a synchronous TurboModule call that blocks, or a microtask chain from a promise-heavy state library. The React profiler shows which components rendered and why.

Fixes depend on the cause: throttle high-frequency updates and move them out of React state (for example into Reanimated shared values or a store with selectors), give immediate feedback (pressed state, optimistic UI) before the heavy work, split work across tasks, move parsing or computation to native, and memoise or virtualise expensive renders. Then I add a performance budget for that interaction, such as tap-to-feedback under 100 ms on the reference device, to a performance test so it does not regress.

### Q21. Senior: a test suite passes, but on devices a race appears in code that mixes `setImmediate`, promises and timers. What is your take?

The test environment and the device implement the loop differently. Jest runs on Node, where `setImmediate` is a macrotask in the check phase and `process.nextTick` runs before promise callbacks; on a React Native 0.89 device, `setImmediate` is a microtask shim interleaved FIFO with promise reactions, and `requestAnimationFrame` is a zero-delay timer. Jest's modern fake timers also replace timer functions with controlled versions, while native promise jobs keep running as real microtasks, so fake-timer tests can hide orderings that occur in production.

My approach: first, make the production code independent of incidental ordering. If one piece of work must happen after another, express that dependency with `await` or a promise, not with a choice of scheduling primitive. Second, ban `setImmediate` in app code with a lint rule, using `queueMicrotask` or `setTimeout` deliberately, which behave consistently in both environments. Third, test the ordering-sensitive logic at the level of its contract, for example "the second request is ignored after cancellation", with explicit control over promise resolution, rather than asserting on timing. Finally, cover the critical flows with an end-to-end test on a real device or emulator, where the real event loop runs.

### Q22. Senior: you are designing a native module that emits many events per second, such as sensor or location updates. How do you protect the JS thread?

Each event from native becomes a task on the JS thread, and each task that calls `setState` can trigger a render, so 60 events per second can easily saturate the JS thread on a mid-range Android device. The design principles are to cross into JavaScript less often and do less when you do.

On the native side: sample or coalesce at the source (distance filters for location, a configurable maximum rate), batch several readings into one event, and keep heavy processing, such as smoothing or map matching, in native code. In the API: expose a subscription that returns an unsubscribe function, let callers choose the rate, and prefer asynchronous methods; synchronous TurboModule methods block the JS thread for their whole duration, so they are only for cheap reads. In JavaScript: keep high-frequency values out of React state where possible (Reanimated shared values for UI-thread visuals, a ref or an external store with selectors for logic), throttle what reaches React, and render only what changed.

I would also specify the contract in the module's documentation and measure: events per second, JS thread utilisation and frame drops on the reference device, as part of the module's performance tests. That turns "it feels laggy" into a number the team can defend.

## Problem solving

### Problem 1: Predict the full order

Predict the output, then explain each step in terms of tasks and microtasks. Assume a React Native 0.89 app.

```javascript
console.log('A');

setTimeout(() => {
  console.log('B');
  queueMicrotask(() => console.log('C'));
}, 0);

setImmediate(() => console.log('D'));

(async () => {
  console.log('E');
  await null;
  console.log('F');
  setTimeout(() => console.log('G'), 0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  console.log('H');
})();

new Promise((resolve) => {
  console.log('I');
  resolve();
}).then(() => console.log('J'));

console.log('K');
```

#### Solution

```text
A
E
I
K
D
F
J
B
C
G
H
```

- **Current task (the script):** `A`; the first timer is scheduled (timer 1); `setImmediate` queues microtask `D`; the async function runs synchronously and prints `E`, then `await null` queues its continuation (microtask `F`); the promise executor runs synchronously and prints `I`, and `then` queues microtask `J`; finally `K`.
- **Microtask checkpoint:** FIFO order `D`, `F`, `J`. While running `F`, the function schedules timer 2 (`G`) and then timer 3 (the resolver for the next `await`), and suspends.
- **Timer 1 task:** prints `B`, queues microtask `C`, which runs in the checkpoint right after this task.
- **Timer 2 task:** prints `G`. (On Android, `G` and `H` can swap if all three timers fall in the same millisecond.)
- **Timer 3 task:** resolves the promise, which queues the async function's continuation; the checkpoint runs it and prints `H`.

In Jest the only difference would be `D`: Node's `setImmediate` is a macrotask, so it prints after the microtasks, near the timers. Saying that unprompted is what makes this a senior answer.

### Problem 2: A batcher that coalesces updates into one microtask

Write `createBatcher(flush)` that collects values pushed during the current task and calls `flush` once with all of them at the end of that task, the way React batches several `setState` calls from one handler. Values pushed during `flush` go into the next batch.

#### Solution

```typescript
export function createBatcher<T>(flush: (items: T[]) => void) {
  let pending: T[] = [];
  let scheduled = false;

  const run = () => {
    const batch = pending;
    pending = []; // pushes made during flush start a new batch
    scheduled = false;
    flush(batch);
  };

  return {
    push(item: T) {
      pending.push(item);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(run); // end of the current task, before the next task and before rendering
      }
    },
  };
}

// Usage: coalesce analytics events fired during one interaction into a single native call.
const analytics = createBatcher<{ name: string }>((events) => {
  console.log('send', events.map((e) => e.name)); // one call instead of three
});

analytics.push({ name: 'tap_book' });
analytics.push({ name: 'price_shown' });
analytics.push({ name: 'eta_shown' });
console.log('handler finished');
// handler finished
// send [ 'tap_book', 'price_shown', 'eta_shown' ]
```

Discuss the trade-off of the scheduling choice. A microtask flushes as early as possible and still before the rendering step, which is what React wants for synchronous updates. A `setTimeout(run, 0)` or `requestIdleCallback(run)` would batch across several tasks, which is better for network-bound work like analytics, where waiting a little to send fewer requests is a win. Also mention error handling: if `flush` throws, the batch is lost, so a production version catches, reports and possibly retries.

### Problem 3: Turn a blocking loop into a responsive one

This function freezes the app for about 800 ms on a mid-range Android phone when a user imports their contacts. Rewrite it so the UI stays responsive, progress is reported, and the work can be cancelled when the user leaves the screen.

```typescript
function normaliseAll(contacts: RawContact[]): Contact[] {
  return contacts.map(normaliseContact); // heavy: phone parsing, name splitting, deduplication keys
}
```

#### Solution

```typescript
type RawContact = { name: string; phones: string[] };
type Contact = { displayName: string; e164: string[] };
declare function normaliseContact(raw: RawContact): Contact;

export async function normaliseAllResponsive(
  contacts: readonly RawContact[],
  { signal, onProgress, budgetMs = 8 }: { signal?: AbortSignal; onProgress?: (fraction: number) => void; budgetMs?: number } = {},
): Promise<Contact[]> {
  const result: Contact[] = [];
  let index = 0;

  // Throws between chunks once the screen has gone away.
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('Contact import cancelled');
  };
  checkCancelled();

  while (index < contacts.length) {
    const start = performance.now();
    while (index < contacts.length && performance.now() - start < budgetMs) {
      result.push(normaliseContact(contacts[index]));
      index++;
    }

    onProgress?.(index / contacts.length);
    // End the task: the event loop can now handle touches and run the rendering step.
    // A microtask (await Promise.resolve()) would not let either happen.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    checkCancelled(); // also after the last chunk, so a cancelled import never returns a result
  }

  return result;
}

// In a screen:
// useEffect(() => {
//   const controller = new AbortController();
//   normaliseAllResponsive(raw, { signal: controller.signal, onProgress: setProgress })
//     .then(setContacts)
//     .catch((e) => { if (!controller.signal.aborted) report(e); });
//   return () => controller.abort();
// }, [raw]);
```

The 8 ms budget leaves room in a 16.7 ms frame for React to render the progress update. A senior answer goes further: measure first, since the profiler may show deduplication is quadratic and the real fix is an algorithm change; consider doing the parsing natively, since phone number normalisation libraries exist natively on both platforms and can run off the JS thread entirely; and note that the total time grows with chunking, here to roughly double at 60 Hz because each `setTimeout(0)` waits for about the next frame, which is the price of responsiveness.

### Problem 4: Explain and fix the frozen spinner

A developer wrote this to keep a spinner animating while syncing. The spinner, an `Animated` loop driven from JavaScript, freezes during the sync anyway. Explain why, and give two fixes.

```typescript
async function syncAll(records: SyncRecord[]) {
  for (const record of records) {
    applyChange(record); // ~2 ms of synchronous work each, 2000 records
    await Promise.resolve(); // "let the UI breathe"
  }
}
```

#### Solution

`await Promise.resolve()` schedules the rest of the loop as a microtask. The microtask checkpoint keeps draining until the queue is empty, and every iteration queues the next one, so the entire loop, about four seconds of work, runs inside one checkpoint. No other task runs (including JavaScript animation frames and touch events), and React Native's rendering step does not run until it finishes. The `await` gives the illusion of yielding without yielding anything that matters.

Fix 1, yield to the event loop: replace the microtask yield with a task yield every few milliseconds, as in the previous problem, so animation callbacks and rendering get turns between chunks.

Fix 2, take the animation off the JS thread: use `useNativeDriver: true` for the `Animated` loop, or a Reanimated animation, or simply a native `ActivityIndicator`. Native-driven animations run on the UI thread and keep moving even when JavaScript is busy. The best answer does both: the spinner should never depend on the JS thread, and the sync should not block taps such as a Cancel button.

```typescript
type SyncRecord = { id: string };
declare function applyChange(record: SyncRecord): void;

export async function syncAll(records: readonly SyncRecord[], budgetMs = 8): Promise<void> {
  let start = performance.now();
  for (const record of records) {
    applyChange(record);
    if (performance.now() - start > budgetMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0)); // real yield: a new task
      start = performance.now();
    }
  }
}
```

## Recap

- One JS thread, run to completion. The host's event loop runs a task, drains **all** microtasks, updates the rendering, and repeats.
- Microtasks: promise reactions, `await` continuations, `queueMicrotask`, and in bridgeless React Native `setImmediate`. Tasks: timers, native events, native module callbacks, scheduled React work.
- `async` functions run synchronously until the first `await`; each `await` costs at least one tick; returning a promise costs two extra ticks in the specification but none on Hermes. Never depend on tick counts.
- React Native's bridgeless event loop (default since 0.76, mandatory since 0.82) lives in the C++ RuntimeScheduler: priority task queue, microtask checkpoint through JSI `drainMicrotasks`, then the rendering step. That is why `useLayoutEffect` no longer flickers.
- Hermes is the engine: built-in promises and one microtask queue, drained when React Native asks. React Native is the host: tasks, timers, priorities, rendering.
- In 0.89, `setImmediate` is a deprecated microtask shim, `requestAnimationFrame` is `setTimeout(0)`, `requestIdleCallback` is native, and `InteractionManager` is gone (removed in 0.87).
- Jest runs on Node, where `setImmediate` is a macrotask: ordering can differ from devices. Avoid `setImmediate`.
- A microtask yield does not let the screen update or taps through; yield with a timer or idle callback, or move work off the JS thread.
- Timers are minimum delays, checked once per frame, delayed by busy JavaScript and paused in the background: compute time from timestamps and resync on `AppState` changes.
- Animations belong on the UI thread (native driver, Reanimated), never on JavaScript frame callbacks.
