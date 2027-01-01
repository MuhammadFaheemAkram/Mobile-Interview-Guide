---
title: Output Prediction Puzzles
summary: Fifty-four "what does this print" puzzles on the event loop, promises and async/await, closures, hoisting, this, coercion and React render and effect order, each with the output checked and the rule that explains it.
level: advanced
tags: [javascript, puzzles, event-loop, promises, async-await, closures, hoisting, this, coercion, react, hooks]
checked: 2026-12-23
---

## Overview

Output prediction is the fastest way for an interviewer to find out whether you know how JavaScript and React actually run, or only how to use them. You get ten lines of code and one question: what prints, and in what order? For a React Native role the puzzles come from two places: plain JavaScript (the event loop, promises, closures, `this`, coercion) and React itself (render order, effect order, batching, state snapshots, Strict Mode).

Every puzzle below is a question card. The code is visible; the answer is collapsed under it. Say your prediction out loud with the reason, then open the answer. The reason is what is being graded: the follow-up is always "why?", then "how would you fix it?" or "where have you seen this break in an app?".

Ground rules for every puzzle unless it says otherwise:

- The JavaScript puzzles run as an ES module, so **strict mode** is on, as it is in an Expo app (the Babel preset of a bare React Native app leaves it out). They use only standard APIs (`setTimeout`, `queueMicrotask`, promises), so Hermes in React Native and Node agree on the output, except in Q20, Q21, Q25, Q26 and Q29, where the answer says what an app prints instead. Node-only APIs such as `process.nextTick` and `setImmediate` behave differently in React Native and are deliberately left out.
- The React puzzles assume React 19 in a development build, **without** `<StrictMode>` unless the puzzle shows it. "Effects" means `useEffect` unless it says `useLayoutEffect`.
- Each output was checked by running the code in Node, and the React puzzles in Jest. Where the order depends on timing, the answer says what is guaranteed and what is not.

> [!NOTE]
> **Coming from Flutter or iOS:** the JavaScript event loop is almost exactly Dart's. Dart has a microtask queue and an event queue; JavaScript has a microtask queue (promise callbacks, `await` continuations, `queueMicrotask`) and task queues (timers, native events). In both, all microtasks run before the next event. An `async` function in JavaScript, like one in Dart, runs synchronously until its first `await`. Swift's structured concurrency is the odd one out: a Swift `Task { }` does not start synchronously.

## How it works under the hood

Nine rules explain nearly every puzzle on this page.

**1. One thread, run to completion.** Your JavaScript runs on one thread. A function, once started, runs until it returns or reaches an `await`; nothing interrupts it. A long loop delays every timer, every promise callback and every touch handler.

**2. One task, then all microtasks.** The loop takes one task (a timer callback, a native event, the initial script), runs it to completion, then drains the **entire** microtask queue, including microtasks added while draining, before taking the next task. React Native's New Architecture follows the same model as the web: task, microtasks, then rendering work.

```mermaid
flowchart LR
  A["Take one task: script, timer, event"] --> B["Run it to completion"]
  B --> C{"Microtask queue empty?"}
  C -->|"No"| D["Run next microtask"]
  D --> C
  C -->|"Yes"| E["Rendering and native updates"]
  E --> A
```

**3. Promise executors are synchronous; callbacks never are.** The function passed to `new Promise(...)` runs immediately. `then`, `catch` and `finally` callbacks always run later as microtasks, even if the promise is already settled. `await x` is "suspend, and resume in a microtask once `x` settles".

**4. A promise settles once.** The first `resolve` or `reject` wins; later calls are ignored, and code after them keeps running. Resolving with another promise or thenable adopts its state, which costs extra microtask turns.

**5. Closures capture variables, not values.** A function sees the current value of a captured variable when it runs. `let` and `const` in a `for` loop header create a fresh binding per iteration; `var` creates one binding for the whole function.

**6. Hoisting.** Function declarations are hoisted with their body. `var` declarations are hoisted and initialised to `undefined`. `let`, `const` and `class` are hoisted but uninitialised: touching them before the declaration line throws a `ReferenceError` (the temporal dead zone).

**7. `this` is decided by the call site,** except for arrow functions, which take `this` from where they were written.

| Call | `this` inside a normal function |
| --- | --- |
| `obj.method()` | `obj` |
| `const f = obj.method; f()` | `undefined` (strict mode) |
| `f.call(x)`, `f.apply(x)` | `x` |
| `f.bind(x)` | `x`, permanently; later `bind` or `call` cannot change it |
| `new F()` | The new object |
| Arrow function | Whatever `this` was where the arrow was defined |

**8. Coercion.** `+` concatenates if either side becomes a string after conversion to a primitive; every other arithmetic operator converts to numbers. Objects convert via `valueOf` and then `toString` (an array becomes its elements joined by commas, a plain object becomes `"[object Object]"`). `==` converts types first: `null` and `undefined` equal each other and nothing else, booleans become numbers, and an object is converted to a primitive before comparing. `===` never converts. `Object.is` is `===` except that `NaN` equals `NaN` and `0` differs from `-0`.

**9. React renders, then commits, then runs effects.** A render calls your component functions, parents before children; it must be pure and may run more than once. The commit applies changes to the native view tree. Then React runs **layout effects** synchronously, children before parents, then **passive effects** (`useEffect`), children before parents. On an update, every cleanup from the previous effects runs before any new effect. State updates are queued and batched, and each render sees a fixed snapshot of state.

```mermaid
sequenceDiagram
  participant R as React
  participant C as Components
  participant N as Native views
  R->>C: render Parent then Child
  R->>N: commit changes
  R->>C: layout cleanups then layout effects, Child first
  R->>C: passive cleanups then passive effects, Child first
```

## Pitfalls and interview traps

> [!TRAP]
> **"`setTimeout(fn, 0)` runs next."** It runs after the current task and **all** pending microtasks, and no earlier than the delay, which is a minimum, not a promise. A busy JS thread makes every timer late.

> [!TRAP]
> **"`async` functions run in the background."** An `async` function runs synchronously on the JS thread until its first `await`. Marking CPU-heavy code `async` does not move it off the thread and does not stop it from blocking the UI.

> [!TRAP]
> **"`forEach` waits for async callbacks."** `forEach` ignores the promises the callbacks return. Use `for...of` with `await` for sequential work, or `Promise.all(items.map(...))` for parallel work.

> [!TRAP]
> **"`try` catches the rejection of a returned promise."** `return promise` inside `try` hands the promise to the caller before it settles; only `return await promise` lets the local `catch` see the rejection.

> [!TRAP]
> **"`console.log(count)` right after `setCount(count + 1)` shows the new value."** State is a snapshot for the current render. The new value exists only in the next render.

> [!WARNING]
> **Effects with object or function dependencies.** An object literal or inline function created during render is a new value every render, so an effect that depends on it runs after every render. In a screen that refetches in that effect, this becomes a request loop or a flood of requests.

> [!SENIOR]
> After the output, connect the puzzle to production: microtask starvation that freezes a screen, a stale closure in a location subscription that keeps sending the first coordinates, a missing effect cleanup that leaves a WebSocket open after navigation, or Strict Mode exposing an effect that is not safe to run twice. Interviewers remember candidates who have seen the bug, not just the rule.

## Interview questions

### Event loop and timers

### Q1. Synchronous code, a timer and a promise: what does this print?

```javascript
console.log('A');
setTimeout(() => console.log('B'), 0);
Promise.resolve().then(() => console.log('C'));
console.log('D');
```

#### Answer

```text
A
D
C
B
```

`A` and `D` are synchronous. When the script finishes, the microtask queue drains, so `C` runs. Only then does the loop take the next task, the timer, so `B` is last. A zero delay never beats a promise callback.

### Q2. When does a promise executor run? What does this print?

```javascript
console.log('1');
const p = new Promise((resolve) => {
  console.log('2');
  resolve('3');
  console.log('4');
});
p.then((value) => console.log(value));
console.log('5');
```

#### Answer

```text
1
2
4
5
3
```

The executor runs synchronously inside the `Promise` constructor, so `2` and `4` print immediately. `resolve` does not return early from the executor; it only settles the promise, and code after it keeps running. The `then` callback is always a microtask, so `3` waits until the script finishes.

### Q3. Two timers that each queue a microtask: what does this print?

```javascript
setTimeout(() => {
  console.log('timeout 1');
  Promise.resolve().then(() => console.log('micro 1'));
}, 0);

setTimeout(() => {
  console.log('timeout 2');
  Promise.resolve().then(() => console.log('micro 2'));
}, 0);
```

#### Answer

```text
timeout 1
micro 1
timeout 2
micro 2
```

Each timer callback is its own task, and the microtask queue drains after every task. So `micro 1` runs before the second timer. Browsers, Node since version 11 and Hermes in React Native all agree. (Very old Node versions ran all expired timers first; that is the historical answer some interviewers are fishing for.)

### Q4. Microtasks that keep queueing microtasks: what does this print?

```javascript
let count = 0;
setTimeout(() => console.log('timer, count =', count), 0);

function spin() {
  count += 1;
  if (count < 1000) queueMicrotask(spin);
}
queueMicrotask(spin);
console.log('sync done');
```

#### Answer

```text
sync done
timer, count = 1000
```

The loop drains the microtask queue completely, including microtasks added while draining, before it takes the timer. All 1,000 `spin` calls run first. With no limit (`if (true)`), the timer would never run: this is **microtask starvation**. In a React Native app, a recursive promise chain that never yields freezes timers, native events and rendering just as a `while (true)` loop does. To yield, schedule the next chunk as a task with `setTimeout`, not as a microtask.

### Q5. Timers scheduled from promises and timers from timers: what does this print?

```javascript
setTimeout(() => console.log('t1'), 100);
setTimeout(() => {
  console.log('t2');
  setTimeout(() => console.log('t3'), 0);
  Promise.resolve().then(() => console.log('p1'));
}, 0);
Promise.resolve().then(() => {
  console.log('p2');
  setTimeout(() => console.log('t4'), 0);
});
```

#### Answer

```text
p2
t2
p1
t4
t3
t1
```

After the script, the microtask `p2` runs and schedules `t4`. The first due timer is `t2`; its microtask `p1` runs straight after it. `t4` was scheduled before `t3` with the same delay, so it runs first. `t1` has a 100 ms delay, so it is last. (With a delay as short as 10 ms this would not be safe: if start-up is slow, `t1` can be due before `t4` and `t3`.) Timers with equal delays normally run in the order they were created (on Android, three or more due in the same millisecond can swap places); timers with different delays run by due time.

### Q6. A busy loop and a 10 ms timer: what does this print?

```javascript
const start = Date.now();
setTimeout(() => {
  const waited = Date.now() - start;
  console.log('timer fired', waited >= 100 ? 'after at least 100 ms' : 'early');
}, 10);

while (Date.now() - start < 100) {
  // Busy for 100 ms: nothing else can run.
}
console.log('loop done');
```

#### Answer

```text
loop done
timer fired after at least 100 ms
```

A timer's delay is a minimum. The callback cannot run until the current task finishes, so the 10 ms timer fires after about 100 ms. This is exactly what happens when a heavy `JSON.parse`, a big sort or an expensive render blocks the JS thread: timers, promise callbacks and touch handlers all wait, and JS-driven animations drop frames.

### Q7. Two chains on the same promise: what does this print?

```javascript
const p = Promise.resolve();
p.then(() => console.log('a1')).then(() => console.log('a2'));
p.then(() => console.log('b1')).then(() => console.log('b2'));
```

#### Answer

```text
a1
b1
a2
b2
```

Both first-level callbacks are queued when the script finishes, in registration order: `a1`, `b1`. Each `then` returns a new promise; `a2` is queued only when `a1`'s promise resolves, which happens as `a1` finishes, so it lands behind `b1`. Chains interleave one step at a time.

### Q8. A microtask queued from inside a then callback: what does this print?

```javascript
Promise.resolve()
  .then(() => {
    console.log('1');
    queueMicrotask(() => console.log('2'));
  })
  .then(() => console.log('3'));

Promise.resolve().then(() => console.log('4'));
```

#### Answer

```text
1
4
2
3
```

The queue starts as `[callback 1, callback 4]`. Running callback 1 prints `1`, queues `2`, and then resolves the promise returned by the first `then`, which queues `3`. The queue is now `[4, 2, 3]`. Microtasks are strictly first in, first out.

### Promises and async/await

### Q9. Where does an async function pause? What does this print?

```javascript
async function load() {
  console.log('load start');
  await null;
  console.log('load end');
}

console.log('before');
load();
console.log('after');
```

#### Answer

```text
before
load start
after
load end
```

An `async` function runs synchronously until its first `await`. `await null` suspends it and schedules the rest as a microtask, so `after` prints first. This is why making a heavy function `async` does not stop it from blocking: everything before the first `await` runs on the caller's turn.

### Q10. The classic async ordering puzzle: what does this print?

```javascript
async function async1() {
  console.log('async1 start');
  await async2();
  console.log('async1 end');
}

async function async2() {
  console.log('async2');
}

console.log('script start');
setTimeout(() => console.log('setTimeout'), 0);
async1();
new Promise((resolve) => {
  console.log('promise1');
  resolve();
}).then(() => console.log('promise2'));
console.log('script end');
```

#### Answer

```text
script start
async1 start
async2
promise1
script end
async1 end
promise2
setTimeout
```

`async1` runs synchronously into `async2`, which also runs synchronously and returns an already-fulfilled promise. `await` on a native promise schedules the continuation as one microtask, queued before `promise2`. The timer is a task, so it is last. Since ES2019 `await` on a native promise takes a single microtask turn; older engines took three, which put `promise2` first. If an interviewer shows the old answer, explaining that change is a strong signal.

### Q11. then with a value instead of a function: what does this print?

```javascript
Promise.resolve(1)
  .then(2)
  .then(Promise.resolve(3))
  .then((value) => value * 10)
  .then(console.log);
```

#### Answer

```text
10
```

`then` ignores any argument that is not a function and passes the value through unchanged. Both `2` and `Promise.resolve(3)` are ignored, so `1` reaches `value * 10`. TypeScript would reject `.then(2)`, but the runtime accepts it silently, which is why this shows up in puzzles.

### Q12. Recovering from a rejection: what does this print?

```javascript
Promise.reject(new Error('boom'))
  .then(() => console.log('then 1'))
  .catch((error) => {
    console.log('caught', error.message);
    return 'recovered';
  })
  .then((value) => console.log('then 2', value))
  .catch(() => console.log('catch 2'));
```

#### Answer

```text
caught boom
then 2 recovered
```

A rejection skips fulfilment handlers until it reaches a `catch`. A `catch` that returns normally turns the chain back into a fulfilled one with its return value, so `then 2` runs and `catch 2` does not. To keep the chain rejected, rethrow inside the `catch`. Forgetting to rethrow is a common bug in API layers that log an error and then "succeed" with `undefined`.

### Q13. What does finally pass on? What does this print?

```javascript
Promise.resolve('value')
  .finally(() => {
    console.log('finally 1');
    return 'ignored';
  })
  .then((v) => console.log('then', v))
  .finally(() => {
    throw new Error('from finally');
  })
  .catch((e) => console.log('catch', e.message));
```

#### Answer

```text
finally 1
then value
catch from finally
```

`finally` receives no argument and its return value is ignored: the original value or rejection passes through. The exception is a `finally` that throws or returns a rejected promise, which replaces the outcome. Use `finally` for cleanup such as hiding a spinner, never to change the result.

### Q14. Resolving twice: what does this print?

```javascript
new Promise((resolve, reject) => {
  resolve('first');
  resolve('second');
  reject(new Error('third'));
  console.log('still running');
}).then(
  (value) => console.log('fulfilled', value),
  (error) => console.log('rejected', error.message),
);
```

#### Answer

```text
still running
fulfilled first
```

A promise settles once. Later `resolve` and `reject` calls are silently ignored, and none of them stops the executor. In a wrapper around a native callback API that might call back twice (for example a permission dialog or a location request), this is what makes the promise safe; but if cleanup is needed, remember the code after `resolve` still runs.

### Q15. A throw inside the executor: what does this print?

```javascript
new Promise(() => {
  throw new Error('sync throw');
}).catch((error) => console.log('caught', error.message));

console.log('after');
```

#### Answer

```text
after
caught sync throw
```

A synchronous throw inside the executor is caught by the constructor and turns into a rejection, delivered to `catch` as a microtask. A throw inside a `setTimeout` callback *inside* the executor is different: it happens later, outside the constructor, so it is an uncaught exception (a red screen in development, a crash report in production) and the promise stays pending forever. When wrapping callback APIs, call `reject` explicitly in the callback.

### Q16. async callbacks in forEach: what does this print?

```javascript
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  [30, 10, 20].forEach(async (ms) => {
    await sleep(ms);
    console.log('slept', ms);
  });
  console.log('done');
}

run();
```

#### Answer

```text
done
slept 10
slept 20
slept 30
```

`forEach` calls each async callback, gets a promise back and throws it away. All three sleeps start at once, `done` prints immediately, and the logs arrive in order of duration. For sequential work, use `for (const ms of list) { await sleep(ms); }`; for parallel work that you wait for, use `await Promise.all(list.map(async (ms) => ...))`. The same bug appears as "the upload screen says finished before the photos are uploaded".

### Q17. Sequential versus parallel awaits: what does this print?

```javascript
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sequential() {
  const start = Date.now();
  for (const ms of [50, 50, 50]) await sleep(ms);
  return Date.now() - start;
}

async function parallel() {
  const start = Date.now();
  await Promise.all([50, 50, 50].map(sleep));
  return Date.now() - start;
}

async function main() {
  const s = await sequential();
  const p = await parallel();
  console.log(s >= 150, p < 100);
}
main();
```

#### Answer

```text
true true
```

`await` inside a loop waits for each sleep before starting the next, so the total is the sum, at least 150 ms. `Promise.all` starts all three first and waits for the slowest, so the total is about 50 ms. On a screen that loads a profile, a feed and notifications independently, sequential awaits triple the loading time. The trade-off is that parallel requests compete for the network, which is why large batches need a concurrency limit.

### Q18. Promise.all when one promise rejects: what does this print?

```javascript
const delay = (ms, value, fail = false) =>
  new Promise((resolve, reject) =>
    setTimeout(() => {
      console.log('settled', value);
      if (fail) reject(new Error(value));
      else resolve(value);
    }, ms),
  );

Promise.all([delay(30, 'a'), delay(10, 'b', true), delay(20, 'c')])
  .then((values) => console.log('all', values))
  .catch((error) => console.log('all failed', error.message));
```

#### Answer

```text
settled b
all failed b
settled c
settled a
```

`Promise.all` rejects as soon as the first input rejects, but it cannot stop the others: they keep running and their results are thrown away. That is wasted network and battery on a phone, and if those tasks have side effects, they still happen. To stop them, share an `AbortController` and abort it in the `catch`. To keep every result, use `Promise.allSettled`.

### Q19. return versus return await inside try: what does this print?

```javascript
async function fails() {
  throw new Error('nope');
}

async function withoutAwait() {
  try {
    return fails();
  } catch {
    return 'caught inside';
  }
}

async function withAwait() {
  try {
    return await fails();
  } catch {
    return 'caught inside';
  }
}

async function main() {
  console.log(await withoutAwait().catch((error) => `rejected: ${error.message}`));
  console.log(await withAwait());
}
main();
```

#### Answer

```text
rejected: nope
caught inside
```

`return fails()` returns the rejected promise without waiting for it, so the function's own `try` has already finished when the rejection happens, and the caller receives it. `return await fails()` waits inside the `try`, so the local `catch` handles it. The rule of thumb: inside `try`, always `return await`.

### Q20. Resolving a promise with another promise: what does this print?

```javascript
const p = Promise.resolve('p');
console.log(Promise.resolve(p) === p);

new Promise((resolve) => resolve(p)).then(() => console.log('wrapped'));
p.then(() => console.log('direct 1'))
  .then(() => console.log('direct 2'))
  .then(() => console.log('direct 3'));
```

#### Answer

```text
true
direct 1
direct 2
wrapped
direct 3
```

`Promise.resolve(p)` returns `p` itself when `p` is already a native promise. `resolve(p)` inside a constructor is different: the specification queues a job that calls `p.then(...)`, and that call queues another job to settle the outer promise, so the outer `then` runs two microtask turns later than you might expect. Hermes in React Native 0.89 adopts its own promises without the extra turns, so on a device `wrapped` prints right after `true`, before `direct 1`. Treat the output above as "the specification says", and never write app code whose correctness depends on how many microtask turns separate two independent chains.

### Closures, scope and hoisting

### Q21. var and let in a loop with timers: what does this print?

```javascript
for (var i = 0; i < 3; i += 1) {
  setTimeout(() => console.log('var', i), 0);
}
for (let j = 0; j < 3; j += 1) {
  setTimeout(() => console.log('let', j), 0);
}
```

#### Answer

```text
var 3
var 3
var 3
let 0
let 1
let 2
```

`var` creates one variable for the whole function; all three callbacks close over it and read it after the loop has set it to 3. `let` in a `for` header creates a new binding for each iteration, so each callback captures its own value. (In an app on Android the six timers can fire in another order, because they are due in the same millisecond. What each one prints stays the same.) Older code fixed the `var` version with an IIFE that passed `i` as an argument; today the fix is `let`.

### Q22. Two counters from one factory: what does this print?

```javascript
function makeCounter() {
  let count = 0;
  return { inc: () => ++count, get: () => count };
}

const a = makeCounter();
const b = makeCounter();
const c = a;
a.inc();
a.inc();
b.inc();
c.inc();
console.log(a.get(), b.get(), c.get());
```

#### Answer

```text
3 1 3
```

Each call to `makeCounter` creates a new `count` variable, captured privately by that call's functions, so `a` and `b` are independent. `c` is the same object as `a`, not a new counter. This is the closure pattern behind custom hooks and module-level stores: state lives in a scope that only the returned functions can reach.

### Q23. Hoisting declarations and expressions: what does this print?

```javascript
console.log(typeof declared, typeof expressed, value);

function declared() {}
var expressed = function () {};
var value = 1;
```

#### Answer

```text
function undefined undefined
```

A function declaration is hoisted with its body, so it is callable before its line. A `var` is hoisted but initialised to `undefined` until its assignment runs, so `expressed` is still `undefined` (calling it would throw `TypeError: expressed is not a function`) and so is `value`.

### Q24. A function declaration and a var with the same name: what does this print?

```javascript
function demo() {
  var greet = 'variable';
  function greet() {}
  return typeof greet;
}
console.log(demo());
```

#### Answer

```text
string
```

Both declarations are hoisted, and the function initialises the binding first. Then the body runs top to bottom, and the assignment `greet = 'variable'` replaces the function. Hoisting moves declarations, never assignments. The puzzle is wrapped in a function on purpose: at the top level of an ES module, declaring a `var` and a function with the same name is a `SyntaxError`, which is itself a good follow-up answer.

### Q25. The temporal dead zone: what does this print?

```javascript
let label = 'outer';

function show() {
  console.log(label);
  let label = 'inner';
}

try {
  show();
} catch (error) {
  console.log(error.name);
}
```

#### Answer

```text
ReferenceError
```

The inner `let label` is hoisted to the top of `show`'s scope, so it shadows the outer `label` for the whole function, but it is uninitialised until its declaration line. Reading it earlier is a `ReferenceError`, not a fallback to the outer variable. With `var`, it would print `undefined`. That is also what a React Native 0.89 app prints, because the default Babel preset still compiles `let` and `const` to `var`. Give the specification's answer first, then add this.

### Q26. typeof on an undeclared name and on a name in the dead zone: what does this print?

```javascript
console.log(typeof notDeclaredAnywhere);
try {
  console.log(typeof later);
} catch (error) {
  console.log(error.name);
}
const later = 1;
```

#### Answer

```text
undefined
ReferenceError
```

`typeof` on a name that does not exist anywhere is the one safe way to read an undeclared variable: it returns `"undefined"`. A name declared later with `let`, `const` or `class` exists but is in its temporal dead zone, and even `typeof` throws. As in Q25, a React Native 0.89 app prints `undefined` twice, because the default Babel preset turns the `const` into a `var`.

### Q27. Closure versus argument snapshot: what does this print?

```javascript
let message = 'hello';
const sayLater = () => console.log('closure:', message);
const sayNow = ((captured) => () => console.log('argument:', captured))(message);

message = 'goodbye';
sayLater();
sayNow();
```

#### Answer

```text
closure: goodbye
argument: hello
```

`sayLater` captures the variable `message` and reads it when called. `sayNow` captures a parameter that received the value at the moment the outer function ran. This is the root of stale closures in React: a callback created in an old render holds that render's values, because each render's state is a separate constant, not a shared variable.

### Q28. var and let in blocks: what does this print?

```javascript
var x = 1;
{
  var x = 2;
}
let y = 1;
{
  let y = 2;
}
console.log(x, y);
```

#### Answer

```text
2 1
```

Blocks do not create a scope for `var`, so the inner `var x` is the same variable as the outer one. `let` is block scoped, so the inner `y` is a different variable that disappears at the closing brace.

### this

### Q29. Calling a method through a variable: what does this print?

```javascript
const counter = {
  count: 0,
  increment() {
    this.count += 1;
    return this.count;
  },
};

const inc = counter.increment;
console.log(counter.increment());
try {
  inc();
} catch (error) {
  console.log(error.name);
}
```

#### Answer

```text
1
TypeError
```

`this` comes from the call site. `counter.increment()` sets `this` to `counter`. `inc()` is a plain call, so in strict mode `this` is `undefined` and `this.count` throws a `TypeError`. In a bare app, without strict mode, `this` is the global object: nothing throws and only `1` prints. Passing `counter.increment` as an `onPress` handler has the same problem; use an arrow function or `bind`.

### Q30. A regular function and an arrow function inside a method: what does this print?

```javascript
const timer = {
  startRegular() {
    setTimeout(function () {
      console.log('regular:', this === timer);
    }, 0);
  },
  startArrow() {
    setTimeout(() => console.log('arrow:', this === timer), 0);
  },
};

timer.startRegular();
timer.startArrow();
```

#### Answer

```text
regular: false
arrow: true
```

The regular function gets whatever `this` the timer implementation calls it with, which is never `timer`. The arrow function has no `this` of its own and uses the `this` of `startArrow`, which is `timer` because it was called as `timer.startArrow()`. This is why callbacks inside class methods are written as arrows.

### Q31. bind, then call and bind again: what does this print?

```javascript
function whoAmI() {
  return this.name;
}

const ana = { name: 'Ana' };
const ben = { name: 'Ben' };
const bound = whoAmI.bind(ana);

console.log(bound(), bound.call(ben), bound.bind(ben)(), whoAmI.call(ben));
```

#### Answer

```text
Ana Ana Ana Ben
```

A bound function's `this` is fixed for good. `call`, `apply` and a second `bind` cannot change it; only `new` can override it. The unbound original is unaffected, so `whoAmI.call(ben)` returns `Ben`.

### Q32. Class methods and class field arrows as callbacks: what does this print?

```javascript
class Store {
  items = ['a'];
  count() {
    return this.items.length;
  }
  countArrow = () => this.items.length;
}

const store = new Store();
const { count, countArrow } = store;
console.log(countArrow());
try {
  count();
} catch (error) {
  console.log(error.name);
}
console.log(['x', 'y'].map(store.countArrow));
```

#### Answer

```text
1
TypeError
[ 1, 1 ]
```

A class field arrow is created per instance in the constructor and captures that instance's `this`, so it works when detached. A prototype method loses `this` when destructured, and class bodies are always strict, so `this` is `undefined` and the call throws. The cost of the arrow field is one function per instance and no sharing through the prototype, which is fine for a store or a service and wasteful for thousands of small objects.

### Q33. this inside a map callback: what does this print?

```javascript
const cart = {
  items: [1, 2],
  total: 10,
  describe() {
    return this.items.map(function () {
      return this?.total;
    });
  },
  describeArrow() {
    return this.items.map(() => this.total);
  },
};

console.log(cart.describe(), cart.describeArrow());
```

#### Answer

```text
[ undefined, undefined ] [ 10, 10 ]
```

`map` calls a regular callback with `this` set to `undefined` (unless you pass `thisArg` as the second argument), so `this?.total` is `undefined`. The arrow uses `describeArrow`'s `this`, which is `cart`.

### Coercion, equality and values

### Q34. The plus operator with mixed types: what does this print?

```javascript
console.log([1 + '2', '3' - 1, '3' * '4', true + 1, null + 1, undefined + 1, [] + [], [] + {}, [1, 2] + [3]]);
```

#### Answer

```text
[ '12', 2, 12, 2, 1, NaN, '', '[object Object]', '1,23' ]
```

`+` concatenates when either operand is a string after conversion to a primitive; otherwise it adds numbers. `-` and `*` always convert to numbers. `true` is 1, `null` is 0 and `undefined` is `NaN`. Arrays convert to their elements joined by commas (`[]` becomes `''`), and a plain object becomes `'[object Object]'`. One trap to mention: typed at the start of a line in a console, `{} + []` is read as an empty block followed by `+[]`, which gives `0`.

### Q35. Loose equality edge cases: what does this print?

```javascript
console.log(
  null == undefined,
  null == 0,
  null >= 0,
  '' == 0,
  '0' == false,
  [] == false,
  [] == ![],
  NaN == NaN,
);
```

#### Answer

```text
true false true true true true true false
```

`null` loosely equals only `undefined`, so `null == 0` is false, but relational operators convert `null` to `0`, so `null >= 0` is true. Strings and booleans convert to numbers (`'' → 0`, `'0' → 0`, `false → 0`). An array converts to a primitive (`[] → '' → 0`), and `![]` is `false` because every object is truthy, so `[] == ![]` is true. `NaN` is not equal to anything, including itself. The practical answer: use `===` everywhere, and `x == null` only as the deliberate idiom for "null or undefined".

### Q36. typeof on every kind of value: what does this print?

```javascript
console.log([
  typeof null,
  typeof NaN,
  typeof [],
  typeof function () {},
  typeof 10n,
  typeof Symbol(),
  typeof undefined,
]);
```

#### Answer

```text
[
  'object',
  'number',
  'object',
  'function',
  'bigint',
  'symbol',
  'undefined'
]
```

`typeof null === 'object'` is a bug from the first version of JavaScript that can never be fixed. `NaN` is a number. Arrays are objects, so use `Array.isArray`. Functions are objects too, but `typeof` reports them separately. In TypeScript these are the checks that narrow an `unknown` value.

### Q37. map with parseInt: what does this print?

```javascript
console.log(['1', '2', '3'].map(parseInt));
console.log(['10', '10', '10'].map(parseInt));
```

#### Answer

```text
[ 1, NaN, NaN ]
[ 10, NaN, 2 ]
```

`map` passes three arguments: the value, the index and the array. `parseInt` takes the second as the radix. Radix 0 means "decide for me" (base 10), radix 1 is invalid (`NaN`), and radix 2 cannot parse `'3'` (`NaN`) but parses `'10'` as 2. Use `.map(Number)` or `.map((s) => parseInt(s, 10))`.

### Q38. Floating point and safe integers: what does this print?

```javascript
console.log(0.1 + 0.2 === 0.3, (0.1 + 0.2).toFixed(2));
console.log(9007199254740993, Number.MAX_SAFE_INTEGER + 2, 2 ** 53 === 2 ** 53 + 1);
```

#### Answer

```text
false 0.30
9007199254740992 9007199254740992 true
```

Every number is a 64-bit float, so `0.1 + 0.2` is `0.30000000000000004`. Above 2^53 not every integer can be represented, so the literal `9007199254740993` is rounded to its neighbour and `2 ** 53 + 1` equals `2 ** 53`. Two production consequences: store money as integer minor units, and treat 64-bit IDs from a backend as strings, because parsing them as numbers silently changes them.

### Q39. NaN and negative zero in collections: what does this print?

```javascript
console.log(
  [NaN].includes(NaN),
  [NaN].indexOf(NaN),
  Object.is(0, -0),
  0 === -0,
  new Set([0, -0, NaN, NaN]).size,
);
```

#### Answer

```text
true -1 false true 2
```

`indexOf` uses `===`, under which `NaN` is never equal to itself. `includes`, `Set` and `Map` use SameValueZero: `NaN` equals `NaN`, and `0` equals `-0`. `Object.is` is SameValue: `NaN` equals `NaN`, but `0` and `-0` differ. React compares state and dependencies with `Object.is`.

### Q40. Objects as object keys: what does this print?

```javascript
const cache = {};
const a = { id: 1 };
const b = { id: 2 };
cache[a] = 'first';
cache[b] = 'second';
console.log(cache[a], Object.keys(cache));

const map = new Map([
  [a, 'first'],
  [b, 'second'],
]);
console.log(map.get(a));
```

#### Answer

```text
second [ '[object Object]' ]
first
```

Plain object keys are strings, so both objects become the key `'[object Object]'` and the second write overwrites the first. A `Map` keys by identity, so `a` and `b` are different keys. Any cache keyed by objects should be a `Map`, or a `WeakMap` if it must not keep the keys alive.

### Q41. Property order of a plain object: what does this print?

```javascript
const order = { b: 1, 2: 'two', a: 2, 1: 'one', '-1': 'minus' };
console.log(Object.keys(order));
```

#### Answer

```text
[ '1', '2', 'b', 'a', '-1' ]
```

Integer-like keys (canonical non-negative integers) come first in ascending order, then other string keys in insertion order. `'-1'` is not an array index, so it is an ordinary string key. If an object maps IDs such as `'1001'` to items and you render `Object.values(...)`, the list is sorted by ID, not by insertion. Keep an explicit `ids` array or use a `Map` when order matters.

### Q42. Sorting numbers with the default sort: what does this print?

```javascript
const scores = [10, 1, 5, 100];
const sorted = scores.sort();
console.log(sorted, scores === sorted);
```

#### Answer

```text
[ 1, 10, 100, 5 ] true
```

The default comparison converts elements to strings, so `'100'` sorts before `'5'`. `sort` also sorts in place and returns the same array. If `scores` was React state, this mutated it without a state update, so the screen may not re-render. Use `[...scores].sort((a, b) => a - b)`.

### Q43. Spread copies and freeze: what does this print?

```javascript
const original = { name: 'Ana', tags: ['a'] };
const copy = { ...original };
copy.name = 'Ben';
copy.tags.push('b');

const frozen = Object.freeze({ list: [1] });
frozen.list.push(2);

console.log(original.name, original.tags, frozen.list);
```

#### Answer

```text
Ana [ 'a', 'b' ] [ 1, 2 ]
```

Spread is a shallow copy: `name` is copied, but `tags` is the same array in both objects, so pushing through the copy changes the original. `Object.freeze` is shallow too: the `list` property cannot be reassigned, but the array it points to can be mutated. Immutable updates in React have to copy every level they change (`{ ...user, tags: [...user.tags, 'b'] }`).

### React render and effect order

### Q44. Parent and child on mount: what does this print?

```tsx
import { useEffect } from 'react';
import { Text, View } from 'react-native';

function Child() {
  console.log('render Child');
  useEffect(() => {
    console.log('effect Child');
  }, []);
  return <Text>child</Text>;
}

function Parent() {
  console.log('render Parent');
  useEffect(() => {
    console.log('effect Parent');
  }, []);
  return (
    <View>
      <Child />
    </View>
  );
}

// <Parent /> mounts once.
```

#### Answer

```text
render Parent
render Child
effect Child
effect Parent
```

Rendering goes top-down: a parent has to run to produce the child elements. Effects run bottom-up after the commit: children's effects first, so when a parent's effect runs, every child has already finished its own setup (for example, a child's subscription exists before the parent's effect measures or focuses it).

### Q45. useLayoutEffect and useEffect: what does this print?

```tsx
import { useEffect, useLayoutEffect } from 'react';
import { View } from 'react-native';

function Box() {
  console.log('render');
  useEffect(() => console.log('useEffect'));
  useLayoutEffect(() => console.log('useLayoutEffect'));
  return <View />;
}

// <Box /> mounts once.
```

#### Answer

```text
render
useLayoutEffect
useEffect
```

The order in the source does not matter. Layout effects run synchronously right after the commit, before the frame is shown; passive effects run afterwards. On the New Architecture, `useLayoutEffect` is genuinely synchronous: you can measure a view with its ref and set state, and the user never sees the intermediate layout. Use it for measuring and positioning (a tooltip next to its anchor), and `useEffect` for everything else, because layout effects delay the frame.

### Q46. Three state updates in one press: what does this print?

```tsx
import { useState } from 'react';
import { Pressable, Text } from 'react-native';

function Counter() {
  const [count, setCount] = useState(0);
  console.log('render', count);

  const onPress = () => {
    setCount(count + 1);
    setCount(count + 1);
    setCount((c) => c + 1);
    console.log('in handler', count);
  };

  return (
    <Pressable onPress={onPress}>
      <Text>{count}</Text>
    </Pressable>
  );
}

// Mounts, then the user presses once.
```

#### Answer

```text
render 0
in handler 0
render 2
```

Inside the handler, `count` is the constant `0` from this render's snapshot. The queue becomes "set to 1", "set to 1", "add one", which ends at 2. All three updates are batched into one re-render, and the log inside the handler still shows `0`. Use the updater form whenever the new state depends on the old one.

### Q47. Two state updates inside a timer: what does this print?

```tsx
import { useEffect, useState } from 'react';
import { Text } from 'react-native';

function Profile() {
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  console.log('render', JSON.stringify(name), saved);

  useEffect(() => {
    const id = setTimeout(() => {
      setName('Ana');
      setSaved(true);
    }, 0);
    return () => clearTimeout(id);
  }, []);

  return <Text>{name}</Text>;
}

// <Profile /> mounts once.
```

#### Answer

```text
render "" false
render "Ana" true
```

Since React 18, updates are batched automatically everywhere: event handlers, timers, promise callbacks and native callbacks. Two `setState` calls in the same task produce one re-render, so you never see the half-updated state `"Ana" false`. That is why `unstable_batchedUpdates` became unnecessary and has been a no-op since React Native 0.86. React DOM has `flushSync` for applying an update immediately; React Native does not export it, and to measure before the frame is shown you use `useLayoutEffect`.

### Q48. Setting state to the value it already has: what does this print?

```tsx
import { useEffect, useState } from 'react';
import { Switch } from 'react-native';

function Toggle() {
  const [on, setOn] = useState(false);
  console.log('render', on);

  useEffect(() => {
    setOn(false); // Same value as the current state.
  }, []);

  return <Switch value={on} onValueChange={setOn} />;
}

// <Toggle /> mounts once.
```

#### Answer

```text
render false
```

React compares the new state with the current one using `Object.is`. When they are equal, it skips the re-render. The React documentation adds a caveat: in some cases React may still call your component once before bailing out (children are skipped), so "same value means no render" is a performance hint, not a guarantee your code can rely on. With objects, `setUser({ ...user })` is always a new value and always re-renders.

### Q49. An effect that depends on an object created during render: what does this print?

```tsx
import { useEffect } from 'react';
import { Text } from 'react-native';

function Search({ query }: { query: string }) {
  const options = { query, limit: 20 };

  useEffect(() => {
    console.log('fetch', options.query);
  }, [options]);

  return <Text>{query}</Text>;
}

// The parent renders <Search query="rn" /> three times with the same query.
```

#### Answer

```text
fetch rn
fetch rn
fetch rn
```

`options` is a new object on every render, and React compares dependencies with `Object.is`, so the effect sees a changed dependency every time. Fix it by depending on primitives (`[query]`), by moving the object inside the effect, or by memoising it with `useMemo`. With the React Compiler enabled, `options` is memoised automatically because it depends only on `query`, so the effect would run once; knowing *why* the compiler fixes it is the senior part of the answer.

### Q50. Effect cleanup when a prop changes: what does this print?

```tsx
import { useEffect } from 'react';
import { Text } from 'react-native';

function ChatRoom({ roomId }: { roomId: string }) {
  useEffect(() => {
    console.log('connect', roomId);
    return () => console.log('disconnect', roomId);
  }, [roomId]);
  return <Text>{roomId}</Text>;
}

// Renders with roomId "a", then re-renders with roomId "b", then unmounts.
```

#### Answer

```text
connect a
disconnect a
connect b
disconnect b
```

When a dependency changes, React runs the previous effect's cleanup, with the values captured by that render (`'a'`), before running the new effect. On unmount it runs the last cleanup. An effect is a synchronisation: "while this screen shows room X, be connected to room X". Without the cleanup, navigating between rooms leaves every old socket open.

### Q51. Strict Mode in development: what does this print?

```tsx
import { StrictMode, useEffect } from 'react';
import { Text } from 'react-native';

function ChatRoom({ roomId }: { roomId: string }) {
  console.log('render');
  useEffect(() => {
    console.log('connect', roomId);
    return () => console.log('disconnect', roomId);
  }, [roomId]);
  return <Text>{roomId}</Text>;
}

// Mounted once as:
// <StrictMode><ChatRoom roomId="a" /></StrictMode>
```

#### Answer

```text
render
render
connect a
disconnect a
connect a
```

In development, Strict Mode calls component functions twice to expose impure renders, and simulates an unmount and remount right after the first mount: effect, cleanup, effect. In React 19 both render logs appear (React DevTools greys out the second). Production builds do none of this. If an effect breaks when run twice (a duplicate analytics event, a socket that never closes), the effect is missing its cleanup, and Strict Mode found the bug early.

### Q52. Parent and child effects on an update: what does this print?

```tsx
import { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';

function Child({ n }: { n: number }) {
  console.log('render Child', n);
  useEffect(() => {
    console.log('effect Child', n);
    return () => console.log('cleanup Child', n);
  });
  return <Text>{n}</Text>;
}

function Parent() {
  const [n, setN] = useState(0);
  console.log('render Parent', n);
  useEffect(() => {
    console.log('effect Parent', n);
    return () => console.log('cleanup Parent', n);
  });
  return (
    <Pressable onPress={() => setN(1)}>
      <Child n={n} />
    </Pressable>
  );
}

// Mounts, then the user presses once.
```

#### Answer

```text
render Parent 0
render Child 0
effect Child 0
effect Parent 0
render Parent 1
render Child 1
cleanup Child 0
cleanup Parent 0
effect Child 1
effect Parent 1
```

On an update, React first runs every cleanup that needs to run across the whole tree, children first, and only then runs the new effects, children first. So no new effect ever observes a half-torn-down previous state from another component. Effects with no dependency array run after every render, which is rarely what you want in a screen.

### Q53. A key change on the same component: what does this print?

```tsx
import { useEffect, useState } from 'react';
import { TextInput } from 'react-native';

function Field({ userId }: { userId: string }) {
  const [text, setText] = useState(() => {
    console.log('init state for', userId);
    return userId;
  });
  useEffect(() => () => console.log('unmount', userId), [userId]);
  return <TextInput value={text} onChangeText={setText} />;
}

// Renders <Field key={userId} userId={userId} /> with "u1", then with "u2".
```

#### Answer

```text
init state for u1
init state for u2
unmount u1
```

A different `key` tells React it is a different component instance. React renders the new instance first (so its state initialiser runs), then during the commit unmounts the old one, running its cleanup. All state is reset. Without the `key`, React would keep the same instance, the initialiser would not run again, and the input would still show `'u1'` for the new user: a classic bug on a profile screen reused across navigation params. Keys are covered in depth in the Reconciliation, Keys and Fiber topic.

### Q54. A stale closure in an interval: what does this print?

```tsx
import { useEffect, useState } from 'react';
import { Text } from 'react-native';

function Stopwatch() {
  const [seconds, setSeconds] = useState(0);
  console.log('render', seconds);

  useEffect(() => {
    const id = setInterval(() => {
      console.log('tick sees', seconds);
      setSeconds(seconds + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []); // seconds is missing from the dependencies.

  return <Text>{seconds}</Text>;
}

// Mounts, then runs for about 3.5 seconds.
```

#### Answer

```text
render 0
tick sees 0
render 1
tick sees 0
render 1
tick sees 0
```

The effect ran once, in the first render, so its interval callback closed over that render's `seconds`, which is `0` forever. Every tick sets the state to `1`. The first tick changes it and re-renders. The second tick sets the same value; here React called the component once more, saw that nothing changed and bailed out without committing (the caveat from Q48). The third tick bails out without rendering at all. Whether that extra render happens is an implementation detail, so in an interview say "at most one extra render, never an extra commit". What matters is that the display freezes at 1. Fix it with the updater form, `setSeconds((s) => s + 1)`, which needs no captured value. When the callback must read the latest props or state without restarting the interval, keep them in a ref or use `useEffectEvent` (React 19.2). The `react-hooks/exhaustive-deps` lint rule flags this code.

## Problem solving

### Problem 1: Fix the timer loop three ways

This prints `3 3 3`. Make it print `0 1 2` without changing the delay, in three different ways, and say which you would use.

```javascript
for (var i = 0; i < 3; i += 1) {
  setTimeout(() => console.log(i), 100);
}
```

#### Solution

```javascript
// 1. A per-iteration binding: the modern answer.
for (let i = 0; i < 3; i += 1) {
  setTimeout(() => console.log(i), 100);
}

// 2. Capture the value in a new scope (what code did before let).
for (var j = 0; j < 3; j += 1) {
  ((captured) => setTimeout(() => console.log(captured), 100))(j);
}

// 3. Pass the value as an argument: setTimeout forwards extra arguments.
for (var k = 0; k < 3; k += 1) {
  setTimeout((value) => console.log(value), 100, k);
}
```

Use `let`. The other two show you understand *why* it works: each callback needs its own binding or its own copy of the value. (In an app on Android `1` and `2` can swap, because the three timers are due in the same millisecond.) In React the equivalent bug is a callback created once that reads state from the first render, and the equivalent fix is a functional update or a ref.

### Problem 2: Make the uploads finish before "done"

The screen shows "done" before any upload finishes. Rewrite `uploadAll` so it (a) uploads one at a time, and (b) uploads all at once but still waits, with "done" printed last in both versions. Say which you would ship for 30 photos on a mobile connection.

```javascript
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const upload = async (name) => {
  await sleep(10);
  console.log('uploaded', name);
};

async function uploadAll(names) {
  names.forEach(async (name) => {
    await upload(name);
  });
  console.log('done');
}
```

#### Solution

```javascript
// (a) Sequential: one request in flight, predictable order, slowest overall.
async function uploadAllSequential(names) {
  for (const name of names) {
    await upload(name);
  }
  console.log('done');
}

// (b) Parallel: every request starts now; done waits for the slowest.
async function uploadAllParallel(names) {
  await Promise.all(names.map((name) => upload(name)));
  console.log('done');
}
```

For 30 photos, neither: sequential wastes the connection, and 30 parallel uploads compete for bandwidth and memory, so all of them finish late and a single failure rejects the lot while the rest keep going. Ship a pool with a limit of two to four (the `mapWithConcurrency` problem in the JavaScript Coding Problems topic), report per-photo progress, retry failures individually, and persist the queue so uploads survive the app being backgrounded.

### Problem 3: Fix the stale interval

The `Stopwatch` from Q54 freezes at 1. Fix it so it counts every second, without restarting the interval on every tick, and add a `step` prop that can change while it runs.

#### Solution

```tsx
import { useEffect, useEffectEvent, useState } from 'react';
import { Text } from 'react-native';

function Stopwatch({ step = 1 }: { step?: number }) {
  const [seconds, setSeconds] = useState(0);

  // Reads the latest `step` without being a dependency of the effect (React 19.2+).
  const onTick = useEffectEvent(() => {
    setSeconds((s) => s + step); // Updater: no captured `seconds`.
  });

  useEffect(() => {
    const id = setInterval(() => onTick(), 1000);
    return () => clearInterval(id);
  }, []); // The interval is created once and cleared on unmount.

  return <Text>{seconds}</Text>;
}
```

The updater form removes the need to read `seconds` at all. `useEffectEvent` gives the interval a function that always sees the latest props without adding `step` to the dependencies, which would restart the interval each time `step` changes. Before React 19.2, the same effect was written with a ref kept up to date in its own effect (`stepRef.current = step`). For a stopwatch that must stay accurate when the JS thread is busy or the app is backgrounded, store the start time and compute `Date.now() - startedAt` on each tick instead of counting ticks.

## Recap

- One thread: a task runs to completion, then **all** microtasks drain, then the next task. Timers are minimum delays.
- Promise executors run synchronously; `then`, `catch`, `finally` and code after `await` always run later as microtasks.
- An `async` function is synchronous until its first `await`; `async` does not mean "off the JS thread".
- A promise settles once; `catch` that returns recovers the chain; `finally` passes the outcome through unless it throws.
- `forEach` ignores async callbacks; use `for...of` with `await` or `Promise.all`. Inside `try`, use `return await`.
- Closures capture variables; `let` in a loop header gives each iteration its own binding; React renders capture their own state snapshot.
- `var` hoists as `undefined`, function declarations hoist whole, `let`/`const`/`class` throw in the temporal dead zone.
- `this` comes from the call site, arrows take it from where they were written, and `bind` is permanent.
- `+` concatenates when a string is involved; `==` converts, `===` does not; `Object.is` is what React uses.
- React renders parents first, runs effects children first, runs layout effects before passive ones, runs all cleanups before new effects, batches updates everywhere, and in Strict Mode development renders twice and replays effects once.
