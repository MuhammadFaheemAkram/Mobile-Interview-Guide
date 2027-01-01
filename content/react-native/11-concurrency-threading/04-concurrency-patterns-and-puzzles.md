---
title: Concurrency Patterns and Puzzles
summary: "Over thirty print-order and render-order puzzles across promises, timers, async functions, React state updates, effects, transitions and worklets, each with a full explanation, plus the concurrency patterns you write by hand in JavaScript: mutexes, semaphores, serial queues and rate limiters."
level: advanced
tags: [react-native, puzzles, event-loop, promises, async-await, react, effects, worklets, mutex, rate-limiting]
checked: 2026-12-23
---

## Overview

"What does this print?" is the fastest way for an interviewer to find out whether you understand the event loop and React's update model or have only used them. The snippets are short, the answers are exact, and the follow-up is always "why?" and then "where would this bite in production?". For React Native roles the puzzles mix three layers: the JavaScript event loop (sync code, microtasks, timers), React's rendering model (state snapshots, batching, effect order, transitions), and, for senior roles, React Native's extra runtimes (worklets on the UI thread and worker threads).

Each puzzle has the code and a collapsed solution with the output and the reason. Cover the solution, say your prediction and your reasoning out loud, then check. The second half of the page covers the concurrency primitives you build by hand in JavaScript, because the language gives you promises and nothing else: a mutex for read-modify-write across `await`, a semaphore for concurrency limits, a serial queue, and a rate limiter.

**Assumptions** unless a puzzle says otherwise: the code runs in a React Native 0.89 app on Hermes (bridgeless, New Architecture), the JS thread is otherwise idle, and React components render without Strict Mode, which in development deliberately renders twice and runs effects twice. Timers fire no earlier than their delay, and timers with the same delay fire in the order they were scheduled (always so on iOS, not always on Android, see rule 3).

> [!NOTE]
> **Coming from Flutter or iOS:** the event loop rules here are almost exactly Dart's: `Promise.then` and `queueMicrotask` behave like `scheduleMicrotask` and `Future.value().then`, and `setTimeout(fn, 0)` behaves like `Future(() => ...)` or `Timer.run`. If you can solve Dart's print-order puzzles, the first section will feel familiar. The React section has no Flutter equivalent for batching and state snapshots, so slow down there.

## How it works under the hood

Eight rules solve almost every puzzle on this page.

**1. Synchronous code runs to completion.** Nothing interrupts a running function: no timer, no promise callback, no event handler, no React render. A `while` loop that takes 500 ms delays everything else by 500 ms.

**2. After each task, the microtask queue is drained completely.** Microtasks are promise reactions (`.then`, `.catch`, `.finally` callbacks), `await` continuations and `queueMicrotask` callbacks. Microtasks queued while draining are run in the same drain, before any timer or event. An endless chain of microtasks starves everything.

**3. Timers are tasks.** `setTimeout` and `setInterval` callbacks run as separate tasks, after the current task and its microtasks, in order of due time. Timers that are due together normally keep their scheduling order, but on Android three or more that are due in the same millisecond can swap places. The delay is a minimum.

**4. An `async` function runs synchronously until its first `await`.** Calling it executes its body immediately up to the first `await`, then returns a pending promise. The rest of the function runs later as a microtask, once the awaited value is ready.

**5. A promise executor runs synchronously; its reactions never do.** `new Promise((resolve) => { ... })` runs the executor immediately. `.then` callbacks always run asynchronously, as microtasks, even when the promise is already resolved.

**6. `setState` schedules, it does not assign.** The state variable in the current render is a constant snapshot. Updates in the same event (or the same task) are batched into one render, applied in call order; updater functions receive the result of the previous update.

**7. Render, then layout effects, then passive effects; children before parents.** React renders top-down (parent function before child function), then commits. Layout effects (`useLayoutEffect`) run synchronously after the commit, before the frame is shown; passive effects (`useEffect`) run after that. Within each kind, children run before parents, and on an update all cleanups of that kind run before any new setups. Pending passive effects are always flushed before React starts the next render.

**8. Another runtime means another thread and a copy.** Work scheduled to a worklet runtime runs on a different thread, later, with copies of the captured values. Only `run*Sync` APIs wait. Anything that comes back to the JS thread arrives as a new task, after the current task and its microtasks.

| Construct | When the callback runs |
| --- | --- |
| Code in the current function | Now, to completion |
| `new Promise(executor)` | Executor now; `.then` later as a microtask |
| `Promise.resolve().then(cb)`, `queueMicrotask(cb)` | After the current task, before any timer |
| Code after `await x` | As a microtask once `x` settles |
| `setTimeout(cb, 0)` | As a new task, after microtasks |
| `setState(...)` in a handler | A render after the handler (batched) |
| `useLayoutEffect` | Synchronously after commit, before paint |
| `useEffect` | After layout effects, before the next render at the latest |
| `scheduleOnUI(worklet)` | Later, on the UI thread, with copied captures |
| `scheduleOnRN(fn)` from a worklet | Later, as a new task on the JS thread |

> [!WARNING]
> Some orderings are not specified or differ between environments, and saying so is part of a good answer. The exact number of microtask hops when a promise is resolved with another promise or a thenable is defined by the specification, but engines used in React Native have historically differed (Hermes long shipped a JavaScript implementation of `Promise`). `setImmediate` is not a web standard and behaves differently in Node and React Native. Ordering between two threads is never deterministic unless one waits for the other. Never ship code whose correctness depends on any of these.

## Pitfalls and interview traps

> [!TRAP]
> **"`setTimeout(fn, 0)` runs immediately after the current line."** It runs after the current task finishes and after every microtask queued so far, including microtasks queued by those microtasks. "0" means "as soon as the event loop gets to it", which can be much later if the JS thread is busy.

> [!TRAP]
> **"An `async` function runs asynchronously from the start."** Its body runs synchronously until the first `await`. Logs and side effects before that `await` happen inside the caller's call, before the caller's next line.

> [!TRAP]
> **"After `setCount(count + 1)` the variable `count` is updated."** `count` is a constant for this render. Logging it after the call prints the old value, and a closure created in this render (a timeout, a promise callback) keeps seeing the old value forever.

> [!TRAP]
> **"`useEffect` runs before the screen updates."** Passive effects run after the commit, usually after the frame is shown, so state set in `useEffect` can flash. Measurements that position UI belong in `useLayoutEffect`, which runs before paint and makes the follow-up render synchronous.

> [!TRAP]
> **"`forEach` waits for the async callback."** `forEach` ignores returned promises. An `async` callback starts each iteration and moves on immediately; the code after `forEach` runs before any iteration finishes. Use `for...of` with `await` for sequence or `Promise.all` with `map` for concurrency.

> [!TRAP]
> **"`Promise.race` and `Promise.all` cancel the other promises."** They only decide when the combined promise settles. The other operations keep running, keep their side effects, and keep logging.

## Interview questions

### Q1. What is the difference between a task and a microtask, and why does it matter?

A task is a unit of work the event loop picks up: the initial script, a timer callback, a native event such as a touch, a message from native code. A microtask is a small follow-up that must run as soon as the current task finishes: promise reactions, `await` continuations and `queueMicrotask` callbacks. After every task the engine drains the whole microtask queue, including microtasks added during the drain, and only then picks the next task.

It matters for ordering (all promise callbacks from a task run before any timer) and for responsiveness: a long chain of microtasks behaves like one long task, so "yielding" with `await Promise.resolve()` does not let touches or rendering through. In React Native the rendering step, where committed updates are mounted, also happens between tasks, after microtasks, so microtask-heavy code delays the next frame too.

### Q2. Why does `setTimeout(fn, 0)` not run immediately?

Because it schedules a new task, and the event loop will not start a new task until the current one has finished and the microtask queue is empty. If the current task is a 300 ms render, the timer runs after 300 ms. If promise callbacks keep queuing more promise callbacks, the timer waits for all of them. And on the JS thread, timers also queue behind other tasks that were ready first, such as touch events and native callbacks. The delay argument is a lower bound, never a deadline.

### Q3. What happens, step by step, when an `async` function hits `await`?

The function has been running synchronously. At `await value`, the engine converts `value` to a promise, registers the rest of the function as a reaction on it, and returns from the function call: for the first `await`, that means the caller receives the function's pending promise and continues. The JS thread is free to run other code. When the awaited promise settles, a microtask is queued that resumes the function from that point with the result (or throws the rejection at the `await`). When the function finally returns, its promise resolves with the return value, which queues the caller's own reactions.

So `await` never blocks the thread; it splits the function into pieces that run as separate microtasks. That is also why state can change across an `await`: other code runs in between.

### Q4. How does React batch state updates in React 18 and 19?

React batches all updates that happen in the same event or the same task, wherever they come from: event handlers, timeouts, promise callbacks, native module callbacks. Calling `setA` and `setB` in a row produces one render, not two. Updates are queued and applied in call order during the next render; an updater function (`setCount(c => c + 1)`) receives the result of the previous queued update, while a value (`setCount(count + 1)`) uses the snapshot from the current render.

In a press handler, updates before and after an `await` produce separate renders, because React renders an urgent event's updates before the continuation runs. Outside such events (a timer, a socket message) React renders in a later task, so updates split only by an already resolved promise can still share one render. If you need to force a render synchronously, `flushSync` exists but is rarely the right answer. In React Native, `unstable_batchedUpdates` has been a no-op since 0.86 because automatic batching made it redundant.

### Q5. In what order do effects run on mount, and why are children first?

React renders parent then child (a parent must render to produce its children). Then it commits the whole tree and runs layout effects, then later passive effects. For each kind it walks the tree so that children's effects run before their parent's. The reason is that a parent's effect may rely on its children being fully set up: a parent measuring its children in `useLayoutEffect`, or a parent subscribing to something the children registered. On updates, React first runs all cleanups of a kind (children first), then all setups (children first), so no effect ever sees a mix of old and new setups.

### Q6. Why does Strict Mode run my effects twice, and what should I conclude from it?

In development, Strict Mode mounts a component, runs its effects, simulates an unmount by running the cleanups, then runs the effects again (in React Native this starts with what mounts after the app's first render). It does this to surface effects that do not clean up properly: a subscription that is added twice, a request that is not cancelled, a timer that leaks. If your app behaves differently with the double invocation, it will also misbehave when React reuses state in real scenarios, such as `<Activity>` hiding and showing a screen or Fast Refresh.

The conclusion is never "remove Strict Mode"; it is "make the effect symmetric": whatever setup does, cleanup undoes. It only happens in development, so it costs nothing in production.

### Q7. Why can a closure "see" an old value of state forever?

Each render is a function call that creates its own constants: the state values, the props, and every function defined in that render. A timeout callback, an interval, a promise continuation or a subscription handler created during render 1 closes over render 1's constants. It does not see render 2's values, because those are different variables in a different call. This is the stale closure problem.

Fixes depend on intent: use the updater form of `setState` when you only need the previous state; re-create the subscription when the values change by listing them as effect dependencies; read the latest value through `useEffectEvent` (React 19.2) when you must not re-subscribe; or keep a ref updated after each render for imperative code.

### Q8. Is the order of logs from two threads deterministic?

Only when one thread waits for the other. A worklet scheduled with `scheduleOnUI` runs on the main thread at some point after the call; whether its `console.log` appears before or after the next line on the JS thread depends on scheduling, load and device. What is deterministic is everything confined to one thread and anything with an explicit hand-off: `runOnUISync` returns only after the worklet finished, a callback scheduled back to the JS thread with `scheduleOnRN` runs only after the current JS task and its microtasks, and two jobs scheduled on the same runtime run in the order they were scheduled. In an interview, separating "guaranteed" from "typical" is the senior part of the answer.

### Q9. JavaScript is single-threaded. Why would you ever need a mutex?

Because "single-threaded" only rules out simultaneous execution, not interleaving across `await`. A function that reads a value from storage, awaits something, and writes back a modified value can interleave with another call of the same function: both read the old value, both write, and one update is lost. That is a read-modify-write race, exactly like two threads without a lock, except the "preemption points" are your `await`s.

A JavaScript mutex is a promise chain: each caller waits for the previous holder's promise before starting its critical section. It is cheap and never blocks the thread. The same reasoning gives you semaphores for concurrency limits and serial queues for ordering. The Swift comparison is actor reentrancy: actors protect against data races, not against interleaving at suspension points.

### Q10. How would you rate-limit calls to an API from the client?

Decide the policy first: a hard limit from the server (for example 10 requests per second), or a soft one to save battery and data. For a hard limit, a token bucket is the usual choice: the bucket holds up to N tokens, refills at a fixed rate, and each call takes a token or waits until one is available. It allows short bursts up to N while enforcing the average rate. For "do not call more often than every X ms" on a single stream of events, throttle; for "only the last one after a pause", debounce.

On the client, also honour the server's signals: back off on `429` responses using `Retry-After` and add jitter to retries so a thousand devices that failed at the same moment do not retry at the same moment. Client-side limiting is a courtesy and a cost control; the server must still enforce its own limits.

### Q11. Can a JavaScript mutex deadlock?

Yes. A non-reentrant promise-based mutex deadlocks if code holding it tries to acquire it again: the inner `acquire` waits for the outer holder to release, and the outer holder is waiting for the inner call to finish. Nothing blocks the thread, so the app does not freeze; the operation simply never completes, which is harder to notice. The same happens with two mutexes acquired in opposite orders by two flows. The fixes are the same as everywhere: do not call out to unknown code while holding a lock, keep critical sections small and synchronous where possible, acquire multiple locks in a fixed global order, and add timeouts with logging to lock acquisition in debug builds.

### Q12. Senior: how do you test concurrency bugs like these reliably?

I make time and ordering explicit. Jest fake timers (`jest.useFakeTimers()`, `advanceTimersByTimeAsync`) let me control when timeouts fire, and with the async variants pending microtasks are flushed between timer steps. I replace network calls with deferred promises that the test resolves manually, so I can deliver responses in any order I choose, for example "resolve the second request first", which is exactly the race users hit on real networks. For React, React Native Testing Library's `act` and `waitFor` let me assert on what the user sees after each step.

Then I test the adversarial orders deliberately: response B before A, failure of the first of two concurrent mutations, unmount while in flight, app backgrounded mid-request. Property-style tests that shuffle completion order catch more than hand-written cases. Flaky timing-based tests (`sleep(100)` and hope) are the thing to remove: they hide exactly the bugs they were meant to catch.

### Q13. What does "yield to the event loop" mean, and which APIs actually yield in React Native?

Yielding means ending the current task so the event loop can run other tasks (touches, timers, native callbacks) and the rendering step before your work continues. Only scheduling a new task does that: `setTimeout(fn, 0)`, `requestIdleCallback`, a message from native code. (On iOS, timers get their turn only when no other task is waiting, so a chain of `requestIdleCallback` steps lets touches through but no timers.) Awaiting a resolved promise or calling `queueMicrotask` does not yield, because the microtask queue is drained before the event loop moves on, and in bridgeless React Native `setImmediate` is built on microtasks too, so it does not yield either.

React yields on your behalf during concurrent rendering (transitions, deferred values): it renders component by component, checks in between whether another task is waiting, lets it run and continues later. That only works between components. A single slow function never yields unless you split it yourself.

### Q14. Why might a child's render log disappear after enabling the React Compiler?

Because the compiler memoises automatically. React Compiler 1.0 analyses components and hooks and caches JSX elements and computed values based on the inputs they depend on. If a parent re-renders but the props it passes to a child are unchanged, the compiled parent reuses the same child element, and React skips rendering the child, exactly as if you had wrapped it in `memo` and stabilised every callback with `useCallback`.

So render-order puzzles that assume "a parent render always re-renders its children" describe uncompiled code. Effects are not changed by the compiler: their order and timing rules stay the same, and an effect whose dependencies did not change still does not re-run. In an interview I would state the assumption: "without the compiler, the child re-renders; with it, it does not unless its props changed".

### Q15. Senior: when do you reach for a lock in JavaScript, and when do you redesign the data flow instead?

A lock is the right tool when there is a genuine shared resource with a read-modify-write cycle that cannot be made atomic elsewhere: a JSON blob in key-value storage, a token pair that must be rotated once, a native SDK that is not safe to call concurrently. It is cheap, local and easy to test.

More often, the need for a lock is a sign that the state is in the wrong place. If the data lives in SQLite, a transaction or an atomic `UPDATE ... SET count = count + 1` makes the operation atomic where the data lives, and works across runtimes and background processes, which a JavaScript mutex cannot. If several screens update the same entity, a single owner (a store with actions, a serial outbox) removes the concurrent writers entirely. If two requests race, latest-only cancellation removes the second writer. I would choose the redesign when the lock would be shared across features, held across network calls, or needed from more than one runtime, because those locks become the next deadlock and the next performance bottleneck.

## Problem solving

### Promises, microtasks and timers

### Problem 1: The basic three queues

```typescript
console.log('1');
setTimeout(() => console.log('2'), 0);
Promise.resolve().then(() => console.log('3'));
queueMicrotask(() => console.log('4'));
console.log('5');
```

#### Solution

```text
1
5
3
4
2
```

`1` and `5` are synchronous. The promise reaction and the `queueMicrotask` callback are microtasks, queued in that order, and run as soon as the script task ends. The timer is a new task and runs last, even with a 0 ms delay.

### Problem 2: The executor is synchronous

```typescript
console.log('A');
const p = new Promise<string>((resolve) => {
  console.log('B');
  resolve('C');
  console.log('D');
});
p.then((value) => console.log(value));
console.log('E');
```

#### Solution

```text
A
B
D
E
C
```

The executor runs immediately inside the `Promise` constructor, so `B` and `D` print during construction. Calling `resolve` does not stop the executor; it only settles the promise. `.then` on an already resolved promise still queues its callback as a microtask, so `C` prints after the synchronous `E`.

### Problem 3: Microtasks queued by microtasks

```typescript
setTimeout(() => console.log('timeout'), 0);

let n = 0;
function spin() {
  if (n++ < 3) {
    console.log('micro', n);
    queueMicrotask(spin);
  }
}
queueMicrotask(spin);
```

#### Solution

```text
micro 1
micro 2
micro 3
timeout
```

Each `spin` queues another microtask while the queue is being drained, and the drain continues until the queue is empty. Only then does the event loop take the timer task. If the condition were missing, the chain would never end and the timer, every touch and every frame would starve: the app freezes without a long synchronous loop in sight. `n++` returns the old value, so the check uses 0, 1, 2, 3 while the logs show the incremented values.

### Problem 4: Promises inside timers

```typescript
setTimeout(() => {
  console.log('t1');
  Promise.resolve().then(() => console.log('p-in-t1'));
}, 0);
setTimeout(() => console.log('t2'), 0);
Promise.resolve().then(() => {
  console.log('p1');
  setTimeout(() => console.log('t3'), 0);
});
```

#### Solution

```text
p1
t1
p-in-t1
t2
t3
```

After the script, the microtask queue runs `p1`, which schedules `t3` behind the two existing timers. Then the event loop runs `t1` as a task. Its microtask, `p-in-t1`, runs as soon as `t1` finishes, before the next task `t2`. That is the key rule: microtasks run after **every** task, not once per "round". `t3` was scheduled last and runs last. (That is the order iOS prints. In an Android release build `t3` almost always overtakes `t2`, because the native timer queue does not keep the order of timers due in the same millisecond.)

### Problem 5: The classic `async` ordering question

```typescript
async function first() {
  console.log('first start');
  await second();
  console.log('first end');
}
async function second() {
  console.log('second');
}

console.log('script start');
setTimeout(() => console.log('timeout'), 0);
first();
new Promise<void>((resolve) => {
  console.log('promise executor');
  resolve();
}).then(() => console.log('then'));
console.log('script end');
```

#### Solution

```text
script start
first start
second
promise executor
script end
first end
then
timeout
```

`first()` runs synchronously until its `await`, and `second()` runs fully (it has no `await`), so `first start` and `second` print inside the `first()` call. The `await` registers the rest of `first` as a reaction on `second()`'s already resolved promise, which queues a microtask. The promise executor runs synchronously, and its `.then` queues a second microtask. After `script end`, microtasks run in queue order (`first end`, then `then`), and the timer runs last.

### Problem 6: Sequential versus concurrent awaits

```typescript
const wait = (ms: number, v: string) =>
  new Promise<string>((resolve) =>
    setTimeout(() => {
      console.log('done', v);
      resolve(v);
    }, ms),
  );

async function sequential() {
  const a = await wait(30, 'a');
  const b = await wait(10, 'b');
  console.log('seq', a, b);
}

async function concurrent() {
  const [a, b] = await Promise.all([wait(30, 'A'), wait(10, 'B')]);
  console.log('all', a, b);
}

sequential();
concurrent();
```

#### Solution

```text
done B     (about 10 ms)
done a     (about 30 ms)
done A     (about 30 ms)
all A B
done b     (about 40 ms)
seq a b
```

`sequential` starts `a`, and only starts `b` after `a` finishes, so it takes about 40 ms. `concurrent` starts both timers immediately, so it finishes at about 30 ms. At 0 ms three timers exist: `a` (30), `A` (30) and `B` (10). `B` fires first. `a` and `A` are due at the same time, and `a` was scheduled first, so `done a` prints first; its microtask starts `b`. Then `done A`, after which `Promise.all` resolves and `all A B` prints. `b` fires at about 40 ms.

The production lesson: independent requests in a screen loader should be started together and awaited together; awaiting them one by one adds their latencies.

### Problem 7: Forgetting to await

```typescript
async function fail(): Promise<void> {
  throw new Error('boom');
}

async function run() {
  try {
    fail();                      // no await
    console.log('after call');
  } catch (e) {
    console.log('caught', (e as Error).message);
  }
}

run().then(() => console.log('run resolved'));
```

#### Solution

```text
after call
run resolved
```

and then an **unhandled promise rejection** for `boom`, shown by LogBox in development. In a release build it is silent unless your crash reporter (or your own code) installed a rejection tracker.

An `async` function never throws synchronously: `throw` inside it rejects the returned promise. Without `await`, nothing observes that promise, so the `try/catch` has nothing to catch, `run` completes normally, and the rejection surfaces as unhandled. Adding `await` makes the rejection throw at the `await` inside the `try`, printing `caught boom` and then `run resolved`. The `@typescript-eslint/no-floating-promises` lint rule catches this whole class of bug.

### Problem 8: `forEach` with an async callback

```typescript
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ids = [3, 1, 2];

async function main() {
  ids.forEach(async (id) => {
    await sleep(id * 10);
    console.log('id', id);
  });
  console.log('done');
}
main();
```

#### Solution

```text
done
id 1
id 2
id 3
```

`forEach` calls the callback three times and ignores the promises it returns. Each callback runs until its `await` and returns, so `forEach` finishes immediately and `done` prints first. The sleeps then complete in order of duration: 10, 20, 30 ms.

With `for (const id of ids) { await sleep(id * 10); console.log('id', id); }` the output is `id 3`, `id 1`, `id 2`, `done`: sequential, in array order, taking 60 ms. With `await Promise.all(ids.map(async (id) => ...))` it is `id 1`, `id 2`, `id 3`, `done`: concurrent, finishing at 30 ms, with `done` correctly last.

### Problem 9: The loser of a race keeps running

```typescript
const settleAfter = (ms: number, v: string) =>
  new Promise<string>((resolve) =>
    setTimeout(() => {
      console.log('settled', v);
      resolve(v);
    }, ms),
  );

Promise.race([settleAfter(20, 'slow'), settleAfter(10, 'fast')]).then((v) =>
  console.log('winner', v),
);
```

#### Solution

```text
settled fast
winner fast
settled slow
```

`Promise.race` settles with the first promise to settle, but it cannot stop the others: promises have no cancellation. The slow operation completes and runs its side effects anyway. If `settleAfter` were a network request used as a timeout race, the request would still download and be parsed. Use an `AbortController` to actually stop the losing work.

### Problem 10: `Promise.all` fails fast but does not stop the others

```typescript
Promise.all([
  settleAfter(10, 'a'),
  Promise.reject(new Error('x')),
  settleAfter(5, 'b'),
])
  .then((values) => console.log('values', values))
  .catch((e: Error) => console.log('caught', e.message));
```

(Uses `settleAfter` from Problem 9.)

#### Solution

```text
caught x
settled b
settled a
```

The second element is already rejected, so `Promise.all` rejects during the microtask phase right after the script, before any timer fires. The two timers are unaffected and settle later; their results are discarded. If you need every outcome (for example, "upload ten photos and report which failed"), use `Promise.allSettled`.

### Problem 11: `setImmediate` in React Native

```typescript
setTimeout(() => console.log('timeout'), 0);
setImmediate(() => console.log('immediate'));
Promise.resolve().then(() => console.log('promise'));
console.log('sync');
```

#### Solution

In a React Native 0.89 app (bridgeless mode) this typically prints:

```text
sync
immediate
promise
timeout
```

In bridgeless mode React Native implements `setImmediate` as a thin shim on top of the microtask queue, so the immediate callback is a microtask queued before the promise reaction and runs before it, and both run before the timer. In Node.js the same code prints `sync`, `promise`, and then `timeout` and `immediate` in an order that depends on timing, because Node runs immediates in a separate phase of its own loop. Browsers have no `setImmediate` at all.

The interview point is not the exact output; it is knowing that `setImmediate` is an environment-specific API whose semantics changed with the New Architecture, that it does not yield to rendering in React Native, and that portable code should use `queueMicrotask` when it means "after this task" and `setTimeout` when it means "as a new task". The event loop mechanics are covered in "Bridgeless Mode and the Event Loop".

### Problem 12: Closures in loops with timers

```typescript
for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log('var', i), 0);
}
for (let j = 0; j < 3; j++) {
  setTimeout(() => console.log('let', j), 0);
}
```

#### Solution

```text
var 3
var 3
var 3
let 0
let 1
let 2
```

`var` creates one function-scoped variable shared by every iteration; by the time the timers run, the loop has finished and `i` is 3. `let` creates a fresh binding per iteration, so each closure captures its own `j`. (On Android the timers can fire in a different order when they are due in the same millisecond, see rule 3; what each one prints stays the same.) The same mechanism produces stale state in React: closures capture the variables of the render that created them.

### Problem 13: A long task delays everything

```typescript
const start = Date.now();
setTimeout(() => console.log('timer after', Date.now() - start, 'ms'), 10);
Promise.resolve().then(() => {
  const busyUntil = Date.now() + 200;
  while (Date.now() < busyUntil) {}   // CPU work inside a microtask
  console.log('microtask done');
});
```

#### Solution

```text
microtask done
timer after 200 ms   (approximately, never less)
```

The microtask runs right after the script and blocks the JS thread for 200 ms. The timer became due after 10 ms but cannot run until the microtask finishes, so it fires at about 200 ms. Putting work in a promise callback does not move it off the thread or make it "lighter"; it only changes when it starts. Every touch, frame callback and React update in the app waited too.

### React state and batching

### Problem 14: Setting state three times with a value

```tsx
function Counter() {
  const [n, setN] = useState(0);
  console.log('render', n);

  const onPress = () => {
    setN(n + 1);
    setN(n + 1);
    setN(n + 1);
    console.log('after', n);
  };

  return <Button title={`${n}`} onPress={onPress} />;
}
```

What prints on mount and after one press?

#### Solution

```text
render 0
after 0
render 1
```

`n` is 0 for the whole render, so each call queues "set to 1". The three updates are batched into one render, which applies them in order and ends at 1. The log inside the handler shows the snapshot, 0, because `setN` does not change the local constant.

### Problem 15: Updater functions

Same component, but the handler is:

```tsx
const onPress = () => {
  setN((c) => c + 1);
  setN((c) => c + 1);
  setN((c) => c + 1);
};
```

#### Solution

```text
render 0
render 3
```

Each updater receives the result of the previous queued update: 0 to 1, 1 to 2, 2 to 3. Still one render, because the updates are batched. Use the updater form whenever the next state depends on the previous one, especially in callbacks that may run after other updates.

### Problem 16: Mixing values and updaters

```tsx
const onPress = () => {
  setN(n + 5);          // n is 0 in this render
  setN((c) => c + 1);
  setN(42);
  setN((c) => c * 2);
};
```

What is the next rendered value?

#### Solution

`84`, in one render. React processes the queue in order: "replace with 5" gives 5, "add 1" gives 6, "replace with 42" gives 42, "double" gives 84. A value replaces whatever came before; an updater builds on it.

### Problem 17: Batching across `await`

```tsx
function Pair() {
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  console.log('render', a, b);

  const onPress = async () => {
    setA(1);
    setB(1);
    await Promise.resolve();
    setA(2);
    setB(2);
  };

  return <Button title="Go" onPress={onPress} />;
}
```

What prints after one press?

#### Solution

```text
render 1 1
render 2 2
```

The first two updates happen in the press handler and are batched into one render. The handler then reaches `await` and returns. React renders `1 1` before the continuation runs, because its render work for the event was scheduled first. The two updates after `await` run in a later microtask and are batched with each other into a second render. Since React 18 there is never a render where only one of `a` or `b` changed here, which was possible with the legacy behaviour where updates outside React event handlers were not batched.

### Problem 18: A timeout sees the old value

```tsx
function Likes() {
  const [count, setCount] = useState(0);

  const onPress = () => {
    setCount(count + 1);
    setTimeout(() => console.log('timeout sees', count), 1000);
  };

  return <Button title={`Likes: ${count}`} onPress={onPress} />;
}
```

The user presses twice, one second apart. What does the screen show and what is logged?

#### Solution

The screen shows `Likes: 1` after the first press and `Likes: 2` after the second. The logs are `timeout sees 0` and then `timeout sees 1`. Each timeout closes over the `count` of the render in which the press happened, not the value at the time the timeout fires. If the code needs the latest value, read it from a ref updated after render or, for effects, through `useEffectEvent`. If it only needs to compute the next state, use the updater form.

### Problem 19: The interval that stops at 1

```tsx
function Ticker() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setCount(count + 1), 1000);
    return () => clearInterval(id);
  }, []);

  return <Text>{count}</Text>;
}
```

#### Solution

The screen shows `0`, then `1` after a second, and stays at `1` forever. The effect runs once, and its interval callback captured `count` from the first render, where it is 0. Every tick sets the state to `0 + 1`; after the first, React sees the same value and bails out. Fix: `setCount((c) => c + 1)`, which does not need `count` at all. Adding `count` to the dependencies also works but tears down and recreates the interval every second, which drifts.

### Problem 20: Mutating state in place

```tsx
function Profile() {
  const [user, setUser] = useState({ name: 'Ann' });
  const [, setTick] = useState(0);

  const rename = () => {
    user.name = 'Bo';
    setUser(user);
  };

  return (
    <View>
      <Text>{user.name}</Text>
      <Button title="Rename" onPress={rename} />
      <Button title="Tick" onPress={() => setTick((t) => t + 1)} />
    </View>
  );
}
```

The user presses "Rename", then "Tick". What does the text show after each press?

#### Solution

After "Rename" it still shows `Ann`: `setUser` received the same object reference, React compares with `Object.is`, sees no change and skips the render. After "Tick", an unrelated update re-renders the component, and it reads the mutated object, so `Bo` appears "randomly". This is why mutation bugs look like flakiness: the UI updates whenever something else happens to render. Always create a new object: `setUser((u) => ({ ...u, name: 'Bo' }))`.

### Render and effect order

### Problem 21: Mount order across parent and child

```tsx
function Child() {
  console.log('render child');
  useLayoutEffect(() => console.log('layout child'));
  useEffect(() => console.log('effect child'));
  return null;
}

function Parent() {
  console.log('render parent');
  useLayoutEffect(() => console.log('layout parent'));
  useEffect(() => console.log('effect parent'));
  return <Child />;
}
```

#### Solution

```text
render parent
render child
layout child
layout parent
effect child
effect parent
```

Rendering is top-down because the parent's function produces the child element. After the commit, layout effects run children first, then passive effects run children first. Layout effects always run before any passive effect of the same commit.

### Problem 22: Update order with cleanups

The `Parent` from Problem 21 re-renders (for example, its own state changes) and both effects in both components have cleanups that log `cleanup ...`. Neither effect has a dependency array. What prints?

#### Solution

```text
render parent
render child
cleanup layout child
cleanup layout parent
layout child
layout parent
cleanup effect child
cleanup effect parent
effect child
effect parent
```

Without a dependency array, every effect re-runs after every render, so each runs its previous cleanup first. React runs all cleanups of one kind before any setup of that kind, so no new setup ever coexists with an old one that has not been cleaned up. Within each group, children come before parents.

### Problem 23: State set in a layout effect

```tsx
function Tooltip() {
  const [width, setWidth] = useState(0);
  console.log('render', width);

  useLayoutEffect(() => {
    console.log('layout');
    setWidth(100);              // pretend we measured something
  }, []);

  useEffect(() => {
    console.log('effect', width);
  }, [width]);

  return <View style={{ width }} />;
}
```

#### Solution

```text
render 0
layout
effect 0
render 100
effect 100
```

The update from the layout effect is processed synchronously, before the frame is shown, so the user never sees width 0. Before React starts that synchronous re-render, it flushes the pending passive effects of the first commit, which is why `effect 0` appears before `render 100`. The layout effect has an empty dependency array, so it does not run again; the passive effect depends on `width`, so it runs again with 100.

### Problem 24: State set in a passive effect

The same component, but the measurement uses `useEffect` instead of `useLayoutEffect`:

```tsx
useEffect(() => {
  console.log('measure');
  setWidth(100);
}, []);
```

What prints, and what does the user see?

#### Solution

```text
render 0
measure
effect 0
render 100
effect 100
```

(The two effects run in declaration order; `measure` was declared first here.) The log order looks similar, but the timing is different: passive effects run after the commit, usually after the frame with width 0 has been shown, so the user can see a one-frame flash at the wrong size. That flash is the whole reason `useLayoutEffect` exists: measure and correct before paint. In React Native the New Architecture makes this reliable, because layout is synchronous and `useLayoutEffect` updates are applied before the native views are shown.

### Problem 25: Strict Mode in development

```tsx
function Chat({ roomId }: { roomId: string }) {
  useEffect(() => {
    console.log('connect', roomId);
    return () => console.log('disconnect', roomId);
  }, [roomId]);
  return null;
}

// <StrictMode><Chat roomId="general" /></StrictMode>
```

What prints on mount in a development build, and in a release build?

#### Solution

Development:

```text
connect general
disconnect general
connect general
```

Release:

```text
connect general
```

Strict Mode simulates an unmount and remount right after the first mount, in development only, to prove the cleanup undoes the setup. If your effect opened a socket without closing it, development would show two open connections, a bug that release builds would show later in subtler ways (Fast Refresh, `<Activity>` hiding and showing a screen).

### Problem 26: Changing a key

```tsx
function Profile({ userId }: { userId: string }) {
  const [draft, setDraft] = useState('');
  console.log('render', userId, JSON.stringify(draft));
  useEffect(() => {
    console.log('effect', userId);
    return () => console.log('cleanup', userId);
  }, [userId]);
  return <TextInput value={draft} onChangeText={setDraft} />;
}

// Parent renders <Profile key={userId} userId={userId} />
```

The user types "hi" while viewing `u1`, then the parent switches to `u2`. What prints at the switch, and what is in the input?

#### Solution

```text
render u2 ""
cleanup u1
effect u2
```

A different `key` means a different component instance: React unmounts the `u1` instance (its state, including the "hi" draft, is discarded and its effect cleaned up) and mounts a fresh `u2` instance with initial state. The input is empty. Without the `key`, the same instance would be reused, the draft "hi" would survive into the other user's profile, and the effect would clean up and re-run because `userId` changed. Using `key` to reset state on identity change is often cleaner than an effect that resets state.

### Problem 27: What a transition renders first

```tsx
function Tabs() {
  const [tab, setTab] = useState('home');
  const [isPending, startTransition] = useTransition();
  console.log('render', tab, isPending);

  return (
    <Button
      title="Go to feed"
      onPress={() => startTransition(() => setTab('feed'))}
    />
  );
}
```

#### Solution

On mount, then one press:

```text
render home false
render home true
render feed false
```

A transition is rendered at lower priority. React first does an urgent render with the old state and `isPending` set to `true`, so you can show a spinner or dim the old tab immediately. Then it renders the transition: `tab` is `feed` and `isPending` is back to `false`, committed together. If the user pressed another tab while the transition was rendering, React could abandon the in-progress render and start the newer one.

### Problem 28: `useDeferredValue` renders twice

```tsx
function Search() {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  console.log('render', JSON.stringify(query), JSON.stringify(deferredQuery));
  return (
    <>
      <TextInput value={query} onChangeText={setQuery} />
      <Results query={deferredQuery} />
    </>
  );
}
```

The user types `r`. What prints?

#### Solution

```text
render "r" ""
render "r" "r"
```

The urgent render updates the input immediately with the old deferred value, so a memoised `Results` (wrapped in `memo`) does not re-render and the keystroke is not blocked by it. Then React renders again in the background with the deferred value caught up. If the user types another letter before that background render finishes, React abandons it and starts over with the newer value. It improves responsiveness only if `Results` is memoised; otherwise the expensive child renders in both passes.

### Worklets and threads

### Problem 29: Calling back to React from the UI runtime

```tsx
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

const log = (message: string) => console.log(message);

scheduleOnUI(() => {
  'worklet';
  scheduleOnRN(log, 'from UI');
});
console.log('after schedule');
Promise.resolve().then(() => console.log('microtask'));
```

#### Solution

```text
after schedule
microtask
from UI
```

This order is guaranteed. `scheduleOnUI` returns immediately, so `after schedule` prints synchronously. The microtask runs as soon as the current task ends. `from UI` requires the main thread to run the worklet and then schedule `log` back onto the JS thread, where it can only run as part of a later task, never in the middle of the current task or its microtask drain. `log` works because it is defined on the RN runtime; a function defined inside the worklet could not be scheduled back.

### Problem 30: A synchronous cross-thread call

```typescript
import { runOnUISync } from 'react-native-worklets';

console.log('before');
const answer = runOnUISync(() => {
  'worklet';
  return 6 * 7;
});
console.log('answer', answer);
```

#### Solution

```text
before
answer 42
```

`runOnUISync` blocks the JS thread until the worklet has run on the UI runtime and returned, so it reads like ordinary synchronous code. The cost is the wait: if the UI runtime is busy with another worklet, the JS thread stalls for that long, and if that worklet is synchronously waiting for the JS thread at the same moment, both deadlock. Use it for trivial reads; prefer `runOnUIAsync` for anything else.

### Problem 31: Ordering within and across worker runtimes

```typescript
import { createWorkletRuntime, scheduleOnRuntime } from 'react-native-worklets';

const r1 = createWorkletRuntime({ name: 'r1' });
const r2 = createWorkletRuntime({ name: 'r2' });

function work(label: string) {
  'worklet';
  console.log('work', label);
}

scheduleOnRuntime(r1, work, 'a');
scheduleOnRuntime(r1, work, 'b');
scheduleOnRuntime(r2, work, 'c');
console.log('scheduled');
```

What is guaranteed about the output?

#### Solution

Guaranteed: `work a` appears before `work b`, because jobs on one runtime are queued and run in the order they were added, like a serial `DispatchQueue`. Everything else is a cross-thread race: `scheduled` usually prints first because scheduling is cheap, but the worker threads may already be running; `work c` runs on a different thread and can appear anywhere relative to `a` and `b`. If `c` must happen after `b`, either put both on the same runtime or have the `b` job schedule `c` itself, which creates the happens-before relationship explicitly.

### Problem 32: The captured array

```typescript
import { createWorkletRuntime, runOnRuntimeAsync } from 'react-native-worklets';

const runtime = createWorkletRuntime({ name: 'stats' });
const samples = [1, 2, 3];

async function main() {
  const pending = runOnRuntimeAsync(runtime, (values: number[]) => {
    'worklet';
    values.push(100);
    return values.length;
  }, samples);
  samples.push(4);
  console.log('length in worker', await pending);
  console.log('length on JS', samples.length);
}
main();
```

What does it print in a release build, and why does it fail in development?

#### Solution

```text
length in worker 4
length on JS 4
```

That is the release build. In development `samples.push(4)` throws a `TypeError`: Worklets makes every object you pass non-extensible on the JS side, precisely to expose code that mutates data after handing it over. Pass a copy (`[...samples]`) if you need to keep mutating the original.

The argument is serialised and copied into the worker runtime when `runOnRuntimeAsync` is called, so the worker receives `[1, 2, 3]` and pushes onto its own copy, giving 4. The JS thread's `samples.push(4)` happens after the copy was taken and affects only the JS array, which also ends at length 4. The two 4s are a coincidence; they describe two different arrays, `[1, 2, 3, 100]` in the worker and `[1, 2, 3, 4]` on the JS thread. Workers never share plain objects with the JS thread.

### Patterns you build by hand

### Problem 33: A mutex for read-modify-write across `await`

This function appends an event to a persisted list. When two events are logged at nearly the same time, one is sometimes lost. Explain why and fix it with a reusable mutex.

```typescript
async function appendEvent(event: AuditEvent) {
  const raw = await storage.getItem('audit');
  const events: AuditEvent[] = raw ? JSON.parse(raw) : [];
  events.push(event);
  await storage.setItem('audit', JSON.stringify(events));
}
```

#### Solution

Two calls interleave at the `await`s: both read the same old list, both push their own event, and the second `setItem` overwrites the first. One update is lost even though no two lines ever ran at the same time. The critical section is the whole read-modify-write, so it must not interleave with another one.

```typescript
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  /** Runs `task` when all previously queued tasks have finished. Not reentrant. */
  runExclusive<T>(task: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(() => task());
    // The next caller waits for this task to settle, success or failure.
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

const auditLock = new Mutex();

export function appendEvent(event: AuditEvent) {
  return auditLock.runExclusive(async () => {
    const raw = await storage.getItem('audit');
    const events: AuditEvent[] = raw ? JSON.parse(raw) : [];
    events.push(event);
    await storage.setItem('audit', JSON.stringify(events));
  });
}
```

The mutex never blocks the thread; it chains promises so critical sections run one after another, in call order. Two cautions: it is not reentrant (calling `auditLock.runExclusive` from inside a task on the same lock never completes, the JavaScript version of `dispatch_sync` onto the current serial queue), and it only protects callers in this runtime: a background task running in another runtime or process needs a native-level guarantee, such as a SQLite transaction. For this specific case, an append-only table in SQLite is better than rewriting a JSON blob.

### Problem 34: A semaphore to limit concurrency

Upload 200 photos, at most 4 at a time, collecting every result (success or failure) in input order.

#### Solution

```typescript
export class Semaphore {
  private waiters: Array<() => void> = [];
  private available: number;

  constructor(permits: number) {
    this.available = permits;
  }

  async acquire(): Promise<() => void> {
    if (this.available > 0) {
      this.available -= 1;
    } else {
      // Wait until a releaser hands its permit directly to us.
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;            // releasing twice would create permits
      released = true;
      const next = this.waiters.shift();
      if (next) next();                // hand the permit over, FIFO
      else this.available += 1;
    };
  }
}

export async function uploadAll(photos: Photo[], upload: (p: Photo) => Promise<string>) {
  const semaphore = new Semaphore(4);

  return Promise.allSettled(
    photos.map(async (photo) => {
      const release = await semaphore.acquire();
      try {
        return await upload(photo);
      } finally {
        release();                     // always release, even on failure
      }
    }),
  );
}
```

All 200 tasks are created at once but only 4 hold permits; the rest wait in FIFO order. `Promise.allSettled` keeps results in input order and reports failures without stopping the others. Handing the permit directly to the next waiter (instead of incrementing and letting everyone race) keeps the order fair. On mobile, pick the limit from measurements: higher concurrency on a weak connection makes every upload slower and increases the chance of timeouts.

### Problem 35: A token bucket rate limiter

A partner API allows 5 requests per second with bursts up to 10. Write a limiter that makes callers wait for a token, supports cancellation, and does not busy-wait.

#### Solution

```typescript
export class TokenBucket {
  private tokens: number;
  private lastRefill = performance.now();
  private queue: Array<{ resolve: () => void; signal?: AbortSignal }> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private capacity: number, private refillPerSecond: number) {
    this.tokens = capacity;
  }

  private refill() {
    const now = performance.now();
    const elapsedSeconds = (now - this.lastRefill) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.refillPerSecond);
    this.lastRefill = now;
  }

  private drain = () => {
    this.timer = null;
    this.refill();
    while (this.queue.length > 0 && this.tokens >= 1) {
      const waiter = this.queue.shift()!;
      if (waiter.signal?.aborted) continue;     // skip cancelled waiters without using a token
      this.tokens -= 1;
      waiter.resolve();
    }
    if (this.queue.length > 0) {
      // Sleep exactly until the next token is due, no polling.
      const msUntilToken = ((1 - this.tokens) / this.refillPerSecond) * 1000;
      this.timer = setTimeout(this.drain, Math.max(0, msUntilToken));
    }
  };

  take(signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push({
        resolve: () => {
          signal?.removeEventListener('abort', onAbort); // a long-lived signal must not collect listeners
          resolve();
        },
        signal,
      });
      if (this.timer === null) this.drain();
    });
  }
}

const partnerLimit = new TokenBucket(10, 5);

export async function callPartner(path: string, signal?: AbortSignal) {
  await partnerLimit.take(signal);                // waits for a token, FIFO
  return fetch(`https://partner.example.com${path}`, { signal });
}
```

The bucket starts full, so up to 10 calls go out immediately, and after that one call every 200 ms. Waiters are served in order, a single timer wakes up exactly when the next token is due, and an aborted waiter is skipped without consuming a token. In production, also respect `429` responses and `Retry-After`, since the server's view of the rate (shared across all of a user's devices, for example) is what actually counts.

### Problem 36: A serial job queue with error isolation and draining

Write a `SerialQueue` that runs async jobs one at a time in order, returns each job's own result to its caller, keeps going after a job fails, and exposes `onIdle()` that resolves when the queue is empty (useful before the app goes to the background). Then say what it prints for this usage.

```typescript
const queue = new SerialQueue();
const job = (label: string, ms: number, fail = false) => () =>
  new Promise<string>((resolve, reject) =>
    setTimeout(() => (fail ? reject(new Error(label)) : resolve(label)), ms),
  );

queue.add(job('A', 30)).then((v) => console.log('done', v));
queue.add(job('B', 10, true)).catch((e: Error) => console.log('failed', e.message));
queue.add(job('C', 5)).then((v) => console.log('done', v));
queue.onIdle().then(() => console.log('idle'));
```

#### Solution

```typescript
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private idleWaiters: Array<() => void> = [];

  add<T>(job: () => Promise<T>): Promise<T> {
    this.pending += 1;
    const run = this.tail.then(job);               // start after the previous job settles
    this.tail = run.catch(() => undefined);        // a failure must not stop the chain
    return run.finally(() => {
      this.pending -= 1;
      if (this.pending === 0) {
        const waiters = this.idleWaiters;
        this.idleWaiters = [];
        waiters.forEach((resolve) => resolve());
      }
    });
  }

  onIdle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }
}
```

Output:

```text
done A      (about 30 ms)
failed B    (about 40 ms)
idle        (about 45 ms)
done C
```

Jobs run strictly in order even though B and C are faster than A, because each starts only when the previous one settles. B's failure is delivered to B's caller only; storing `run.catch(...)` as the tail lets C start anyway.

The surprise is `idle` before `done C`. When C's job settles, the `finally` callback runs first: it drops `pending` to zero and resolves the idle waiter, which queues the `idle` reaction immediately. The promise returned by `finally` (the one C's caller attached `.then` to) only settles after that callback has returned, so `done C` is queued later. Whether that matters depends on the contract you want. If `onIdle()` must mean "every caller has also seen its result", defer the idle notification by a task (`setTimeout(notifyIdle, 0)`) or resolve the waiters from a reaction attached after the caller's. Puzzles like this are why a queue's documentation should state its ordering guarantees explicitly.

Note also that `add` never runs a job synchronously: the job starts in a microtask after the previous job settles, which keeps `add` cheap and its behaviour the same whether or not the queue was empty.

## Recap

- **Sync first, then all microtasks, then the next task.** Microtasks queued during the drain run in the same drain; timers wait for all of them.
- An **`async` function runs synchronously until its first `await`**; a promise **executor** runs synchronously; **`.then` callbacks never** do.
- **Timers** are new tasks; the delay is a minimum, and same-delay timers normally fire in scheduling order (on Android three or more can swap places). A long task or microtask delays all of them.
- `forEach` ignores promises; `Promise.race` and `Promise.all` do not cancel the losers; forgetting `await` turns a thrown error into an unhandled rejection.
- `setImmediate` is environment-specific (a microtask-based shim in bridgeless React Native); exact thenable-adoption tick counts are not something to rely on.
- **`setState` schedules**: state is a per-render snapshot, updates are batched per event or task and applied in order, updaters build on the previous update, and closures keep the values of their render.
- **Render top-down; effects bottom-up**: layout effects before passive effects, all cleanups before all setups, pending passive effects flushed before the next render; Strict Mode double-invokes effects in development.
- Transitions render urgently with `isPending` first, then the transition; `useDeferredValue` renders with the old value first.
- **Cross-thread order** is only guaranteed by explicit waiting or by queuing on the same runtime; worklet arguments and captures are copies.
- Hand-written primitives are promise chains: a **mutex** for read-modify-write across `await`, a **semaphore** for concurrency limits, a **serial queue** for ordering, a **token bucket** for rate limits. None of them block the thread, and none of them protect state across runtimes or processes.
