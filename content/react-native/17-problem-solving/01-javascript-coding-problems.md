---
title: JavaScript Coding Problems
summary: Twenty-nine coding problems solved in TypeScript, from the utility functions React Native interviews love (debounce, throttle, deep clone, promise pool, retry, LRU cache, event emitter) to the classic algorithm set, with the JavaScript cost model that decides whether an answer is O(n) or quietly O(n²).
level: core
tags: [javascript, typescript, coding, algorithms, data-structures, async, promises, live-coding]
checked: 2026-12-23
---

## Overview

A React Native coding round comes in one of two flavours, and many companies mix them in a single 45 to 60 minute slot.

1. **Utility problems.** "Implement `debounce`." "Write a function that runs at most three promises at a time." "Build a small LRU cache." "Write a typed event emitter." These come from the web front-end interview tradition and test whether you understand closures, timers, promises and the event loop well enough to build the tools a mobile app uses every day: search-as-you-type, image prefetching, request retries, analytics batching.
2. **Classic algorithm problems.** Hashing, two pointers, sliding windows, stacks, intervals, heaps, graphs and a little dynamic programming, written in TypeScript instead of Swift or Kotlin.

What makes it a *JavaScript* round is the cost model and the traps. An interviewer who writes TypeScript daily will notice at once if you sort numbers with a bare `sort()`, use `shift()` as a queue in a BFS, or build a 2D grid with `Array(n).fill([])`. They will also notice whether your async utilities clean up their timers, handle rejection, and can be cancelled.

Every problem below has a statement, the approach and complexity in the open, a collapsed solution, and the follow-ups interviewers ask next. Cover the solution, set a timer (15 minutes for the easier problems, 25 for the rest), and talk while you type. The solutions are TypeScript in strict mode and use only standard language features and globals that a React Native 0.89 app has (newer syntax such as private `#fields` is compiled by the React Native Babel preset where the engine needs it), so you can paste them into a project, a Jest test or a `node` script. (React Native's own type definitions do not declare `queueMicrotask` and `performance`, so a project may need a one-line `declare`.)

> [!NOTE]
> **Coming from Flutter or iOS:** JavaScript has one thread for your code, just like a Dart isolate, and an event loop with a microtask queue, just like Dart's. A `Promise` is a Dart `Future` or a Swift `Task` value that has already started. What is missing compared with Swift and Dart is a standard library of data structures: there is no heap, deque or sorted map. You will write a small heap and a head-index queue yourself, and saying that out loud is part of the answer.

## How to run a coding round in TypeScript

1. **Clarify (2 minutes).** Input size, empty input, duplicates, negative numbers, and for utilities the behaviour at the edges: "Should the debounced function also fire on the leading edge?", "If one task in the pool fails, do the others keep running?", "Is the cache shared across screens?".
2. **Work an example by hand (1 minute).** One normal case and one edge case, written as comments.
3. **State the approach and the Big O before typing.** "One pass with a `Map` from value to index: O(n) time, O(n) space."
4. **Type the signature first.** A good generic signature (`debounce<A extends unknown[]>(fn: (...args: A) => void, wait: number)`) shows TypeScript fluency in ten seconds and keeps the rest of the code honest. Avoid `any`; use `unknown` and narrow.
5. **Write small pieces with clear names**, then **test out loud**: walk your examples through the code, then run them if the environment allows (`console.log` plus a comment with the expected value is enough).
6. **Follow-ups.** Cancellation, cleanup, memory growth, ordering, behaviour when the JS thread is busy, and how you would test it with fake timers.

```mermaid
flowchart LR
  A["Clarify edges and size"] --> B["Example by hand"]
  B --> C["Approach and Big O"]
  C --> D["Typed signature"]
  D --> E["Code in small pieces"]
  E --> F["Test out loud, then run"]
  F --> G["Follow-ups: cancel, cleanup, memory"]
```

> [!TIP]
> For utility problems, interviewers grade the *contract* as much as the code. Before you type, say what the function guarantees: "The returned function delays the call until `wait` ms have passed without another call. It uses the arguments of the last call. It exposes `cancel` and `flush`, and it never fires after `cancel`." A clear contract turns most follow-ups into one-line changes.

> [!SENIOR]
> Seniors mention testability and lifecycle without being asked: injecting a clock (`now: () => number`) instead of calling `Date.now()` inside a rate limiter, returning an unsubscribe function from every subscription, accepting an `AbortSignal` in anything that waits, and saying where the utility lives in a React Native app (a module-level singleton, a hook, or a store) and who owns its cleanup. One sentence each; do not let it eat the coding time.

## How it works under the hood

You need the cost model of the built-in types. These facts decide whether your solution is O(n) or O(n²).

### Arrays

A JavaScript array is an object with integer-like keys and a `length`. Engines, Hermes included, store dense arrays of similar values in contiguous memory, so indexing is O(1). `push` and `pop` are amortised O(1). `shift`, `unshift` and `splice` in the middle move every later element, so they are O(n). **There is no deque**: a BFS that calls `queue.shift()` in a loop can become O(n²). Use an array plus a `head` index instead.

Arrays can have **holes**. `new Array(3)` has length 3 and no elements, and `map` skips holes, so `new Array(3).map(() => 0)` is still three holes. Use `Array.from({ length: 3 }, () => 0)` or `new Array(3).fill(0)`.

`fill` with an object fills every slot with **the same reference**. `Array(3).fill([])` is three references to one array, so pushing into row 0 changes every row. Build grids with `Array.from({ length: rows }, () => new Array(cols).fill(0))`.

### Strings

Strings are immutable sequences of **UTF-16 code units**. `s.length` and `s[i]` work on code units, so an emoji outside the Basic Multilingual Plane has length 2 and `s[0]` is half of it. Iterating with `for...of` or spreading (`[...s]`) walks **code points**, which keeps surrogate pairs together but still splits a family emoji or a flag into several pieces. User-perceived characters (grapheme clusters) need `Intl.Segmenter` where the engine provides it; check support on your Hermes version before relying on it in production.

Because strings are immutable, `s[i] = 'x'` never changes the string: it throws a `TypeError` in strict mode and is silently ignored without it. Convert to an array when you need to mutate (`const chars = [...s]`), then `join('')`. Repeated `+=` in a loop is fine in practice (engines use ropes or builders), but `parts.push(...)` plus `join` reads better and is predictable.

### Objects, Map and Set

| Need | Use | Why |
| --- | --- | --- |
| Hash map with arbitrary keys | `Map` | Any key type (objects compared by identity), `size` in O(1), insertion-ordered iteration, no prototype keys |
| Hash set | `Set` | Same rules as `Map` |
| Fixed record or JSON shape | Plain object | Literal syntax, serialisable |
| Cache keyed by objects, no leak | `WeakMap` | Entries disappear when the key object is collected |

Plain objects coerce keys to strings: `obj[1]` and `obj['1']` are the same slot, and an object key becomes `"[object Object]"`. Their iteration order is also surprising: integer-like keys come first in ascending order, then string keys in insertion order. A `Map` iterates strictly in insertion order, which is exactly what an LRU cache needs.

### Numbers

Every `number` is an IEEE 754 double. Integers are exact only up to `Number.MAX_SAFE_INTEGER` (2^53 − 1). There is no integer division: use `Math.floor(a / b)` for non-negative values and `Math.trunc` to round towards zero. Bitwise operators (`|`, `>>`, `~~`) convert to **32-bit** integers, so `(mid = (lo + hi) >> 1)` is fine for indices but wrong for values above 2^31. `BigInt` exists for exact large integers, but it cannot be mixed with `number` in arithmetic.

### Sorting

`Array.prototype.sort` sorts **in place** and, without a comparator, compares elements **as strings**. `[10, 9, 1].sort()` gives `[1, 10, 9]`. Always pass `(a, b) => a - b` for numbers and `a.localeCompare(b)` (or a plain `<` comparison) for strings. The specification has required a **stable** sort since ES2019, so sorting by a secondary key first and the primary key second works, though a single comparator that compares both keys is clearer.

### Complexity table

| Operation | Cost | Note |
| --- | --- | --- |
| `arr[i]`, `push`, `pop` | O(1), push amortised | Dense arrays |
| `shift`, `unshift`, `splice(i, …)` | O(n) | Moves later elements |
| `includes`, `indexOf`, `find` | O(n) | Linear scan |
| `slice`, spread `[...arr]`, `concat` | O(n) | New array |
| `sort` | O(n log n) | In place, string order by default |
| `map.get/set/has/delete`, `set.has` | O(1) average | Hash table |
| `Object.keys(obj)` | O(k) | Allocates an array |
| `s.length`, `s[i]`, `s.charCodeAt(i)` | O(1) | Code units |
| `s.slice`, `s.split`, `s + t` | O(n) | New string |
| `JSON.stringify` | O(size) | Often used as a cache key; not free |
| `structuredClone` | O(size) | Global since React Native 0.89 |

```mermaid
flowchart TD
  A["Need a lookup table?"] --> B{"Keys are strings and shape is fixed?"}
  B -->|"Yes"| C["Plain object or Record"]
  B -->|"No"| D{"Keys are objects that may be released?"}
  D -->|"Yes"| E["WeakMap"]
  D -->|"No"| F["Map: any key, ordered, O(1) size"]
```

## Code examples

### A toolkit you will reach for in every round

```typescript
// Counting: Map keeps insertion order and accepts any key type.
const words = ['swift', 'kotlin', 'swift', 'dart', 'kotlin', 'swift'];
const counts = new Map<string, number>();
for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);

// Sort by count descending, then alphabetically. Copy first: sort mutates.
const ranked = [...counts].sort(([a, ca], [b, cb]) => cb - ca || a.localeCompare(b));
console.log(ranked.map(([word]) => word)); // [ 'swift', 'kotlin', 'dart' ]

// Numbers need a comparator.
console.log([10, 9, 1].sort((a, b) => a - b)); // [ 1, 9, 10 ]

// 2D grid with independent rows.
const grid = Array.from({ length: 2 }, () => new Array<number>(3).fill(0));
grid[0][0] = 1; // Only row 0 changes.

// Character codes: compare and index with numbers, not strings.
const code = 'c'.charCodeAt(0) - 'a'.charCodeAt(0); // 2

// Integer maths.
const mid = Math.floor((3 + 8) / 2); // 5
const big = 2n ** 64n; // BigInt: exact, but cannot mix with number.
```

### A queue that is O(1) per operation

```typescript
/** Array plus head index: enqueue and dequeue are O(1). Compacts when half is dead. */
export class Queue<T> {
  #items: T[] = [];
  #head = 0;

  get size(): number {
    return this.#items.length - this.#head;
  }

  enqueue(value: T): void {
    this.#items.push(value);
  }

  dequeue(): T | undefined {
    if (this.size === 0) return undefined;
    const value = this.#items[this.#head];
    this.#head += 1;
    // Drop consumed slots now and then so memory does not grow without bound.
    if (this.#head > 1024 && this.#head * 2 > this.#items.length) {
      this.#items = this.#items.slice(this.#head);
      this.#head = 0;
    }
    return value;
  }
}
```

### A binary heap you can write in five minutes

JavaScript has no priority queue. Interviewers expect you to either write one or say clearly that you would and use a sort for the first version.

```typescript
/** Binary heap ordered by `less`. With (a, b) => a < b it is a min-heap. */
export class Heap<T> {
  #items: T[] = [];
  readonly #less: (a: T, b: T) => boolean;

  constructor(less: (a: T, b: T) => boolean) {
    this.#less = less;
  }

  get size(): number {
    return this.#items.length;
  }

  peek(): T | undefined {
    return this.#items[0];
  }

  push(value: T): void {
    this.#items.push(value);
    this.#siftUp(this.#items.length - 1);
  }

  pop(): T | undefined {
    const items = this.#items;
    if (items.length === 0) return undefined;
    const top = items[0];
    const last = items.pop() as T;
    if (items.length > 0) {
      items[0] = last;
      this.#siftDown(0);
    }
    return top;
  }

  #siftUp(index: number): void {
    const items = this.#items;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.#less(items[index], items[parent])) return;
      [items[index], items[parent]] = [items[parent], items[index]];
      index = parent;
    }
  }

  #siftDown(index: number): void {
    const items = this.#items;
    for (;;) {
      const left = 2 * index + 1;
      const right = left + 1;
      let best = index;
      if (left < items.length && this.#less(items[left], items[best])) best = left;
      if (right < items.length && this.#less(items[right], items[best])) best = right;
      if (best === index) return;
      [items[index], items[best]] = [items[best], items[index]];
      index = best;
    }
  }
}
```

### Binary search: lower bound

```typescript
/** First index whose value is >= target, or arr.length. O(log n). */
export function lowerBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length; // Half-open range [lo, hi).
  while (lo < hi) {
    const mid = (lo + hi) >>> 1; // Unsigned shift: safe for any array index.
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

console.log(lowerBound([1, 3, 3, 5], 3)); // 1
console.log(lowerBound([1, 3, 3, 5], 6)); // 4
```

### Testing your answer quickly

In a shared editor, `console.log(actual, '// expected', expected)` is enough. In a real project, a Jest test with fake timers covers timing utilities without waiting (Jest setup is covered in the Unit Testing with Jest topic):

```typescript
import { debounce } from './debounce';

test('debounce fires once with the last arguments', () => {
  jest.useFakeTimers();
  const spy = jest.fn();
  const search = debounce(spy, 300);

  search('r');
  search('re');
  jest.advanceTimersByTime(299);
  expect(spy).not.toHaveBeenCalled();

  jest.advanceTimersByTime(1);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy).toHaveBeenCalledWith('re');
  jest.useRealTimers();
});
```

## Pitfalls and interview traps

> [!TRAP]
> **Sorting numbers without a comparator.** `sort()` compares strings, so `[10, 9, 1].sort()` is `[1, 10, 9]`. It also mutates the array you were given, which can break the caller or a React state value. Copy first (`[...arr].sort(...)`) and always pass a comparator.

> [!TRAP]
> **`shift()` as a queue.** Each call moves every node still waiting, so a BFS that has thousands of nodes queued at once pays that cost on every step, up to O(n²) in total. Use a head index or the `Queue` class above.

> [!TRAP]
> **`Array(n).fill([])` and `Array(n).fill({})`.** Every slot holds the same object. Use `Array.from({ length: n }, () => [])`.

> [!TRAP]
> **`for...in` over an array.** It iterates string keys, includes inherited enumerable properties and gives you `"0"`, not `0`. Use `for...of`, a classic `for` loop, or `entries()`.

> [!TRAP]
> **Objects as hash maps with non-string keys.** `seen[[1, 2]]` uses the key `"1,2"` and `seen[{}]` uses `"[object Object]"`. Use a `Map`, or build an explicit string key such as `` `${row},${col}` ``.

> [!TRAP]
> **Debounce and throttle that lose `this` or the latest arguments.** A version that stores the first call's arguments, or that is created inside a component render so every render gets a new timer, passes a quick test and fails in the app. The hook version is covered in the React Hooks Coding Problems topic.

> [!WARNING]
> **Unbounded caches and listeners.** A `memoize` with no size limit, or an emitter whose subscribers never unsubscribe, is a memory leak in an app that stays open for hours. Every cache in an answer should have a limit or a TTL, and every subscription should return an unsubscribe function.

> [!WARNING]
> **Deep recursion.** A recursive DFS on input you do not control can throw `RangeError: Maximum call stack size exceeded`. The limit depends on the engine and the native stack of the JS thread, so do not quote a number. Say "for unbounded depth I would switch to an explicit stack" and show the iterative version when the interviewer asks.

## Interview questions

### Q1. Why does `[10, 9, 1].sort()` return `[1, 10, 9]`, and what do you write instead?

Without a comparator, `sort` converts every element to a string and compares UTF-16 code units, so `"10"` sorts before `"9"` because `"1"` is less than `"9"`. It also sorts in place and returns the same array. For numbers I write `[...values].sort((a, b) => a - b)`: the copy protects the caller, and the comparator returns a negative, zero or positive number. For several keys I chain them with `||`, for example `(a, b) => b.count - a.count || a.name.localeCompare(b.name)`. `toSorted` is the non-mutating ES2023 method; React Native adds it at runtime where the engine lacks it, but its default TypeScript `lib` does not include it, so copy and sort is the choice that works everywhere. The specification requires a stable sort since ES2019, so equal elements keep their relative order.

### Q2. What does `length` count in a JavaScript string, and how do you iterate characters safely?

`length` counts UTF-16 code units, not characters. A string is immutable, and indexing with `s[i]` is O(1) but returns a code unit, so an emoji like a thumbs-up is two units and `s[0]` gives you half a surrogate pair. `for...of` and the spread operator iterate code points, which keeps surrogate pairs together. That is still not what a user sees as one character: a flag or a family emoji is several code points. For user-perceived characters you need grapheme segmentation with `Intl.Segmenter`, which I would check is available on the target Hermes build. In an algorithm round I ask "can I assume ASCII?" and, if yes, work with `charCodeAt` and fixed-size arrays of counters, which is fastest and avoids the question entirely.

### Q3. Object or `Map` for a hash table in a coding answer?

`Map` by default. It accepts any key type, compares object keys by identity, has an O(1) `size`, iterates in insertion order and has no prototype keys to collide with, so a key called `"constructor"` cannot surprise you. A plain object coerces keys to strings, orders integer-like keys first, and needs `Object.keys(obj).length`, which allocates, to get a size. I use plain objects for fixed shapes and JSON, and `Record<string, T>` types when the data crosses a network boundary. For a cache keyed by objects that should not keep them alive, I use a `WeakMap`.

### Q4. What does `shift` cost, and how do you implement a queue?

`shift` removes the first element and moves every other element down one slot, so it is O(n). In a BFS that does it once per node, the algorithm becomes O(n²) when many nodes wait at once. JavaScript has no deque, so I keep an array and a `head` index: enqueue is `push`, dequeue reads `items[head++]`. If the queue lives a long time, I compact it occasionally by slicing off the consumed part. For a short-lived queue inside one function, the array plus index is enough and I say that the consumed slots are released when the function returns.

### Q5. What number pitfalls matter in coding rounds?

Every number is a double. Integers are exact up to 2^53 − 1, so summing millisecond timestamps or multiplying large counts can lose precision silently instead of overflowing. There is no integer division, so I use `Math.floor` or `Math.trunc` explicitly. Bitwise operators convert to signed 32-bit integers, which makes `x | 0` and `>> 1` wrong for values above about two billion; for array midpoints I use `(lo + hi) >>> 1`, which is safe for any valid index. `0.1 + 0.2 !== 0.3`, so money is stored in minor units as integers. `NaN !== NaN`, so I use `Number.isNaN`. And `BigInt` exists for exact large integers but cannot be mixed with `number`.

### Q6. Debounce versus throttle: what is the difference, and where do you use each in a React Native app?

Debounce waits until calls stop for a quiet period, then runs once with the last arguments. Throttle runs at most once per interval while calls keep coming. Debounce fits "act when the user has finished": search-as-you-type, saving a draft, validating a field. Throttle fits "keep up, but not on every event": reporting scroll position to analytics, sending typing indicators in a chat, updating a map camera from a stream of location updates. On the UI side, anything that has to track a gesture frame by frame should not be throttled on the JS thread at all; it belongs in a Reanimated worklet on the UI thread, which is covered in the Reanimated and Worklets topic.

### Q7. How do you test a debounce, throttle or retry function without waiting real time?

Two techniques. Jest's fake timers replace `setTimeout` and friends, so `jest.advanceTimersByTime(300)` runs everything due in the next 300 ms instantly; with promises in the mix I use `await jest.advanceTimersByTimeAsync(...)` so microtasks between timers run too. The second technique is design: utilities that compare times take an injected `now: () => number`, and retry takes an injected `random` so the jitter is deterministic in tests. Injection is better for pure logic like a token bucket; fake timers are better when the code really schedules timers. I always assert both the call count and the arguments.

### Q8. What is the difference between `structuredClone`, `JSON.parse(JSON.stringify(x))` and a hand-written deep clone?

The JSON round trip drops `undefined`, functions and symbols, turns `Date` into a string, `Map` and `Set` into `{}`, `NaN` and `Infinity` into `null`, and throws on cycles. `structuredClone` uses the structured clone algorithm: it handles cycles, `Date`, `Map`, `Set`, typed arrays and `RegExp`, but it throws on functions and does not keep class prototypes, so a class instance comes back as a plain object. It is a global in React Native since 0.89. A hand-written clone is for when you need control: keeping prototypes, skipping some fields, or cloning on an older runtime. In app code I rarely deep clone at all; immutable updates that copy only the changed path are cheaper and keep structural sharing, which is what React's change detection relies on.

### Q9. Why limit concurrency instead of calling `Promise.all` on everything?

`Promise.all(items.map(load))` starts every request at once. The native HTTP layer does not open hundreds of connections (OkHttp on Android runs at most five requests per host by default); it queues the rest in an order you do not control, so the first screen's requests can wait behind prefetching. You also risk a burst of memory for responses and hitting server rate limits. A pool with a limit of four to eight keeps the pipe full without flooding it, and lets you put user-visible work first. The implementation is a few workers that pull the next index from a shared counter, which is safe because JavaScript runs one piece of code at a time and there is no `await` between reading and incrementing the counter. I also decide the failure policy up front: fail fast and stop pulling, or collect every result with `allSettled` semantics.

### Q10. What is exponential backoff with jitter, and why does the jitter matter?

Exponential backoff waits longer after each failure, for example 200 ms, 400 ms, 800 ms, capped at some maximum. Without jitter, every client that failed at the same moment retries at the same moment, so a server that was recovering gets the same spike again and again: the thundering herd. Full jitter picks a random delay between zero and the backoff cap, which spreads retries out. On mobile I add three rules: only retry errors that can succeed later (timeouts, connection failures, 408, 429 and 5xx, waiting at least `Retry-After` when it is sent), never retry non-idempotent requests unless they carry an idempotency key, and stop when the screen goes away by passing an `AbortSignal`.

### Q11. How do you cancel async work in JavaScript?

Promises themselves cannot be cancelled; you cancel the work behind them. The standard tool is `AbortController`: the caller creates a controller, passes `controller.signal` down, and calls `abort()`. `fetch` rejects when its signal aborts, with an `AbortError` in React Native's own `fetch` and a `FetchError` in Expo's, so I check `signal.aborted` rather than the error name. My own utilities such as `sleep` and `retry` listen for the `abort` event, clear their timers and reject. In React the controller usually lives in an effect, and the effect's cleanup calls `abort()`. I also check `signal.aborted` after the last `await`, before setting state, because a response that has already arrived could otherwise overwrite newer state. For work that cannot be interrupted, the fallback is a flag or a request id that makes the result be ignored when it arrives.

### Q12. When do you switch from recursion to iteration?

When the depth depends on input I do not control. Recursion depth is limited by the JS thread's native stack and the engine's own limits, and exceeding it throws a `RangeError`. For a balanced tree of depth 20 recursion is clearer and fine. For a linked list, a comment thread that could be thousands deep, or a flood fill on a large grid, I use an explicit stack or queue. Iteration also makes it easy to stop part way, yield to the event loop between chunks, or report progress, which matters on a single JS thread.

### Q13. How strict should the types be in a live-coding answer?

Strict enough to show you can, not so ambitious that typing eats the time. I always write generic signatures (`<T, K extends PropertyKey>`), use `unknown` instead of `any` and narrow it, mark inputs `readonly` when I do not mutate them, and return `T | undefined` rather than a magic value. I avoid clever conditional types unless the problem is about types, such as a typed `curry` or event emitter, where they are the point. If a cast is needed, I put it in one place with a comment that says why it is safe.

### Q14. Why does `this` break when you debounce a method, and does it matter in React Native?

A debounce written with arrow functions calls `fn(...args)` with no receiver, so if `fn` was `obj.method`, `this` is `undefined` in strict mode. The fix is to write the wrapper as a `function` that captures `this` and calls `fn.apply(this, args)`, typed with `ThisParameterType<F>`. In modern React Native code it rarely matters: components are functions and the callbacks we debounce are closures, not methods. It matters for class-based services, for example a debounced `save` method on a repository class, where I would bind in the constructor or use a class field arrow function.

### Q15. When do you write these utilities yourself, and when do you import a library?

In an interview I write them, because that is the exercise. In production I prefer a well-tested library for anything with edge cases, such as `debounce` with leading, trailing and `maxWait`, or deep equality, but bundle size matters on mobile. Metro has historically not tree-shaken unused exports the way web bundlers do, so importing the whole of a large utility library pulls all of it into the bundle, which means a larger download and more module code to run at startup. I import per-function paths or pick a smaller modern library, and I keep a short list of approved utilities in the shared package so teams do not ship three different `debounce` implementations.

### Q16. How do you keep algorithmic work from causing jank in a React Native app?

Everything in this page runs on the JS thread, which also runs React rendering and event handlers. At 60 frames per second a frame is about 16 ms, so a 200 ms sort or a big JSON transform freezes touches and JS-driven animations. First I make the work cheaper: the right data structure, memoising derived data, doing it once on the server. Then I move it: chunk it across tasks so input can be handled in between, run it on a worklet runtime, or put it in native code behind a Turbo Native Module. The options are covered in the Offloading Work, Worklets and Background Tasks topic. The senior part is measuring first with the DevTools Performance panel rather than guessing.

## Problem solving

### Timing utilities

### Problem 1: Debounce with cancel and flush

Write `debounce(fn, wait)`. The returned function delays calling `fn` until `wait` ms have passed since the last call, then calls it with the latest arguments. Add `cancel()` (drop the pending call) and `flush()` (run the pending call now).

```typescript
const search = debounce((q: string) => console.log('search', q), 300);
search('r'); search('re'); search('rea');
// About 300 ms after the last call: search rea
```

**Approach.** Keep the timer id and the latest arguments in a closure. Each call clears the old timer and starts a new one.

**Complexity.** O(1) per call, O(1) memory.

#### Solution

```typescript
export type Debounced<A extends unknown[]> = ((...args: A) => void) & {
  cancel(): void;
  flush(): void;
  pending(): boolean;
};

export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  wait: number,
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastArgs: A | undefined;

  const invoke = () => {
    timer = undefined;
    const args = lastArgs as A;
    lastArgs = undefined; // Do not keep arguments alive after the call.
    fn(...args);
  };

  const debounced = ((...args: A) => {
    lastArgs = args;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(invoke, wait);
  }) as Debounced<A>;

  debounced.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    lastArgs = undefined;
  };

  debounced.flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    invoke();
  };

  debounced.pending = () => timer !== undefined;
  return debounced;
}
```

**Notes.** `ReturnType<typeof setTimeout>` keeps the code portable: it is a `number` in React Native and browsers and a `Timeout` object in Node. Clearing `lastArgs` after the call matters when the arguments are large (an event, a list): a closure that holds them keeps them in memory.

**Follow-ups.**

- *Leading edge:* add `{ leading: true }`: call immediately if no timer is running, then ignore calls until the quiet period ends.
- *`maxWait`:* guarantee a call at least every `maxWait` ms during a continuous stream (lodash's option), which turns it into a hybrid of debounce and throttle.
- *Return value:* a debounced function cannot return `fn`'s result synchronously. Return a promise that resolves with the eventual result, and decide what happens to callers whose call was superseded (resolve with the final result, or reject).
- *In a component:* create it once (`useMemo` or a ref) and call `cancel()` in the effect cleanup, otherwise it fires after the screen unmounts.

### Problem 2: Throttle with leading and trailing calls

Write `throttle(fn, interval)`. The first call runs at once. Further calls within the interval are collapsed into one trailing call with the latest arguments, which runs when the interval ends.

**Approach.** Remember when `fn` last ran. If the interval has passed, run now. Otherwise store the arguments and schedule one trailing call for the remaining time, if none is scheduled.

**Complexity.** O(1) per call.

#### Solution

```typescript
export function throttle<A extends unknown[]>(
  fn: (...args: A) => void,
  interval: number,
  now: () => number = () => performance.now(), // Monotonic; injected so tests can control time.
): ((...args: A) => void) & { cancel(): void } {
  let lastRun = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let trailingArgs: A | undefined;

  const run = (args: A) => {
    lastRun = now();
    fn(...args);
  };

  const throttled = (...args: A) => {
    const remaining = interval - (now() - lastRun);
    if (remaining <= 0) {
      // Interval has passed: run now and drop any scheduled trailing call.
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      trailingArgs = undefined;
      run(args);
      return;
    }
    trailingArgs = args; // Latest arguments win.
    if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        const pending = trailingArgs;
        trailingArgs = undefined;
        if (pending) run(pending);
      }, remaining);
    }
  };

  throttled.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    trailingArgs = undefined;
  };
  return throttled;
}

// Calls at 0, 40, 80 and 130 ms with interval 100:
// runs with the 0 ms arguments at 0 ms, the 80 ms arguments at 100 ms,
// and the 130 ms arguments at 200 ms.
```

**Follow-ups.**

- *Why not `Date.now()`?* If the user moves the device clock back an hour, `remaining` becomes more than an hour and the throttle goes silent. A monotonic clock cannot do that.
- *Why not just `setInterval`?* It keeps firing when nothing happens and keeps the JS thread busy.
- *Throttle with `requestAnimationFrame`:* for work that should run at most once per frame, schedule with `requestAnimationFrame` instead of a fixed interval.
- *Timer drift:* timers run no earlier than requested but can run late when the JS thread is busy, so compute `remaining` from the clock, as here, rather than assuming the previous timer was on time.

### Problem 3: Abortable sleep and a timeout wrapper

Write `sleep(ms, signal?)` that resolves after `ms` and rejects early if the signal aborts. Then write `withTimeout(run, ms)` that calls `run(signal)` and rejects with a `TimeoutError` if it takes longer than `ms`, aborting the underlying work.

**Approach.** A promise around `setTimeout`, plus an `abort` listener that clears the timer. For the timeout, own an `AbortController`, race the work against the timer, and when the timer fires reject first, then abort.

**Complexity.** O(1).

#### Solution

```typescript
export function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort); // No listener leak.
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class TimeoutError extends Error {
  name = 'TimeoutError';
  constructor(ms: number) {
    super(`Timed out after ${ms} ms`);
  }
}

export async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(ms)); // First, or the work's own AbortError can win the race.
      controller.abort(); // Stop the real work, not just stop waiting for it.
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer); // Always clear, on success and on failure.
  }
}

// Usage: const user = await withTimeout((signal) => fetch(url, { signal }).then((r) => r.json()), 5000);
```

**Notes.** The common wrong answer races the promise against a timer and forgets both cleanups: the timer keeps the process (or a test) alive, and the request keeps running and may update state after the caller gave up. `signal.reason` is checked with a fallback because older `AbortController` polyfills do not set it.

**Follow-ups.** Combine a caller's signal with the timeout (listen to both and abort the inner controller on either). Distinguish a timeout from a user cancellation in the error type, because analytics and retry policies treat them differently.

### Problem 4: Retry with exponential backoff and jitter

Write `retry(task, options)` that calls `task(attempt)` and retries on failure up to `retries` times, waiting a random delay between 0 and `min(maxMs, baseMs × 2^attempt)` between attempts. Support `shouldRetry` and an `AbortSignal`.

**Approach.** A loop with `try`/`await`/`catch`. On failure, stop if attempts are exhausted, the signal aborted, or the error is not retryable; otherwise sleep with the abortable `sleep` from Problem 3.

**Complexity.** O(retries) attempts; the delays dominate.

#### Solution

```typescript
export type RetryOptions = {
  retries: number; // Retries after the first attempt.
  baseMs: number;
  maxMs: number;
  signal?: AbortSignal;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  random?: () => number; // Injected for deterministic tests.
};

export async function retry<T>(
  task: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const { retries, baseMs, maxMs, signal, shouldRetry = () => true, random = Math.random } = options;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await task(attempt); // `return await` so the catch sees the rejection.
    } catch (error) {
      const exhausted = attempt >= retries;
      if (exhausted || signal?.aborted || !shouldRetry(error, attempt)) throw error;
      const cap = Math.min(maxMs, baseMs * 2 ** attempt);
      await sleep(random() * cap, signal); // Full jitter.
    }
  }
}

// Example policy for HTTP: retry 408, 429 and 5xx, never other 4xx.
// Anything that is not an HttpError counts as a network failure here, so parse the body
// outside `task`, or a JSON error would be retried too.
class HttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}
const isRetryable = (error: unknown) =>
  !(error instanceof HttpError) || error.status === 408 || error.status === 429 || error.status >= 500;
```

**Notes.** `return await` inside `try` is required: `return task(attempt)` would return the promise before it settles and the `catch` would never see a rejection. Say this; it is a classic follow-up.

**Follow-ups.**

- *`Retry-After`:* when the server sends it, wait at least that long instead of the computed delay.
- *Idempotency:* only retry a `POST` if it carries an idempotency key the server deduplicates on.
- *Offline:* do not burn retries while the device is offline; wait for connectivity (for example via NetInfo or TanStack Query's `onlineManager`) and then retry.
- *Budget:* cap total time as well as attempts, so a user never waits a minute for a spinner.

### Problem 5: A token bucket rate limiter

Write a `TokenBucket(capacity, refillPerSecond, now)` with `tryRemove(cost = 1): boolean`. Use it to cap analytics events or client-side API calls. The clock is injected.

**Approach.** Store the token count and the last refill time. On every call, add `elapsed × rate` tokens up to capacity, then try to take `cost`.

**Complexity.** O(1) time and memory.

#### Solution

```typescript
export class TokenBucket {
  #tokens: number;
  #lastRefill: number;
  readonly #capacity: number;
  readonly #perMs: number;
  readonly #now: () => number;

  constructor(capacity: number, refillPerSecond: number, now: () => number = () => performance.now()) {
    this.#capacity = capacity;
    this.#tokens = capacity; // Start full: allow an initial burst.
    this.#perMs = refillPerSecond / 1000;
    this.#now = now;
    this.#lastRefill = now();
  }

  tryRemove(cost = 1): boolean {
    this.#refill();
    if (this.#tokens < cost) return false;
    this.#tokens -= cost;
    return true;
  }

  #refill(): void {
    const time = this.#now();
    const elapsed = Math.max(0, time - this.#lastRefill); // Guard against clocks going backwards.
    this.#tokens = Math.min(this.#capacity, this.#tokens + elapsed * this.#perMs);
    this.#lastRefill = time;
  }
}

let fakeTime = 0;
const bucket = new TokenBucket(2, 1, () => fakeTime);
console.log(bucket.tryRemove(), bucket.tryRemove(), bucket.tryRemove()); // true true false
fakeTime = 1000;
console.log(bucket.tryRemove()); // true: one token refilled in one second
```

**Notes.** `performance.now()` is monotonic, unlike `Date.now()`, which jumps when the user changes the device clock. That is the right default for measuring intervals.

**Follow-ups.** Return the wait time until enough tokens exist instead of `false`, so the caller can schedule. For a fixed window ("100 per minute") compare with a sliding window log; the bucket smooths bursts with O(1) memory.

### Caching and memoisation

### Problem 6: Memoize with a key resolver and a size limit

Write `memoize(fn, { key, maxSize })`. Without `key`, a single argument is the key; several arguments are keyed by `JSON.stringify`. When `maxSize` is set, evict the least recently used entry.

**Approach.** A `Map` from key to result. A `Map` iterates in insertion order, so deleting and re-inserting a key on a hit moves it to the end, and the first key is always the least recently used.

**Complexity.** O(1) per call plus the cost of computing the key.

#### Solution

```typescript
export function memoize<A extends unknown[], R>(
  fn: (...args: A) => R,
  options: { key?: (...args: A) => unknown; maxSize?: number } = {},
): ((...args: A) => R) & { clear(): void } {
  const cache = new Map<unknown, R>();
  const keyOf = options.key ?? ((...args: A) => (args.length === 1 ? args[0] : JSON.stringify(args)));

  const memoized = (...args: A): R => {
    const key = keyOf(...args);
    if (cache.has(key)) {
      const value = cache.get(key) as R; // has() first: the value itself may be undefined.
      if (options.maxSize !== undefined) {
        cache.delete(key); // Refresh recency.
        cache.set(key, value);
      }
      return value;
    }
    const value = fn(...args);
    cache.set(key, value);
    if (options.maxSize !== undefined && cache.size > options.maxSize) {
      cache.delete(cache.keys().next().value); // Oldest entry.
    }
    return value;
  };
  memoized.clear = () => cache.clear();
  return memoized;
}

let calls = 0;
const slowSquare = memoize((n: number) => { calls += 1; return n * n; }, { maxSize: 2 });
slowSquare(2); slowSquare(3); slowSquare(2); slowSquare(4); slowSquare(3);
console.log(calls); // 4: the second slowSquare(3) recomputes because 3 was evicted
```

**Notes.** A single object argument is keyed by identity, which is correct for immutable data and wrong for objects that are mutated in place. `JSON.stringify` as a default key is convenient but slow for large arguments, depends on property order, and cannot tell `undefined`, `null` and `NaN` apart inside the argument list.

**Follow-ups.** Use a `WeakMap` when the argument is an object and the cache should not keep it alive. Contrast with `useMemo`, which caches only the last result for one component instance, and with the React Compiler, which inserts that kind of memoisation automatically (covered in the Memoization and the React Compiler topic).

### Problem 7: Cache async results and share in-flight requests

Write `cachedFetcher(load, ttlMs)`. Concurrent calls for the same key share one request, however long it takes. Successful results are reused for `ttlMs` after they arrive. A failed request is not cached.

**Approach.** Cache the *promise*, not the value, at the moment the request starts. That single decision gives you in-flight deduplication for free. Remove the entry if the promise rejects.

**Complexity.** O(1) per call.

#### Solution

```typescript
export function cachedFetcher<K, V>(
  load: (key: K) => Promise<V>,
  ttlMs: number,
  now: () => number = Date.now,
) {
  type Entry = { promise: Promise<V>; loadedAt?: number }; // No loadedAt: still in flight.
  const cache = new Map<K, Entry>();

  const isUsable = (entry: Entry) => {
    if (entry.loadedAt === undefined) return true; // Always share a running request.
    const age = now() - entry.loadedAt;
    return age >= 0 && age < ttlMs; // Negative age: the device clock moved back.
  };

  return (key: K): Promise<V> => {
    const hit = cache.get(key);
    if (hit && isUsable(hit)) return hit.promise;

    const entry: Entry = { promise: load(key) };
    cache.set(key, entry);
    entry.promise.then(
      () => {
        entry.loadedAt = now();
      },
      () => {
        // Only evict if a newer request has not replaced this entry meanwhile.
        if (cache.get(key) === entry) cache.delete(key);
      },
    );
    return entry.promise;
  };
}

let requests = 0;
const getUser = cachedFetcher(async (id: string) => {
  requests += 1;
  return { id, name: `User ${id}` };
}, 60_000);
await Promise.all([getUser('7'), getUser('7'), getUser('7')]);
console.log(requests); // 1
```

**Notes.** The rejection handler attached for eviction does not hide the error: callers still receive the rejection because they hold the same promise. Starting the TTL when the request starts is a common bug: a request slower than the TTL is then sent twice. The identity check prevents an old failure from deleting a newer, successful entry.

**Follow-ups.** Stale-while-revalidate (return the stale value and refresh in the background), a maximum size, invalidation by key prefix after a mutation. At that point you are rebuilding TanStack Query, and the senior answer says so: in an app, use the query library; this function is what it does at its core (covered in the TanStack Query and Server State topic).

### Problem 8: LRU cache

Design `LRUCache<K, V>(capacity)` with `get(key)` and `set(key, value)`, both O(1). When full, `set` evicts the least recently used entry.

**Approach.** In JavaScript a `Map` already maintains insertion order, so "move to most recent" is delete plus set, and "least recent" is the first key. If the interviewer forbids relying on that, use a hash map from key to node of a doubly linked list.

**Complexity.** O(1) for both operations, O(capacity) memory.

#### Solution

```typescript
export class LRUCache<K, V> {
  readonly #capacity: number;
  #map = new Map<K, V>();

  constructor(capacity: number) {
    if (capacity < 1) throw new RangeError('capacity must be at least 1');
    this.#capacity = capacity;
  }

  get(key: K): V | undefined {
    if (!this.#map.has(key)) return undefined;
    const value = this.#map.get(key) as V;
    this.#map.delete(key); // Move to the most recent end.
    this.#map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    this.#map.delete(key);
    this.#map.set(key, value);
    if (this.#map.size > this.#capacity) {
      this.#map.delete(this.#map.keys().next().value as K); // Least recently used.
    }
  }
}

/** The version interviewers ask for when Map ordering is "not allowed". */
type Node<K, V> = { key: K; value: V; prev: Node<K, V> | null; next: Node<K, V> | null };

export class LinkedLRUCache<K, V> {
  readonly #capacity: number;
  #nodes = new Map<K, Node<K, V>>();
  #head: Node<K, V> | null = null; // Most recent.
  #tail: Node<K, V> | null = null; // Least recent.

  constructor(capacity: number) {
    this.#capacity = capacity;
  }

  get(key: K): V | undefined {
    const node = this.#nodes.get(key);
    if (!node) return undefined;
    this.#unlink(node);
    this.#pushFront(node);
    return node.value;
  }

  set(key: K, value: V): void {
    const existing = this.#nodes.get(key);
    if (existing) {
      existing.value = value;
      this.#unlink(existing);
      this.#pushFront(existing);
      return;
    }
    const node: Node<K, V> = { key, value, prev: null, next: null };
    this.#nodes.set(key, node);
    this.#pushFront(node);
    if (this.#nodes.size > this.#capacity && this.#tail) {
      const oldest = this.#tail;
      this.#unlink(oldest);
      this.#nodes.delete(oldest.key);
    }
  }

  #unlink(node: Node<K, V>): void {
    if (node.prev) node.prev.next = node.next;
    else this.#head = node.next;
    if (node.next) node.next.prev = node.prev;
    else this.#tail = node.prev;
    node.prev = node.next = null;
  }

  #pushFront(node: Node<K, V>): void {
    node.next = this.#head;
    if (this.#head) this.#head.prev = node;
    this.#head = node;
    if (!this.#tail) this.#tail = node;
  }
}

const lru = new LRUCache<string, number>(2);
lru.set('a', 1); lru.set('b', 2); lru.get('a'); lru.set('c', 3);
console.log(lru.get('b'), lru.get('a')); // undefined 1
```

**Follow-ups.** Size by bytes instead of count (an image cache), add TTL per entry, and make it observable for a React component with `useSyncExternalStore`. On a phone, also clear or shrink caches on memory warnings. On iOS they arrive through `AppState`'s `memoryWarning` event; Android in 0.89 never sends it, so there you need a native `onTrimMemory` hook or a strict size limit.

### Functional utilities

### Problem 9: A typed curry

Write `curry(fn)` so that `curry((a: number, b: number, c: number) => a + b + c)(1)(2)(3)` returns 6 and is fully typed one argument at a time.

**Approach.** At runtime, collect arguments until there are at least `fn.length`, then call `fn`. At the type level, a recursive conditional type peels one parameter at a time.

**Complexity.** O(n²) copying for n parameters, because each step copies the arguments so far; n is tiny in practice.

#### Solution

```typescript
type Curried<A extends unknown[], R> = A extends [infer Head, ...infer Rest]
  ? (arg: Head) => Rest extends [] ? R : Curried<Rest, R>
  : () => R; // No parameters: the runtime still returns a function.

export function curry<A extends unknown[], R>(fn: (...args: A) => R): Curried<A, R> {
  const collect =
    (collected: unknown[]) =>
    (...next: unknown[]): unknown => {
      const args = [...collected, ...next];
      return args.length >= fn.length ? fn(...(args as A)) : collect(args);
    };
  return collect([]) as Curried<A, R>;
}

const add3 = curry((a: number, b: number, c: number) => a + b + c);
console.log(add3(1)(2)(3)); // 6
const addTen = add3(4)(6); // Typed as (arg: number) => number
console.log(addTen(5)); // 15
```

**Notes.** `fn.length` does not count default parameters or a rest parameter, so `curry` cannot know the arity of `(a, b = 1) => …`. Say so and offer an explicit arity argument. The runtime also accepts several arguments at once (`add3(1, 2)(3)`); typing that is possible but costs a lot of type-level code for little benefit.

**Follow-ups.** `compose` and `pipe`, partial application with placeholders, and why currying is rare in React code (closures and hooks cover the same need more readably).

### Problem 10: Flatten a nested array to a given depth

Write `flatten(input, depth = Infinity)` without using `Array.prototype.flat`, plus an iterative version for unbounded depth.

**Approach.** Recursively, push non-arrays and descend into arrays while `depth > 0`. Iteratively, use a stack and push children in reverse order so they pop in the original order.

**Complexity.** O(n) over all elements and nested arrays for the iterative version. The recursive one copies each element once per nesting level, so it is O(n × depth).

#### Solution

```typescript
export type NestedArray<T> = Array<T | NestedArray<T>>;

export function flatten<T>(input: NestedArray<T>, depth = Infinity): Array<T | NestedArray<T>> {
  const out: Array<T | NestedArray<T>> = [];
  for (const item of input) {
    if (Array.isArray(item) && depth > 0) {
      for (const inner of flatten(item, depth - 1)) out.push(inner); // No spread: safe for huge arrays.
    } else {
      out.push(item);
    }
  }
  return out;
}

export function flattenDeep<T>(input: NestedArray<T>): T[] {
  const out: T[] = [];
  const stack: Array<T | NestedArray<T>> = [];
  for (let i = input.length - 1; i >= 0; i -= 1) stack.push(input[i]);
  while (stack.length > 0) {
    const item = stack.pop() as T | NestedArray<T>;
    if (Array.isArray(item)) {
      for (let i = item.length - 1; i >= 0; i -= 1) stack.push(item[i]);
    } else {
      out.push(item);
    }
  }
  return out;
}

console.log(flatten([1, [2, [3, [4]]]], 1)); // [ 1, 2, [ 3, [ 4 ] ] ]
console.log(flattenDeep([1, [2, [3, [4]]]])); // [ 1, 2, 3, 4 ]
```

**Notes.** `out.push(...bigArray)` passes every element as a function argument and can throw a `RangeError` for very large arrays, which is why the loop is used. Neither version skips holes the way `flat` does; mention it if asked.

**Follow-ups.** A generator version (`function* flattenLazy`) that yields without building the whole result, and typing the result precisely for a given depth (TypeScript's own `FlatArray` type does this).

### Problem 11: groupBy and countBy

Write `groupBy(items, keyOf)` returning an object of arrays, and `countBy(items, keyOf)` returning a `Map` of counts. Keep the original order inside each group.

**Approach.** One pass, appending to the group for each key.

**Complexity.** O(n) time, O(n) space.

#### Solution

```typescript
export function groupBy<T, K extends PropertyKey>(
  items: readonly T[],
  keyOf: (item: T) => K,
): Partial<Record<K, T[]>> {
  // No prototype: with `{}`, a key such as "constructor" would find an inherited function.
  const groups: Partial<Record<K, T[]>> = Object.create(null);
  for (const item of items) {
    const key = keyOf(item);
    (groups[key] ??= []).push(item);
  }
  return groups;
}

export function countBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, number> {
  const counts = new Map<K, number>();
  for (const item of items) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

type Ride = { id: string; status: 'requested' | 'active' | 'done'; fare: number };
const rides: Ride[] = [
  { id: 'a', status: 'done', fare: 12 },
  { id: 'b', status: 'active', fare: 8 },
  { id: 'c', status: 'done', fare: 20 },
];
console.log(groupBy(rides, (r) => r.status).done?.map((r) => r.id)); // [ 'a', 'c' ]
console.log(countBy(rides, (r) => r.fare >= 10)); // Map(2) { true => 2, false => 1 }
```

**Notes.** The return type is `Partial<Record<…>>` because a key that never appears has no group; `Record<K, T[]>` would lie and let callers read `undefined` as an array. ES2024 added `Object.groupBy` and `Map.groupBy`; check that your Hermes version supports them before using them in an app.

**Follow-ups.** Group into a `Map` when keys are not strings (dates, objects), and sections for a `SectionList` (`[{ title, data }]` in a chosen order).

### Problem 12: Read and immutably update a value by path

Write `getIn(obj, path)` and `setIn(obj, path, value)` where `path` is an array of keys. `setIn` must not mutate the input and must reuse every untouched branch (structural sharing).

**Approach.** `getIn` walks the path and stops at `null` or `undefined`. `setIn` recurses: copy the current level, replace one key with the result of the recursive call, leave the rest shared.

**Complexity.** O(d × w) for depth d, where w is the width of each copied level.

#### Solution

```typescript
type Key = string | number;

export function getIn(obj: unknown, path: readonly Key[]): unknown {
  let current: unknown = obj;
  for (const key of path) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<Key, unknown>)[key];
  }
  return current;
}

export function setIn<T>(obj: T, path: readonly Key[], value: unknown): T {
  if (path.length === 0) return value as T;
  const [head, ...rest] = path;
  // Create missing levels: an array for numeric keys, an object otherwise.
  const current = (obj ?? (typeof head === 'number' ? [] : {})) as Record<Key, unknown>;
  const copy = (Array.isArray(current) ? [...current] : { ...current }) as Record<Key, unknown>;
  copy[head] = setIn(current[head], rest, value);
  return copy as T;
}

const form = { user: { name: 'Ana', tags: ['a'] }, settings: { dark: true } };
const next = setIn(form, ['user', 'tags', 1], 'b');
console.log(next.user.tags, form.user.tags); // [ 'a', 'b' ] [ 'a' ]
console.log(next.settings === form.settings); // true: untouched branch is shared
```

**Notes.** Structural sharing is the reason React state updates are cheap to compare: an unchanged branch keeps its reference, so `memo` and selectors skip it. Spreading copies own enumerable properties only, so class instances lose their prototype; immutable state should be plain data.

**Follow-ups.** Parse string paths like `"user.tags[1]"`, type the path so `setIn(form, ['user', 'nme'], …)` fails to compile, and compare with Immer, which lets you write mutations on a draft and produces the same structural sharing.

### Problem 13: Deep clone

Write `deepClone(value)` that copies plain objects, arrays, `Date`, `RegExp`, `Map` and `Set`, keeps prototypes and handles cycles.

**Approach.** Recurse with a `WeakMap` from original to copy. Register the copy *before* cloning children so a cycle finds it.

**Complexity.** O(n) over all reachable values.

#### Solution

```typescript
export function deepClone<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (typeof value !== 'object' || value === null) return value; // Primitives; functions are shared.
  if (seen.has(value)) return seen.get(value) as T;

  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof RegExp) return new RegExp(value.source, value.flags) as T;

  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(value, copy);
    value.forEach((v, k) => copy.set(deepClone(k, seen), deepClone(v, seen)));
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(value, copy);
    value.forEach((v) => copy.add(deepClone(v, seen)));
    return copy as T;
  }

  const source = value as Record<PropertyKey, unknown>;
  const copy: Record<PropertyKey, unknown> = Array.isArray(value)
    ? []
    : Object.create(Object.getPrototypeOf(value));
  seen.set(value, copy);
  for (const key of [...Object.keys(source), ...Object.getOwnPropertySymbols(source)]) {
    copy[key] = deepClone(source[key], seen);
  }
  return copy as T;
}

type TreeNode = { name: string; created: Date; parent?: TreeNode };
const root: TreeNode = { name: 'root', created: new Date(0) };
root.parent = root; // Cycle.
const cloned = deepClone(root);
console.log(cloned !== root, cloned.parent === cloned, cloned.created !== root.created); // true true true
```

**Notes.** Getters are invoked and stored as plain values, and non-enumerable properties are skipped. Say when you would use `structuredClone` instead (no prototypes needed, data is serialisable) and when neither is needed (immutable updates).

**Follow-ups.** Typed arrays and `ArrayBuffer`, property descriptors (`Object.getOwnPropertyDescriptors`), and why a deep clone of a large object on every state change is a performance bug in a React Native app.

### Problem 14: Deep equality

Write `deepEqual(a, b)` for primitives, plain objects, arrays, `Date`, `RegExp`, `Map` and `Set`, treating `NaN` as equal to itself and handling cycles.

**Approach.** Short-circuit on identity, then compare type and prototype, then dispatch by kind. Track every pair being compared to stop infinite recursion on cycles.

**Complexity.** O(n) over the smaller structure for objects and arrays; Set membership is checked by identity, so it is O(n) too.

#### Solution

```typescript
const hasOwn = Object.prototype.hasOwnProperty;

export function deepEqual(a: unknown, b: unknown, seen = new Map<object, Set<object>>()): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const partners = seen.get(a) ?? new Set<object>();
  if (partners.has(b)) return true; // Already comparing this pair: assume equal.
  seen.set(a, partners.add(b)); // A set: with cycles, one object can meet several partners.

  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime()); // Object.is: two invalid dates.
  if (a instanceof RegExp) return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;

  if (a instanceof Map) {
    const other = b as Map<unknown, unknown>;
    if (a.size !== other.size) return false;
    for (const [key, value] of a) {
      if (!other.has(key) || !deepEqual(value, other.get(key), seen)) return false;
    }
    return true;
  }
  if (a instanceof Set) {
    const other = b as Set<unknown>;
    if (a.size !== other.size) return false;
    for (const value of a) if (!other.has(value)) return false;
    return true;
  }
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    // A plain loop: `every` skips holes, so [ , ] would equal [5].
    for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], other[i], seen)) return false;
    return true;
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => hasOwn.call(right, key) && deepEqual(left[key], right[key], seen));
}

console.log(deepEqual({ a: [1, { b: NaN }] }, { a: [1, { b: NaN }] })); // true
console.log(deepEqual([1, 2], { 0: 1, 1: 2, length: 2 })); // false: different prototypes
```

**Notes.** Map keys and Set values are compared by identity, which is what the collections themselves do; deep comparison of Set members is O(n²) and rarely worth it. `hasOwnProperty.call` is used instead of `right.hasOwnProperty(key)` because an object can shadow that method or have no prototype at all; ES2022's `Object.hasOwn` is the modern spelling of the same check.

**Follow-ups.** Where deep equality shows up in React Native (a custom `arePropsEqual` for `memo`, test assertions) and why it is usually the wrong fix for re-renders: stable references from immutable updates make a shallow comparison enough.

### Promises and concurrency

### Problem 15: Implement Promise.all and Promise.allSettled

Write `promiseAll(values)` and `promiseAllSettled(values)` with the same behaviour as the built-ins: results in input order, non-promise values allowed, `promiseAll` rejects with the first rejection, empty input resolves to `[]`.

**Approach.** Wrap each value with `Promise.resolve`, store each result at its index, and count down the remaining ones. Do not use `push`: completion order is not input order.

**Complexity.** O(n).

#### Solution

```typescript
export function promiseAll<T>(values: Iterable<T | PromiseLike<T>>): Promise<Awaited<T>[]> {
  return new Promise((resolve, reject) => {
    const items = Array.from(values);
    const results = new Array<Awaited<T>>(items.length);
    let remaining = items.length;
    if (remaining === 0) {
      resolve(results);
      return;
    }
    items.forEach((item, index) => {
      Promise.resolve(item).then((value) => {
        results[index] = value;
        remaining -= 1;
        if (remaining === 0) resolve(results);
      }, reject); // First rejection wins; later calls to reject are ignored.
    });
  });
}

export type Settled<T> = { status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown };

export function promiseAllSettled<T>(values: Iterable<T | PromiseLike<T>>): Promise<Settled<Awaited<T>>[]> {
  return promiseAll(
    Array.from(values, (item) =>
      Promise.resolve(item).then(
        (value): Settled<Awaited<T>> => ({ status: 'fulfilled', value }),
        (reason): Settled<Awaited<T>> => ({ status: 'rejected', reason }),
      ),
    ),
  );
}

const delay = <T,>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(value), ms));
console.log(await promiseAll([delay(30, 'a'), 'b', delay(10, 'c')])); // [ 'a', 'b', 'c' ]
console.log(await promiseAllSettled([Promise.reject(new Error('x')), 1]));
// [ { status: 'rejected', reason: Error: x ... }, { status: 'fulfilled', value: 1 } ]
```

**Notes.** A rejected `promiseAll` does not cancel the other promises; they keep running and their results are dropped. That is why cancellation needs an `AbortSignal` shared by the tasks.

**Follow-ups.** `race` (settle with the first to settle) and `any` (fulfil with the first fulfilment, reject with an `AggregateError` only if all reject), and typing tuples so `promiseAll([1, 'a'])` returns `[number, string]`, using a mapped type over `T extends readonly unknown[] | []`.

### Problem 16: Run async tasks with a concurrency limit

Write `mapWithConcurrency(items, limit, task)` that runs at most `limit` tasks at once and returns results in input order. Use it to prefetch 200 thumbnails with at most 4 requests in flight.

**Approach.** Start `min(limit, n)` workers. Each worker loops: take the next index from a shared counter, await the task, store the result, repeat. The counter is safe without a lock because JavaScript runs one piece of code at a time and nothing awaits between reading and incrementing it.

**Complexity.** O(n) scheduling overhead; wall time is roughly total work divided by `limit`.

#### Solution

```typescript
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;

  const worker = async (): Promise<void> => {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex; // Read and increment with no await in between.
      nextIndex += 1;
      try {
        results[index] = await task(items[index], index);
      } catch (error) {
        failed = true; // Stop other workers from starting new tasks.
        throw error;
      }
    }
  };

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

// Check the limit holds.
let running = 0;
let peak = 0;
const out = await mapWithConcurrency([5, 1, 3, 2, 4], 2, async (ms) => {
  running += 1;
  peak = Math.max(peak, running);
  await new Promise<void>((r) => setTimeout(r, ms * 10));
  running -= 1;
  return ms * 2;
});
console.log(out, peak); // [ 10, 2, 6, 4, 8 ] 2
```

**Notes.** This is fail-fast: the first error rejects the whole call and no new tasks start, but tasks already running finish in the background. Pass an `AbortSignal` into `task` if those should stop too.

**Follow-ups.**

- *Collect everything:* catch per task and return `Settled<R>[]`.
- *A long-lived queue:* a class with `add(task): Promise<R>` that callers can feed over time, with priorities so visible-screen requests jump ahead of prefetching.
- *Why not chunks of 4 with `Promise.all`?* Each chunk waits for its slowest task, so the pipe is often half empty; workers keep it full.

### Problem 17: A typed event emitter

Write `Emitter<Events>` where `Events` maps event names to payload types. `on` returns an unsubscribe function, `once` fires a single time, `emit` is type-checked, and a listener that throws must not stop the others.

**Approach.** A per-event `Set` of listeners. Iterate over a copy during `emit` so listeners can unsubscribe themselves safely. Rethrow listener errors asynchronously so they still reach the global error handler.

**Complexity.** O(1) to subscribe and unsubscribe, O(listeners) to emit.

#### Solution

```typescript
type Listener<P> = (payload: P) => void;

export class Emitter<Events extends Record<string, unknown>> {
  #listeners: { [K in keyof Events]?: Set<Listener<Events[K]>> } = {};

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    const set = (this.#listeners[event] ??= new Set());
    set.add(listener);
    return () => this.off(event, listener);
  }

  once<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    const off = this.on(event, (payload) => {
      off(); // Remove before calling, so a re-entrant emit does not call it twice.
      listener(payload);
    });
    return off;
  }

  off<K extends keyof Events>(event: K, listener: Listener<Events[K]>): void {
    const set = this.#listeners[event];
    set?.delete(listener);
    if (set?.size === 0) delete this.#listeners[event];
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.#listeners[event];
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch (error) {
        // Keep notifying others, then rethrow: an uncaught error, so it is reported and is fatal
        // in a release build. Call your crash reporter here instead if it should not be.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}

type TripEvents = {
  driverLocation: { lat: number; lng: number };
  tripEnded: { tripId: string; fare: number };
};

const trips = new Emitter<TripEvents>();
const stop = trips.on('driverLocation', ({ lat, lng }) => console.log('move to', lat, lng));
trips.once('tripEnded', ({ fare }) => console.log('fare', fare));
trips.emit('driverLocation', { lat: 31.5, lng: 74.3 }); // move to 31.5 74.3
trips.emit('tripEnded', { tripId: 't1', fare: 9 });     // fare 9
trips.emit('tripEnded', { tripId: 't1', fare: 9 });     // nothing: once
stop();
// trips.emit('tripEnded', { tripId: 't1' }); // Compile error: fare is missing.
```

**Notes.** `Events` must be a `type` alias, not an `interface`, because interfaces do not satisfy the `Record<string, unknown>` index signature constraint. That is a real TypeScript quirk worth mentioning if the interviewer tries it. Because listeners live in a `Set`, subscribing the same function twice registers it once, and `off` cannot remove a `once` listener by its original function; use the unsubscribe function it returned.

**Follow-ups.** Connect it to React with `useSyncExternalStore` or an effect that returns the unsubscribe function, add a wildcard listener, and discuss when a global emitter becomes hidden coupling that a state store or explicit callbacks would make visible.

### Hashing and strings

### Problem 18: Two sum

Given an array of numbers and a target, return the indices of two different elements that add up to the target, or `undefined`.

- `[2, 7, 11, 15]`, target 9 returns `[0, 1]`.

**Approach.** One pass with a `Map` from value to index. For each element, check whether `target - value` was seen.

**Complexity.** O(n) time, O(n) space. Sorting with two pointers is O(n log n) and loses the original indices unless you sort index pairs.

#### Solution

```typescript
export function twoSum(nums: readonly number[], target: number): [number, number] | undefined {
  const seen = new Map<number, number>(); // value -> index
  for (let i = 0; i < nums.length; i += 1) {
    const partner = seen.get(target - nums[i]);
    if (partner !== undefined) return [partner, i];
    seen.set(nums[i], i); // After the check, so an element cannot pair with itself.
  }
  return undefined;
}

console.log(twoSum([2, 7, 11, 15], 9)); // [ 0, 1 ]
console.log(twoSum([3, 3], 6)); // [ 0, 1 ]
```

**Notes.** `partner !== undefined` matters: index 0 is falsy, so `if (partner)` would miss a pair with the first element.

**Follow-ups.** All unique pairs, three sum (sort, then two pointers per element, O(n²)), and the streaming version (a class with `add` and `find`).

### Problem 19: Group anagrams

Group words that are anagrams of each other. Output order of groups does not matter.

- `["eat", "tea", "tan", "ate", "nat", "bat"]` returns `[["eat", "tea", "ate"], ["tan", "nat"], ["bat"]]`.

**Approach.** Map each word to a canonical key and group by it. Sorting the letters gives O(k log k) per word; a 26-letter count signature gives O(k) for lowercase ASCII.

**Complexity.** O(n × k) with the count key, O(n × k) space.

#### Solution

```typescript
export function groupAnagrams(words: readonly string[]): string[][] {
  const groups = new Map<string, string[]>();
  const a = 'a'.charCodeAt(0);
  for (const word of words) {
    const counts = new Array<number>(26).fill(0);
    for (let i = 0; i < word.length; i += 1) counts[word.charCodeAt(i) - a] += 1;
    const key = counts.join(','); // Separator avoids "1,11" colliding with "11,1".
    const group = groups.get(key);
    if (group) group.push(word);
    else groups.set(key, [word]);
  }
  return [...groups.values()];
}

console.log(groupAnagrams(['eat', 'tea', 'tan', 'ate', 'nat', 'bat']));
// [ [ 'eat', 'tea', 'ate' ], [ 'tan', 'nat' ], [ 'bat' ] ]
```

**Follow-ups.** For full Unicode, use `[...word].sort().join('')` as the key. Ask whether case and spaces count ("Dormitory" and "dirty room").

### Problem 20: Longest substring without repeating characters

Return the length of the longest substring with no repeated character.

- `"abcabcbb"` returns 3 (`"abc"`). `"pwwkew"` returns 3 (`"wke"`).

**Approach.** Sliding window. Remember the last index of each character; when the current character was seen inside the window, move the window start past it.

**Complexity.** O(n) time, O(k) space for k distinct characters.

#### Solution

```typescript
export function lengthOfLongestSubstring(s: string): number {
  const lastIndex = new Map<string, number>();
  let start = 0;
  let best = 0;
  for (let end = 0; end < s.length; end += 1) {
    const ch = s[end];
    const previous = lastIndex.get(ch);
    if (previous !== undefined && previous >= start) start = previous + 1; // Only jump forward.
    lastIndex.set(ch, end);
    best = Math.max(best, end - start + 1);
  }
  return best;
}

console.log(lengthOfLongestSubstring('abcabcbb')); // 3
console.log(lengthOfLongestSubstring('abba')); // 2
```

**Notes.** The `previous >= start` check is the bug most people write: in `"abba"`, the second `a` was last seen at 0, which is before the window, so the start must not move backwards. This version walks UTF-16 code units; for emoji-safe behaviour iterate `[...s]` instead.

**Follow-ups.** At most k distinct characters (shrink while the map size exceeds k), and minimum window substring.

### Problem 21: Valid brackets

Return whether a string of `()[]{}` and other characters has balanced, properly nested brackets.

- `"{[()]}"` is valid; `"([)]"` and `"(("` are not.

**Approach.** Push opening brackets onto a stack; for each closing bracket, the top must be its partner.

**Complexity.** O(n) time, O(n) space.

#### Solution

```typescript
const PAIRS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };
const OPENING = new Set(Object.values(PAIRS));

export function isBalanced(text: string): boolean {
  const stack: string[] = [];
  for (const ch of text) {
    if (OPENING.has(ch)) stack.push(ch);
    else if (ch in PAIRS) {
      if (stack.pop() !== PAIRS[ch]) return false; // pop() on empty gives undefined.
    }
  }
  return stack.length === 0;
}

console.log(isBalanced('{[()]}'), isBalanced('([)]'), isBalanced('((')); // true false false
```

**Follow-ups.** Return the index of the first error (useful for an editor), minimum insertions to balance, and longest valid parentheses substring.

### Arrays, intervals and heaps

### Problem 22: Merge overlapping intervals

Given intervals `[start, end]`, merge all that overlap. Use it to merge a driver's availability slots or busy ranges in a calendar.

- `[[1, 3], [2, 6], [8, 10], [15, 18]]` returns `[[1, 6], [8, 10], [15, 18]]`.

**Approach.** Sort a copy by start, then sweep: extend the last merged interval if the next one starts before it ends, otherwise start a new one.

**Complexity.** O(n log n) for the sort, O(n) for the sweep.

#### Solution

```typescript
export type Interval = readonly [start: number, end: number];

export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]); // Copy, and compare numbers.
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end); // Overlap or touching.
    else merged.push([start, end]);
  }
  return merged;
}

console.log(mergeIntervals([[8, 10], [1, 3], [15, 18], [2, 6]]));
// [ [ 1, 6 ], [ 8, 10 ], [ 15, 18 ] ]
```

**Notes.** Ask whether touching intervals (`[1, 2]` and `[2, 3]`) merge; `<=` says yes. `Math.max` handles an interval fully inside another, which a plain `last[1] = end` gets wrong.

**Follow-ups.** Insert one interval into a sorted list in O(n), find free slots between busy intervals, and minimum meeting rooms (sort starts and ends, or a min-heap of end times).

### Problem 23: Top K frequent elements

Return the k most frequent values. Use it for "top hashtags in the feed" or "most used emoji".

- `[1, 1, 1, 2, 2, 3]`, k = 2 returns `[1, 2]`.

**Approach.** Count with a `Map`, then keep a min-heap of size k ordered by count: push each entry and pop when the heap grows beyond k. What remains are the k largest.

**Complexity.** O(n log k) time, O(n) space. The O(n) alternative is bucket sort: an array indexed by count (counts are at most n), walked from the top until k values are collected.

#### Solution

```typescript
// Uses the Heap class from the toolkit above.
export function topKFrequent<T>(values: readonly T[], k: number): T[] {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);

  const heap = new Heap<[T, number]>((a, b) => a[1] < b[1]); // Min-heap by count.
  for (const entry of counts) {
    heap.push(entry);
    if (heap.size > k) heap.pop(); // Drop the least frequent.
  }

  const result: T[] = [];
  while (heap.size > 0) result.push((heap.pop() as [T, number])[0]);
  return result.reverse(); // Most frequent first.
}


console.log(topKFrequent([1, 1, 1, 2, 2, 3], 2)); // [ 1, 2 ]
```

**Follow-ups.** Ties (sort by value as a second key), a stream that never ends (approximate counting such as Count-Min Sketch), and doing it on the server instead of the phone.

### Graphs and grids

### Problem 24: Number of islands

Given a grid of `'1'` (land) and `'0'` (water), count the islands connected horizontally or vertically.

**Approach.** Scan every cell. When you find unvisited land, count an island and flood-fill it with BFS, marking cells visited. BFS with an explicit queue avoids recursion depth limits on large grids.

**Complexity.** O(rows × cols) time and space.

#### Solution

```typescript
export function countIslands(grid: readonly (readonly string[])[]): number {
  const rows = grid.length;
  const cols = rows > 0 ? grid[0].length : 0;
  const visited = new Uint8Array(rows * cols); // Compact, and leaves the input untouched.
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  let islands = 0;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (grid[r][c] !== '1' || visited[r * cols + c]) continue;
      islands += 1;
      const queue: number[] = [r * cols + c]; // Encode (row, col) as one number.
      visited[r * cols + c] = 1;
      for (let head = 0; head < queue.length; head += 1) {
        const cell = queue[head];
        const row = Math.floor(cell / cols);
        const col = cell % cols;
        for (const [dr, dc] of directions) {
          const nr = row + dr;
          const nc = col + dc;
          if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
          const id = nr * cols + nc;
          if (grid[nr][nc] === '1' && !visited[id]) {
            visited[id] = 1; // Mark on enqueue, not on dequeue, to avoid duplicates.
            queue.push(id);
          }
        }
      }
    }
  }
  return islands;
}

console.log(countIslands([
  ['1', '1', '0', '0'],
  ['1', '0', '0', '1'],
  ['0', '0', '1', '1'],
])); // 2
```

**Notes.** The head index makes the queue O(1) per step. A `Uint8Array` for visited is smaller than an array of booleans and much smaller than a `Set` of `"r,c"` strings.

**Follow-ups.** Largest island area, islands that appear as land is added one cell at a time (union-find), and shortest path in a grid (BFS with distance).

### Problem 25: Course schedule (topological order)

There are `n` tasks with dependencies `[task, prerequisite]`. Return an order that respects every dependency, or `undefined` if there is a cycle. This is the same problem as ordering app start-up steps or feature modules that depend on each other.

**Approach.** Kahn's algorithm: count incoming edges, start from nodes with none, and remove edges as you emit nodes. If not every node is emitted, there is a cycle.

**Complexity.** O(V + E) time and space.

#### Solution

```typescript
export function topologicalOrder(
  n: number,
  dependencies: readonly (readonly [task: number, prerequisite: number])[],
): number[] | undefined {
  const dependents: number[][] = Array.from({ length: n }, () => []);
  const inDegree = new Array<number>(n).fill(0);
  for (const [task, prerequisite] of dependencies) {
    dependents[prerequisite].push(task);
    inDegree[task] += 1;
  }

  const order: number[] = [];
  for (let node = 0; node < n; node += 1) if (inDegree[node] === 0) order.push(node);
  // `order` doubles as the BFS queue: read with a head index, append as nodes become ready.
  for (let head = 0; head < order.length; head += 1) {
    for (const next of dependents[order[head]]) {
      inDegree[next] -= 1;
      if (inDegree[next] === 0) order.push(next);
    }
  }
  return order.length === n ? order : undefined; // Leftover nodes are in a cycle.
}

console.log(topologicalOrder(4, [[1, 0], [2, 0], [3, 1], [3, 2]])); // [ 0, 1, 2, 3 ]
console.log(topologicalOrder(2, [[0, 1], [1, 0]])); // undefined
```

**Follow-ups.** Report the cycle (DFS with three colours and a parent map), run independent tasks in parallel by levels, and the senior link: initialising SDKs at app start in dependency order and in parallel where possible to cut time to interactive.

### Linked lists and trees

### Problem 26: Reverse a linked list and find where a cycle starts

Define a singly linked list node. Write `reverse(head)` iteratively, and `cycleStart(head)` that returns the node where a cycle begins, or `null`, in O(1) extra space.

**Approach.** Reverse with three pointers. For the cycle, use Floyd's algorithm: a slow and a fast pointer meet inside the cycle; then a pointer from the head and one from the meeting point, both moving one step, meet at the start.

**Complexity.** O(n) time, O(1) space for both.

#### Solution

```typescript
export type ListNode<T> = { value: T; next: ListNode<T> | null };

export function fromArray<T>(values: readonly T[]): ListNode<T> | null {
  let head: ListNode<T> | null = null;
  for (let i = values.length - 1; i >= 0; i -= 1) head = { value: values[i], next: head };
  return head;
}

export function reverse<T>(head: ListNode<T> | null): ListNode<T> | null {
  let previous: ListNode<T> | null = null;
  let current = head;
  while (current) {
    const next = current.next; // Save before overwriting.
    current.next = previous;
    previous = current;
    current = next;
  }
  return previous;
}

export function cycleStart<T>(head: ListNode<T> | null): ListNode<T> | null {
  let slow = head;
  let fast = head;
  while (fast && fast.next) {
    slow = (slow as ListNode<T>).next;
    fast = fast.next.next;
    if (slow === fast) {
      // Distance head -> start equals distance meeting point -> start (mod cycle length).
      let finder = head;
      while (finder !== slow) {
        finder = (finder as ListNode<T>).next;
        slow = (slow as ListNode<T>).next;
      }
      return finder;
    }
  }
  return null;
}

const list = fromArray([1, 2, 3]);
const reversed = reverse(list);
console.log(reversed?.value, reversed?.next?.value); // 3 2

const cyclic = fromArray(['a', 'b', 'c', 'd']) as ListNode<string>;
cyclic.next!.next!.next!.next = cyclic.next; // d -> b
console.log(cycleStart(cyclic)?.value); // b
```

**Notes.** Node comparison uses `===`, which is identity for objects; that is exactly the question being asked. A `Set` of visited nodes is the O(n) space alternative and is a fine first answer if you say so.

**Follow-ups.** Reverse in groups of k, merge two sorted lists, and why linked lists are rare in app code (arrays are faster because of memory locality) but common in interviews.

### Problem 27: Flatten a comment thread for a FlatList

A thread is a tree of comments: `{ id, text, replies: Comment[] }`. Produce a flat array of rows for a virtualised list in display order (pre-order), each with its `depth` and reply count. Replies of collapsed comments (a `Set` of ids) are skipped.

**Approach.** Iterative pre-order traversal with a stack, pushing children in reverse so they come out in order. Skip children when the parent is collapsed.

**Complexity.** O(visible nodes) time and space.

#### Solution

```typescript
export type Comment = { id: string; text: string; replies: readonly Comment[] };
export type CommentRow = {
  id: string;
  text: string;
  depth: number;
  replyCount: number;
  collapsed: boolean;
};

export function flattenThread(roots: readonly Comment[], collapsed: ReadonlySet<string>): CommentRow[] {
  const rows: CommentRow[] = [];
  const stack: { node: Comment; depth: number }[] = [];
  for (let i = roots.length - 1; i >= 0; i -= 1) stack.push({ node: roots[i], depth: 0 });

  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: Comment; depth: number };
    const isCollapsed = collapsed.has(node.id);
    rows.push({ id: node.id, text: node.text, depth, replyCount: node.replies.length, collapsed: isCollapsed });
    if (isCollapsed) continue;
    for (let i = node.replies.length - 1; i >= 0; i -= 1) {
      stack.push({ node: node.replies[i], depth: depth + 1 });
    }
  }
  return rows;
}

const thread: Comment[] = [
  { id: '1', text: 'Great app', replies: [
    { id: '1.1', text: 'Agreed', replies: [{ id: '1.1.1', text: 'Same', replies: [] }] },
    { id: '1.2', text: 'Dark mode?', replies: [] },
  ] },
  { id: '2', text: 'Bug on Android', replies: [] },
];
console.log(flattenThread(thread, new Set(['1.1'])).map((r) => `${'  '.repeat(r.depth)}${r.id}`));
// [ '1', '  1.1', '  1.2', '2' ]
```

**Notes.** Why flatten at all? A `FlatList` or `FlashList` virtualises a flat array; rendering nested lists inside rows defeats virtualisation and recycling. In a component, compute the rows with `useMemo` keyed on the tree and the collapsed set, and use `id` as the key so the rows below a collapsed comment keep their identity when their index changes.

**Follow-ups.** Cap visual depth (indent at most 5 levels), "load more replies" placeholder rows, and keeping the scroll position stable when a collapse removes rows above the viewport (list virtualisation is covered in the Lists: FlatList, SectionList and FlashList topic).

### Problem 28: Merge paginated pages by id

An infinite feed loads pages that can overlap (items shift while the user scrolls) or contain updated versions of items already shown. Write `mergePages(existing, incoming)`: keep the existing order, replace items whose `id` already exists with the incoming version, and append new items in incoming order. Do not mutate inputs.

**Approach.** Index existing items by id, copy the array, then for each incoming item either replace in place or append.

**Complexity.** O(n + m) time and space.

#### Solution

```typescript
export function mergePages<T extends { id: string }>(existing: readonly T[], incoming: readonly T[]): T[] {
  const merged = existing.slice();
  const indexById = new Map<string, number>();
  merged.forEach((item, index) => indexById.set(item.id, index));

  for (const item of incoming) {
    const index = indexById.get(item.id);
    if (index === undefined) {
      indexById.set(item.id, merged.length);
      merged.push(item);
    } else {
      merged[index] = item; // Newer version, same position: no visual jump.
    }
  }
  return merged;
}

const page1 = [{ id: 'a', likes: 1 }, { id: 'b', likes: 0 }];
const page2 = [{ id: 'b', likes: 5 }, { id: 'c', likes: 2 }];
console.log(mergePages(page1, page2));
// [ { id: 'a', likes: 1 }, { id: 'b', likes: 5 }, { id: 'c', likes: 2 } ]
```

**Notes.** Unchanged items keep their object identity, so memoised rows do not re-render. Rebuilding the index on every page is O(total); for very long feeds, keep a normalised store (`ids` plus `byId`) instead of an array, which is what Redux Toolkit's entity adapter does.

**Follow-ups.** Cursor pagination versus offset pagination (offsets cause the overlap in the first place), deletions arriving in a later page, and how TanStack Query's infinite queries store pages separately and leave merging to the render.

### Dynamic programming

### Problem 29: Coin change

Given coin denominations and an amount, return the minimum number of coins that make the amount, or -1 if impossible.

- Coins `[1, 2, 5]`, amount 11 returns 3 (5 + 5 + 1).

**Approach.** Bottom-up DP: `best[a]` is the fewest coins for amount `a`. For each amount, try every coin. Greedy (largest coin first) is wrong in general: coins `[1, 3, 4]` and amount 6 gives 4 + 1 + 1 instead of 3 + 3.

**Complexity.** O(amount × coins) time, O(amount) space.

#### Solution

```typescript
export function coinChange(coins: readonly number[], amount: number): number {
  const best = new Array<number>(amount + 1).fill(Infinity);
  best[0] = 0;
  for (let a = 1; a <= amount; a += 1) {
    for (const coin of coins) {
      if (coin <= a && best[a - coin] + 1 < best[a]) best[a] = best[a - coin] + 1;
    }
  }
  return best[amount] === Infinity ? -1 : best[amount];
}

console.log(coinChange([1, 2, 5], 11)); // 3
console.log(coinChange([1, 3, 4], 6)); // 2
console.log(coinChange([2], 3)); // -1
```

**Notes.** `Infinity + 1` is still `Infinity`, so unreachable amounts need no special case. Money in an app is in minor units (cents), so amounts are integers and the table size is the amount in cents: a 10,000-cent amount is fine, a 10,000,000-cent amount is a design discussion.

**Follow-ups.** Number of ways to make the amount (order does not matter: loop coins outside, amounts inside), reconstructing which coins were used, and why the top-down memoised version risks deep recursion for large amounts.

## Recap

- Sort numbers with a comparator and on a copy: `[...arr].sort((a, b) => a - b)`.
- `shift` is O(n); a queue is an array plus a head index. There is no built-in heap, so write one or say you would.
- Use `Map` and `Set` for hashing; plain objects coerce keys to strings and order integer keys first.
- Strings are UTF-16 code units; `length` and indexing are O(1) but split emoji. Ask whether ASCII is allowed.
- Build grids with `Array.from`, never `fill` with an object.
- Every timing utility needs cleanup (`cancel`, `clearTimeout`, listener removal) and an injectable clock or fake timers for tests.
- Cache promises, not values, to deduplicate in-flight requests, and evict on rejection.
- Concurrency limits use workers pulling from a shared index; JavaScript's single thread makes the counter safe.
- Retry only retryable errors, with exponential backoff, full jitter, a cap and an `AbortSignal`; use `return await` inside `try`.
- For unbounded depth use an explicit stack or queue, and remember that all of this runs on the JS thread that also renders the UI.
