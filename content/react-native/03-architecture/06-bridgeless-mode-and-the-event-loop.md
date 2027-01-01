---
title: Bridgeless Mode & the Event Loop
summary: What bridgeless mode removed and what replaced it, how a React Native app initialises without the bridge, and how the web-aligned event loop orders tasks, microtasks and rendering updates so that state changes, layout effects and paint behave predictably.
level: advanced
tags: [react-native, new-architecture, bridgeless, event-loop, microtasks, runtime-scheduler, uselayouteffect, batching]
checked: 2026-12-23
---

## Overview

**Bridgeless mode** is the New Architecture running with no legacy bridge at all. The bridge used to be more than a message pipe: it initialised the runtime, owned the module registry, ran timers, delivered events and batched UI updates. Bridgeless mode moves each of those jobs into C++ components that talk to the JavaScript engine through JSI.

Once the bridge was gone, React Native could define exactly **how work is ordered on the JavaScript thread**. It adopted an **event loop processing model aligned with the HTML standard**: run one task, drain the microtask queue, then update the rendering. That model is what makes `useLayoutEffect` measure and correct layout before the user sees a frame, what makes state updates from one task appear together on screen, and what lets React interrupt a slow transition to handle a tap.

The timeline matters in interviews:

- Bridgeless mode became the default for New Architecture apps in React Native 0.74.
- 0.76 made the New Architecture the default for new apps and shipped the well-defined event loop with it.
- 0.82 made the New Architecture the only architecture; the old opt-out flags are ignored.
- 0.89 removed the remaining bridgeless switches on Android (`bridgelessEnabled` and friends in `DefaultNewArchitectureEntryPoint`) and many `RCTBridge` initialisers and accessors on iOS. Bridgeless is simply how React Native runs.

Interviewers use this topic to separate people who know React Native's API from people who can predict its behaviour: what prints first, why a tooltip flickers, whether two `setState` calls in two `setTimeout`s render once or twice, why an infinite promise chain freezes the UI, and what `setImmediate` actually does today. This topic covers the model; the JavaScript-level event loop (call stack, task queue, promise mechanics) is in the Event Loop, Microtasks and Timers topic, and thread-level concerns are in the Threading Model topic.

> [!NOTE]
> **Coming from Flutter or iOS:** Flutter's Dart isolate has the same shape: an event queue and a microtask queue that is drained completely before the next event, followed by frame callbacks when the engine asks for a frame. On iOS, think of the main run loop: one source handled per turn, with `CATransaction` committing UI changes at the end of the turn. React Native's JS thread now behaves like that: one task, all microtasks, then one atomic UI update.

## How it works under the hood

### What the bridge used to do, and what does it now

| Responsibility | Legacy bridge | Bridgeless New Architecture |
| --- | --- | --- |
| Start the JS runtime and load the bundle | `RCTBridge` / `CatalystInstance` | A **React host** (`RCTHost` behind `RCTReactNativeFactory` on iOS, `ReactHost` on Android) that owns a React instance |
| Native modules | Eager registry, JSON messages | TurboModule manager, lazy, JSI host objects (see the TurboModules and Codegen topic) |
| UI updates | `UIManager` module, batched JSON commands | Fabric: C++ shadow tree, render, commit and mount (see the Fabric topic) |
| Timers | A native `Timing` module called over the bridge | Timers implemented in C++ and bound directly into the runtime |
| Microtasks | Polyfilled with timers or `setImmediate` | Native microtask queue in Hermes, drained by the runtime scheduler |
| Ordering of JS work | "Whatever arrives over the bridge next", plus `batchDidComplete` hooks | `RuntimeScheduler`: a queue of tasks ordered by priority-based deadlines, with a defined loop |
| Events from native | Serialised messages | Fabric event dispatch scheduled as tasks; W3C-style propagation by default since 0.88 |
| Errors | Bridge-level red box plumbing | C++ JS error handler, reported to native and to LogBox |

The theme is the same everywhere: work that used to be a JSON message is now a C++ function bound into the runtime with JSI, and ordering that used to be accidental is now specified.

### Bridgeless initialisation

What happens between the user tapping the icon and your root component rendering:

```mermaid
sequenceDiagram
  participant App as Native app start
  participant Host as React host
  participant JS as JS thread
  participant H as Hermes runtime
  participant UI as UI thread
  App->>Host: create factory and host with module providers
  Host->>JS: create JS thread and message queue
  JS->>H: create runtime
  JS->>H: install JSI bindings - timers, microtasks, scheduler, Fabric, modules
  JS->>H: evaluate bundle, register root component
  Host->>UI: create root view and surface
  UI->>JS: start surface with initial props
  JS->>H: run AppRegistry root, React renders
  H-->>UI: first commit mounted as native views
```

1. **The native host is created.** On iOS, the app delegate (or since 0.88 the scene delegate) uses `RCTReactNativeFactory`, which creates an `RCTHost`. On Android, the application provides a `ReactHost` (`DefaultReactHost.getDefaultReactHost(...)`). There is no `RCTBridge` or `ReactInstanceManager` in this path.
2. **The JS thread and runtime are created.** Hermes (Hermes V1 by default since 0.84) is instantiated on a dedicated JavaScript thread.
3. **JSI bindings are installed on the global object.** Timers, `queueMicrotask`, the native runtime scheduler, the Fabric UI manager binding, the TurboModule binding, performance APIs. A global flag (`RN$Bridgeless`) tells JavaScript setup code which environment it is in.
4. **The bundle is loaded and evaluated.** In release builds this is precompiled Hermes bytecode, which is why evaluation is fast (covered in the JSI and Hermes topic). `AppRegistry.registerComponent` runs.
5. **A surface starts.** The native root view asks the host to start a surface for a component name. React renders, Fabric commits and mounts, and the first frame appears.

Removing the bridge removed a whole initialisation phase (creating the bridge, registering every module eagerly, setting up message queues), which is part of why bridgeless startup is faster.

### The JS thread runs a loop

Every piece of JavaScript in a React Native app runs as part of a **task** on the JS thread: evaluating the bundle, handling a touch event, firing a timer, delivering a native module result, running a React render. All tasks go through the **`RuntimeScheduler`**, a C++ priority queue on top of the JS thread's message queue.

The loop, as specified in the React Native well-defined event loop RFC and aligned with the HTML standard's processing model:

```mermaid
flowchart TD
  A["Select next task by priority and expiry"] --> B["Run the task"]
  B --> C["Drain the microtask queue completely"]
  C --> D{"New Fabric commits pending?"}
  D -- "yes" --> E["Update the rendering: mount all pending changes"]
  D -- "no" --> A
  E --> A
```

1. **Select a task.** The task with the earliest expiration time, which is the time it was scheduled plus a timeout set by its priority; ties run in the order scheduled. Priorities are React's scheduler priorities: immediate (0 ms), user-blocking (250 ms), normal (5 s), low (10 s) and idle (5 min). So urgent work normally goes first, but old low-priority work cannot starve forever.
2. **Run it** to completion. JavaScript is never preempted mid-task.
3. **Drain microtasks.** Promise reactions, `queueMicrotask` callbacks and anything they enqueue, until the queue is empty. A microtask that enqueues another microtask runs in the same drain, so an infinite microtask chain never lets the loop continue.
4. **Update the rendering.** If the task or its microtasks produced React commits, Fabric now tells the host platform to apply the mutations, all together.

The consequence for UI is the key sentence to remember: **one loop iteration is one atomic UI update.** Everything a task and its microtasks change is painted together. Work in a separate task (a timer, a later native callback, a later event) can become a separate UI update. The render that React schedules for an ordinary (default-priority) update is itself a separate task, so it may also combine updates from several earlier tasks.

### Where each API puts its callback

| API | Queue | Runs | Notes |
| --- | --- | --- | --- |
| `Promise.then`, `await` continuation | Microtask | After the current task, before rendering | Native Hermes promises |
| `queueMicrotask(fn)` | Microtask | Same as promises, in FIFO order with them | Native in bridgeless mode |
| `setImmediate(fn)` | Microtask | Same as promises | In bridgeless mode a backward-compatibility **shim over `queueMicrotask`**; it no longer means "end of the bridge batch" |
| `setTimeout(fn, 0)`, `setInterval` | Task | A later loop iteration, after rendering of the current one | C++ timers, not a bridge module. On iOS they fire only when no other task is waiting, so a chain of idle callbacks or a long transition holds them back |
| `requestAnimationFrame(fn)` | Task near the next frame | Before the next frame | Do not assume browser-exact frame alignment; the RFC listed spec-compliant rAF as future work |
| `requestIdleCallback(fn)` | Idle-priority task | When there is no higher-priority work | Native in bridgeless mode; the replacement for `InteractionManager`, which 0.87 removed |
| Native module promise resolution | Task, then the `await` continues as a microtask | Later iteration | Scheduled on the JS thread through the `CallInvoker` |
| Touch and other UI events | Task with event priority | Later iteration | Discrete events (tap) get high priority |

> [!WARNING]
> `setImmediate` is the API whose meaning changed the most. In old guides it means "run after the current batch of bridge work, before yielding to native". In bridgeless mode it is a microtask. Code that used `setImmediate` to "let the UI breathe" between chunks of work no longer yields at all. Use `setTimeout` or `requestIdleCallback` to yield.

### How React plugs into the loop

React's own scheduler, when running in React Native, uses the native `RuntimeScheduler` instead of a JavaScript polyfill, so React's lanes map onto the loop's task priorities.

- **Discrete updates** (a `setState` inside a press handler) are processed in a **microtask** in bridgeless mode: React schedules the render with `queueMicrotask` instead of a separate task. So the render triggered by a tap happens in the same loop iteration as the tap, and its commit is mounted in that iteration's rendering step.
- **Default and transition updates** are scheduled as scheduler tasks with lower priority. A transition render can be split across tasks and **interrupted** when a higher-priority task, such as a tap, arrives. That is what `startTransition` and `useDeferredValue` rely on (covered in the Concurrent React topic).
- **Automatic batching** (React 18 and later): all updates in the same task and its microtasks are batched into one render. `unstable_batchedUpdates`, which older code wrapped around native callbacks to force batching, is unnecessary and has been a no-op since 0.86.

### Commit, layout effects and mount

The render pipeline is render, commit, mount (covered in the Fabric Renderer and Yoga topic). The event loop decides **when** mount happens relative to effects:

1. React renders and **commits** the new tree on the JS thread. Fabric clones the shadow tree and computes layout with Yoga synchronously.
2. React runs **layout effects** (`useLayoutEffect`, ref callbacks) right after the commit. Layout is already computed, so `ref.current.getBoundingClientRect()` or `measure` return the new values synchronously.
3. If a layout effect calls `setState`, React re-renders and re-commits **synchronously, inside the same task**.
4. Only then, in the **update the rendering** step, Fabric mounts the latest committed tree on the UI thread. The intermediate tree from step 1 is never painted.
5. **Passive effects** (`useEffect`) run after that, typically in a later task. A `setState` there produces another render and another mount: the user can see one frame of the earlier state. (When the render came from a discrete event such as a tap, React flushes passive effects at the end of the commit instead, but do not rely on that for layout.)

```mermaid
sequenceDiagram
  participant JS as JS thread
  participant F as Fabric C++
  participant UI as UI thread
  JS->>F: commit tree 1 and compute layout
  JS->>F: useLayoutEffect reads layout of tree 1
  JS->>F: setState in layout effect, commit tree 2
  F->>UI: update the rendering mounts tree 2 only
  JS->>F: later task runs useEffect
  F->>UI: any update there is a second mount
```

In the legacy architecture, layout was computed asynchronously on a background thread and React's layout effects ran **before** layout existed, so measuring required `onLayout` or `measure` callbacks and always showed at least one wrong frame. Correct `useLayoutEffect` semantics are one of the user-visible wins of the new model.

### Events and the UI thread

A touch starts on the UI thread. Fabric's event dispatcher turns it into an event and schedules a task on the JS thread with a priority based on the event type: discrete events such as a press get high priority, continuous events such as scroll get a lower one. Since 0.88, dispatch follows the W3C `EventTarget` model by default: capture and bubble phases, `stopPropagation()`, `preventDefault()`.

The threading model also describes cases where a high-priority event on the UI thread causes the renderer to run the render pipeline **synchronously on the UI thread** and merge the result with React's state. You will rarely depend on that directly; what matters is that urgent input is not stuck behind a long low-priority render, because React yields between units of work in concurrent renders and the scheduler picks the event task next.

Native code that updates C++ state directly (for example `ScrollView`'s scroll offset) skips React's render phase entirely and commits from whichever thread it is on, retrying until the commit succeeds.

### Starvation and long tasks

The loop gives guarantees only if tasks are short:

- A **long task** (a 300 ms JSON parse, a big synchronous loop) blocks everything after it: events, timers, renders, native module results. Taps queue up and fire late.
- A **microtask flood** is worse: the loop cannot even reach the rendering step until the queue is empty. A recursive promise chain or a `setImmediate` loop (now microtasks) freezes the UI completely.
- **Chunking** works only if each chunk is a separate **task**: `setTimeout(next, 0)`, `requestIdleCallback`, or `scheduler`-aware APIs such as transitions. Chunking with `await Promise.resolve()` does not yield to rendering.

Animations driven on the UI thread (native driver, Reanimated worklets, the shared animation backend) keep moving during long JS tasks, because they do not need the JS thread each frame. JS-driven animations and anything React renders do stop. Offloading strategies are covered in the Offloading Work topic.

## Code examples

### Print order in bridgeless mode

```typescript
// Run this inside a component's press handler or at module scope.
console.log('A: sync start');

setTimeout(() => console.log('B: timeout'), 0);

setImmediate(() => console.log('C: setImmediate'));

Promise.resolve().then(() => console.log('D: promise'));

queueMicrotask(() => console.log('E: queueMicrotask'));

console.log('F: sync end');

// Bridgeless (every app since 0.82):
// A: sync start
// F: sync end
// C: setImmediate      <- a microtask now, queued first
// D: promise
// E: queueMicrotask
// B: timeout           <- a separate task, after this iteration's rendering step
```

All three microtask APIs share one FIFO queue, so they run in the order they were queued. Older articles that show `setImmediate` after promises describe the legacy bridge.

### Same task versus separate tasks

```tsx
import { useState } from 'react';
import { Button, Text, View } from 'react-native';

export function BatchingDemo() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  console.log('render', a, b);

  const sameTask = () => {
    // One task: both updates are batched into one render and one mount.
    setA((x) => x + 1);
    setB((x) => x + 1);
  };

  const separateTasks = () => {
    // Two tasks: React may render once or twice. Each callback only schedules a
    // default-priority render, which is a task of its own. If both timers fire
    // before that task runs, the updates are combined into one render.
    setTimeout(() => setA((x) => x + 1), 0);
    setTimeout(() => setB((x) => x + 1), 0);
  };

  const afterAwait = async () => {
    setA((x) => x + 1); // inside the press event: discrete priority, rendered in a microtask
    await Promise.resolve();
    setB((x) => x + 1);
    // After the await we are no longer inside the event, so React treats this as a
    // default-priority update and schedules its render as a scheduler task.
    // Expect two renders and, usually, two UI updates.
  };

  return (
    <View>
      <Text>
        {a} / {b}
      </Text>
      <Button title="Same task" onPress={sameTask} />
      <Button title="Separate tasks" onPress={separateTasks} />
      <Button title="Across await" onPress={afterAwait} />
    </View>
  );
}
```

### Positioning a tooltip without a flicker

```tsx
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View, useWindowDimensions, type ViewInstance } from 'react-native';

type Props = { label: string; children: ReactNode };

export function TooltipAnchor({ label, children }: Props) {
  const anchorRef = useRef<ViewInstance>(null);
  const [top, setTop] = useState<number | null>(null);
  const { height: windowHeight } = useWindowDimensions();

  useLayoutEffect(() => {
    // Layout of this commit is already computed by Fabric, so this read is synchronous.
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Place the tooltip below the anchor, or above it if there is no room.
    // rect is in window coordinates, top is relative to the wrapper, which starts at the anchor.
    const hasRoomBelow = rect.bottom + 48 <= windowHeight;
    setTop(hasRoomBelow ? rect.height + 8 : -48);
    // This setState re-renders synchronously before the rendering step,
    // so the user never sees the tooltip at the wrong position.
  }, [windowHeight]);

  return (
    <View>
      <View ref={anchorRef}>{children}</View>
      {top !== null && (
        <View style={[styles.tooltip, { top }]}>
          <Text style={styles.text}>{label}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tooltip: { position: 'absolute', left: 0, padding: 8, borderRadius: 6, backgroundColor: '#222' },
  text: { color: '#fff' },
});
```

With `useEffect` instead of `useLayoutEffect`, the first mount would show the anchor without the tooltip (or the tooltip at a default position), and the corrected position could arrive in a later, visible update.

### Chunking that yields, and chunking that does not

```typescript
type Row = { id: string; payload: string };

// Does NOT yield: every chunk is a microtask in the same loop iteration.
export async function indexRowsBlocking(rows: Row[], index: Map<string, Row>) {
  for (let i = 0; i < rows.length; i += 500) {
    for (const row of rows.slice(i, i + 500)) index.set(row.id, row);
    await Promise.resolve(); // looks asynchronous, but rendering and events still wait
  }
}

// Yields: each chunk is a separate task, so events and rendering run in between.
export function indexRowsYielding(rows: Row[], index: Map<string, Row>): Promise<void> {
  return new Promise((resolve) => {
    let i = 0;
    const step = () => {
      const end = Math.min(i + 500, rows.length);
      for (; i < end; i++) index.set(rows[i].id, rows[i]);
      if (i < rows.length) setTimeout(step, 0);
      else resolve();
    };
    step();
  });
}

// Lowest priority: only runs when the JS thread is idle, with a deadline per chunk.
export function indexRowsWhenIdle(rows: Row[], index: Map<string, Row>): Promise<void> {
  return new Promise((resolve) => {
    let i = 0;
    const step = (deadline: { timeRemaining: () => number }) => {
      while (i < rows.length && deadline.timeRemaining() > 2) {
        index.set(rows[i].id, rows[i]);
        i++;
      }
      if (i < rows.length) requestIdleCallback(step);
      else resolve();
    };
    requestIdleCallback(step);
  });
}
```

### Migrating from `InteractionManager`

`InteractionManager.runAfterInteractions` was removed in 0.87. The common use, "do this after the navigation animation", maps to idle scheduling:

```typescript
import { useEffect, type DependencyList } from 'react';

export function useAfterInteractions(work: () => void, deps: DependencyList) {
  useEffect(() => {
    // Runs once the JS thread has no higher-priority work, with a timeout as a safety net.
    const handle = requestIdleCallback(() => work(), { timeout: 500 });
    return () => cancelIdleCallback(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
```

For "after the screen transition finished" specifically, the navigation library's transition-end event is more precise than idle time (covered in the navigation topics).

## Pitfalls and interview traps

> [!TRAP]
> "Bridgeless just means JSI instead of the bridge." JSI existed before bridgeless mode, and early New Architecture apps used JSI **and** a bridge for initialisation, timers and legacy modules. Bridgeless means the bridge object is gone: initialisation, timers, module registry and event delivery were all reimplemented without it. Since 0.89 it is no longer optional.

> [!TRAP]
> "`setImmediate` runs after promises." In bridgeless mode `setImmediate` is a shim over `queueMicrotask`, so it runs in FIFO order with promise reactions. Its position depends only on when it was queued.

> [!TRAP]
> "An `await` gives the UI a chance to update." An `await` on an already-resolved promise continues in a microtask, before the rendering step. Even an `await` on a native module call yields only because the result arrives in a later task. Use a timer or idle callback to yield deliberately.

> [!WARNING]
> An infinite microtask loop (a recursive `.then`, a polling loop with `await null`, a `setImmediate` that reschedules itself) never lets the loop reach rendering or events. The app freezes with no long task visible in a naive profile, because it is one long microtask drain.

> [!TRAP]
> "`useLayoutEffect` is the same as `useEffect` in React Native." It was close to true on the legacy architecture, where layout was async and React's layout effects ran before layout existed. With the New Architecture, layout effects run after Fabric computed layout and before mount, so they can measure synchronously and correct the UI before paint.

> [!TRAP]
> "Two `setState` calls always render once." That is guaranteed only within the same synchronous handler. Across separate tasks (two `setTimeout` callbacks, two native events) React may render once or twice, depending on whether its render task runs in between, so do not rely on either.

> [!WARNING]
> Heavy work in `useLayoutEffect` blocks paint. It runs before mount by design, so a 50 ms calculation there delays the frame by 50 ms. Use it only for measurement and small corrections.

> [!SENIOR]
> When a team reports "random" UI glitches after the New Architecture migration, I look for code that depended on bridge timing: `setImmediate` used for yielding, `onLayout` plus `setState` used to position things (which now can be a layout effect), `unstable_batchedUpdates` sprinkled around native callbacks, and `InteractionManager` delays. The new model is more predictable, but code tuned to the old accidental ordering behaves differently.

## Interview questions

### Q1. What is bridgeless mode?

It is the New Architecture running without the legacy bridge object at all. The bridge used to initialise the runtime, own the native module registry, run timers, deliver events and batch UI commands as JSON messages. In bridgeless mode each of those is done by C++ code bound into the JavaScript runtime with JSI: a React host owns the instance, TurboModules replace the module registry, Fabric handles UI, timers and microtasks are native, and a runtime scheduler orders all work on the JS thread.

It became the default for New Architecture apps in 0.74. Since 0.82 the New Architecture is mandatory, and in 0.89 the last bridgeless switches were removed on Android and many `RCTBridge` initialisers and accessors were removed on iOS, so it is simply how React Native runs. Legacy modules keep working through the interop layer.

### Q2. Why was removing the bridge needed if JSI already existed?

Because JSI only replaced the call path. Early New Architecture apps still created a bridge to start the runtime, register legacy modules, run timers and dispatch some events. That kept the bridge's costs at startup and kept ordering defined by "when messages arrive" rather than by a specification.

Removing it did three things. It shortened startup by deleting a whole initialisation phase. It let React Native bind global functions such as timers directly in C++ with better error reporting. And it made it possible to define a proper event loop, which is what gives correct microtasks, atomic UI updates per task and correct `useLayoutEffect` semantics.

### Q3. Describe React Native's event loop processing model.

All JavaScript runs as tasks on the JS thread, scheduled by a C++ runtime scheduler with priorities. Each iteration of the loop selects the next task (earliest expiration time, which depends on its priority), runs it to completion, drains the microtask queue completely, and then, if any React commits are pending, performs the "update the rendering" step, where Fabric mounts all pending changes on the UI thread together.

It follows the HTML standard's event loop processing model, which is why React DOM and React Native now behave alike. The main consequence: one iteration is one atomic UI update. Everything a task and its microtasks change appears together; work in a separate task can appear as a separate update.

### Q4. What does this print in a current React Native app?

```typescript
setTimeout(() => console.log('1'), 0);
Promise.resolve().then(() => console.log('2'));
setImmediate(() => console.log('3'));
queueMicrotask(() => console.log('4'));
console.log('5');
```

`5`, `2`, `3`, `4`, `1`. The synchronous log runs first. Then the microtask queue drains in FIFO order: the promise reaction, then `setImmediate` (a shim over `queueMicrotask` in bridgeless mode), then the `queueMicrotask` callback. The timeout is a separate task and runs in a later loop iteration, after the rendering step of this one.

On the legacy architecture `setImmediate` had different semantics and articles show it in different positions, so in an interview I would state that this answer is for bridgeless mode, which every app has used since 0.82.

### Q5. Why does `useLayoutEffect` now work properly in React Native?

Two changes combine. Fabric computes layout synchronously during the commit on the JS thread, so after React commits, the layout of the new tree exists. And the event loop defers mounting to the rendering step at the end of the iteration.

React runs layout effects right after the commit, so a layout effect can read the new layout synchronously with `getBoundingClientRect` or `measure`. If it calls `setState`, React re-renders and re-commits synchronously in the same task. Only the final tree is mounted, so the user never sees the intermediate state. In the legacy architecture layout was computed asynchronously on another thread, layout effects ran before layout existed, and positioning based on measurement needed `onLayout` with at least one visible wrong frame.

### Q6. When should you use `useLayoutEffect` instead of `useEffect` in React Native?

Use it when you need to read layout and adjust the UI before the user sees it: tooltips and popovers positioned relative to an anchor, scroll position restoration that must not jump, measuring text to decide between layouts, syncing a native view's imperative state that must match the first paint.

Use `useEffect` for everything else: data fetching, subscriptions, analytics, timers. Layout effects block paint by design, so heavy work there makes every update slower. A good review comment is "does the user see a wrong frame without this?" If not, it should be a normal effect.

### Q7. Two `setState` calls in two separate `setTimeout` callbacks: how many renders and how many UI updates?

Up to two of each, but not guaranteed. Each timer callback is its own task, so nothing forces the two updates together. However, a `setState` in a timer has default priority: the callback does not render, it only schedules a render as a separate, normal-priority task. If that task runs before the second timer, you get two renders and two UI updates. If both timers fire first, React finds two pending updates of the same priority and renders once.

In React Native two zero-delay timers usually fire back to back in the same frame, as immediate-priority tasks that go ahead of React's render, so a single render is the likely result there. With clearly different delays you get two. The senior answer is "do not depend on either".

If both `setState` calls are in the same synchronous part of the handler, they are batched into one render and mounted in one rendering step. Be careful with `await` in handlers: code after an `await` is no longer running inside the event, so React gives its updates default priority and schedules the render as a separate scheduler task, which usually means a separate visible update. If you need two values to change together, put them in one state object or one reducer action, or update them in the same synchronous block.

### Q8. What is `setImmediate` in React Native today, and why does it matter?

In bridgeless mode it is a backward-compatibility shim implemented with `queueMicrotask`. It used to mean "run at the end of the current JavaScript batch, before control goes back to native", which people used to defer work or to let the UI update.

It matters because the meaning of "defer" changed. As a microtask, it runs before the rendering step and before any event, so `setImmediate` loops no longer yield to the UI at all, and a self-rescheduling `setImmediate` can freeze the app. Code that wants to yield should use `setTimeout(fn, 0)` for "soon, after rendering" or `requestIdleCallback` for "when idle".

### Q9. How does a state update triggered by a tap reach the screen?

The touch is recognised on the UI thread. Fabric's event dispatcher schedules a task on the JS thread with discrete, high priority. The task runs the `onPress` handler, which calls `setState`. In bridgeless mode React schedules the work for this discrete update in a microtask, so the render runs in the same iteration: React renders, Fabric clones the affected shadow nodes, commits and computes layout. Layout effects run. Then the iteration's rendering step mounts the mutations on the UI thread, and the next frame shows them.

So the whole path from tap to mount is one loop iteration, unless the update was wrapped in a transition, in which case it is rendered at lower priority and can be interrupted by the next tap.

### Q10. How do transitions interact with the event loop?

A transition update (`startTransition`, `useTransition`, or a value from `useDeferredValue`) is scheduled at a lower priority as a scheduler task. React renders it in units of work and checks whether it should yield between them. If a higher-priority task arrives, for example a tap or a keystroke, the scheduler runs that task first; React handles the urgent update, then resumes or restarts the transition.

This only works because the runtime scheduler and React agree on priorities and React's scheduler uses the native scheduler in React Native. It is what lets a search box stay responsive while a large filtered list re-renders. It does not make a single long synchronous computation interruptible: if one component's render takes 200 ms, nothing can interrupt it.

### Q11. What is wrong with this code?

```typescript
async function processAll(items: Item[]) {
  for (const item of items) {
    heavyTransform(item);   // about 1 ms each, 5,000 items
    await null;             // "let the UI breathe"
  }
}
```

`await null` continues in a microtask. The loop never leaves the microtask drain of the current iteration, so for five seconds no event, timer or render can run: the app is frozen and taps queue up. The fix is to yield to the task queue, for example process a chunk of a few hundred items and then `await new Promise((r) => setTimeout(r, 0))`, or use `requestIdleCallback` with the deadline, or move the work off the JS thread entirely (a worklet runtime, a native module or a background task, covered in the Offloading Work topic).

### Q12. What replaced `InteractionManager`, and why was it removed?

React Native 0.87 removed `InteractionManager`; the recommended replacement is `requestIdleCallback`, which in bridgeless mode is a native idle-priority task. `InteractionManager.runAfterInteractions` was meant to delay work until animations and touches finished, but in the New Architecture its bookkeeping no longer matched how work is scheduled, so it had effectively become "run soon" rather than "run after interactions".

For new code: `requestIdleCallback` with a timeout for "when the JS thread is free", a navigation transition-end event for "after the screen animation", and transitions for "render this at low priority".

### Q13. Why can a JavaScript animation stutter while a native-driven one stays smooth during the same long task?

A JS-driven animation (`Animated` with `useNativeDriver: false`, or `setState` per frame) needs the JS thread every frame to compute the next value, render and commit. A long task or a long microtask drain blocks the loop, so frames are skipped.

A native-driven animation, a Reanimated worklet on the UI runtime, or the shared animation backend that 0.89 turns on by default runs its per-frame work on the UI thread. The JS thread only starts it. So it keeps running while JavaScript is busy. Since 0.89, layout props such as width, height and margins can also be animated with the native driver, which removes a common reason to fall back to JS-driven animations.

### Q14. How does bridgeless initialisation differ between iOS and Android in code, and what did 0.88 and 0.89 change?

On iOS the app uses `RCTReactNativeFactory`, which creates an `RCTHost`; the factory starts React Native in a window and creates the root view. 0.88 added entry points that take a window and scene connection options, because the iOS 27 SDK requires the UIScene lifecycle, so the setup moves into a `SceneDelegate`. 0.89 removed the `RCTBridge` initialisers, per-module bridge accessors and the `bridgelessEnabled` option from the root view factory configuration.

On Android the application exposes a `ReactHost`, usually from `DefaultReactHost.getDefaultReactHost`, and activities use `ReactActivity` with a delegate. 0.89 removed the `bridgelessEnabled`, `fabricEnabled`, `turboModulesEnabled` and `concurrentReactEnabled` properties and the three-argument `load` overload from `DefaultNewArchitectureEntryPoint`, because they can only be true. Brownfield apps and native libraries that still reference those APIs need code changes on upgrade.

### Q15. What happens if a native module resolves a promise 1,000 times per second?

Each resolution is scheduled as a task on the JS thread through the `CallInvoker`, and each `await` continuation runs as a microtask after it. A thousand tasks per second leaves little room for rendering and events, and if each continuation calls `setState`, React renders repeatedly.

The fix is at the API design level: batch on the native side (emit one event per frame or per 100 ms with an array of samples), throttle in JavaScript before touching state, or keep high-frequency data entirely on the UI thread (a worklet or a native view) and only send summaries to JavaScript. This is how sensor, location and Bluetooth streams should be designed.

### Q16. How do you find out what is blocking the JS thread?

Profile it. React Native DevTools' Performance panel shows JavaScript tasks, React renders and, since 0.89, a Frames track that marks dropped frames. Long tasks show up as long blocks; a microtask flood shows up as one huge block with thousands of small promise callbacks inside it. The Hermes sampling profiler shows which functions take time. On the native side, Perfetto or Android Studio's profiler and Xcode Instruments show the JS thread alongside the UI thread.

Then decide by cause: split long tasks into separate tasks, move CPU work off the JS thread, reduce re-render scope, or batch native events. Profiling tools are covered in the Debugging and Profiling Tools topic.

### Q17. A teammate wraps every native callback in `unstable_batchedUpdates`. What do you tell them?

That it does nothing in current React Native. Since React 18 automatic batching applies to updates from any source in the same task, including native callbacks, timers and promises, and in 0.86 `unstable_batchedUpdates` became a no-op; 0.89 formally deprecated it. They can call the callback directly.

If they saw extra renders that batching seemed to fix, the real cause is updates arriving in separate tasks, for example one native event per value. The fix is to combine the data on the native side or in one handler, not to wrap calls.

### Q18. How would you explain the RN event loop to a Flutter engineer?

Very similar to a Dart isolate. There is one thread that runs JavaScript. It processes one task at a time from a queue, like Dart's event queue. After each task it drains the microtask queue completely, like Dart's `scheduleMicrotask` queue, and a microtask flood starves everything, like in Dart. Futures that complete immediately continue in microtasks in both.

The difference is the frame. In Flutter the engine asks for a frame and the framework builds, lays out and paints in a frame callback. In React Native, React renders and Fabric lays out during tasks, and at the end of the loop iteration the pending commits are mounted onto real native views on the UI thread, which the platform then draws. So "one task plus its microtasks equals one atomic UI update" is the rule to remember, rather than "one frame callback".

### Q19. What is a senior-level risk when upgrading an app with heavy timing-dependent code to bridgeless mode?

That behaviour changes without a crash. Code written against the bridge's accidental ordering still runs, but differently: `setImmediate` used for yielding now blocks, `onLayout` plus `setState` positioning now produces an extra update where a layout effect would not, `InteractionManager` delays are gone, and `unstable_batchedUpdates` does nothing.

My approach: search the codebase for these patterns before the upgrade, add performance traces around the flows that depend on timing (screen transitions, list loading, startup), compare traces and frame drops before and after on real low-end devices, and fix by intent ("yield", "measure before paint", "run when idle") rather than by porting the old trick. I would also add lint rules against `setImmediate` and `unstable_batchedUpdates` in new code.

## Problem solving

### Problem 1: Predict the renders

A component has `const [n, setN] = useState(0)` and logs `render n` in its body. A button's `onPress` does the following. What is logged, how many separate UI updates does the user see, and what is on screen at the end?

```typescript
const onPress = () => {
  setN(1);
  setN(2);
  setTimeout(() => setN(3), 0);
  queueMicrotask(() => console.log('microtask, n in closure is', n));
  console.log('handler end');
};
```

#### Solution

Walk the loop:

- **Task 1 (the press).** `setN(1)` and `setN(2)` only queue updates; nothing renders yet. The timer is scheduled as a future task, the microtask is queued, and `handler end` is logged. Then microtasks drain: React's own microtask (queued at the first `setN`, so before yours) renders once with `render 2`; the value 1 is never rendered. Your microtask logs `microtask, n in closure is 0`, because the closure captured the `n` of the render that created the handler. At the end of the iteration, the rendering step mounts `n = 2`.
- **Task 2 (the timer).** `setN(3)` is a default-priority update, so React schedules its render as one more task. That task logs `render 3`, and its rendering step mounts it: a **second UI update**. The first render was not delayed this way because a press is a discrete event, which React renders in a microtask.

Logs: `handler end`, `render 2`, `microtask, n in closure is 0`, `render 3`. Two visible updates, final value 3. The interview points: updates in one task are batched; a microtask does not see new state because closures capture a render's snapshot; and a timer puts its update in a separate task, so here it lands after, and visibly replaces, the first update. If the two values were meant to appear together, the timer is a bug.

### Problem 2: Remove the flicker

A badge shows the number of unread messages and should shrink its font when the text is wider than 60 points. The current code measures in `onLayout` and sets a smaller font, and users see the large text for a frame. Rewrite it.

#### Solution

```tsx
import { useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, type TextInstance } from 'react-native';

export function UnreadBadge({ count }: { count: number }) {
  const textRef = useRef<TextInstance>(null);
  const [fontSize, setFontSize] = useState(14);

  // Reset when the content changes, then measure before paint.
  useLayoutEffect(() => {
    setFontSize(14);
  }, [count]);

  useLayoutEffect(() => {
    const width = textRef.current?.getBoundingClientRect().width ?? 0;
    if (width > 60 && fontSize > 10) {
      // Re-renders synchronously before mount; repeats until it fits or hits the minimum.
      setFontSize((size) => size - 1);
    }
  }, [count, fontSize]);

  return (
    <View style={styles.badge}>
      <Text ref={textRef} style={{ fontSize }} numberOfLines={1}>
        {count > 999 ? '999+' : count}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { minWidth: 24, paddingHorizontal: 6, borderRadius: 12, alignItems: 'center' },
});
```

Explain why it works: each layout effect runs after Fabric computed layout for that commit, reads the width synchronously and, if needed, triggers a synchronous re-render in the same task. Only the final commit is mounted in the rendering step, so the oversized frame is never painted. Also mention the cost: each iteration of the shrink loop is a full render and layout of the badge, so cap it (here at 10 points) or compute the size in one step from the measured width.

### Problem 3: The import screen freezes

An import screen parses a 40,000-row CSV with `for` plus `await Promise.resolve()` every 100 rows, updating a progress bar with `setState` every 1,000 rows. The progress bar never moves and the Cancel button does not respond until the end. Explain and fix.

#### Solution

The `await Promise.resolve()` continues in a microtask, so the whole import runs inside one microtask drain of one loop iteration. The rendering step never runs, so progress updates are batched until the end, and the Cancel tap's task cannot run until the drain finishes.

Fix in three layers:

1. **Yield to the task queue** between chunks so events and rendering run:

```typescript
const yieldToLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function importRows(
  rows: string[],
  onProgress: (done: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const chunk = 500;
  for (let i = 0; i < rows.length; i += chunk) {
    if (signal.aborted) throw new DOMException('Import cancelled', 'AbortError');
    for (const row of rows.slice(i, i + chunk)) parseAndStore(row);
    onProgress(Math.min(i + chunk, rows.length));
    await yieldToLoop(); // a separate task: rendering and the Cancel tap can run now
  }
}

declare function parseAndStore(row: string): void;
```

2. **Make Cancel work** with an `AbortController` checked per chunk (`DOMException` is a global since 0.89).
3. **For truly large inputs, move parsing off the JS thread**: a native module that parses on a background thread and emits batched progress events, or a worker-style runtime. The JS thread should only receive progress and the final result.

## Recap

- Bridgeless mode removes the bridge object entirely: a React host initialises the runtime, TurboModules replace the registry, Fabric handles UI, and timers, microtasks and the scheduler are native C++ bindings. It is mandatory and no longer configurable as of 0.89.
- The JS thread runs a web-aligned loop: select a task by its priority-based deadline, run it, drain all microtasks, then update the rendering by mounting pending Fabric commits.
- One loop iteration is one atomic UI update; separate tasks (timers, native callbacks, events) can be separate updates, unless React combines them in one later render.
- Promises, `queueMicrotask` and, in bridgeless mode, `setImmediate` share one FIFO microtask queue; `setTimeout` and `requestIdleCallback` are tasks and actually yield.
- React uses the native runtime scheduler; discrete updates are processed in microtasks, transitions as interruptible lower-priority tasks; automatic batching makes `unstable_batchedUpdates` a no-op.
- Layout effects run after synchronous Fabric layout and before mount, so they can measure and correct the UI with no visible wrong frame; `useEffect` updates show up as a later update.
- Long tasks and microtask floods block events and rendering; chunk work with real tasks or move it off the JS thread.
- `InteractionManager` was removed in 0.87; use `requestIdleCallback` or navigation transition events.
