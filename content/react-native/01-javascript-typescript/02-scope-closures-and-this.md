---
title: Scope, Closures & this
summary: How var, let and const are scoped and hoisted, the temporal dead zone, how closures capture bindings and keep them alive, the stale closure bug every React developer meets, and the four rules that decide what this means at a call site.
level: core
tags: [javascript, scope, hoisting, tdz, closures, this, arrow-functions, bind]
checked: 2026-12-23
---

## Overview

Crash reports begin the day after a tidy-up. The pull request removed small arrow functions "that do nothing", TypeScript had no complaints, and the podcast screen still opened. Then people pressed Pause.

```tsx
<IconButton onPress={() => player.pause()} /> // before
<IconButton onPress={player.pause} />         // after

// TypeError: Cannot read property 'deck' of undefined
```

`player` still exists. But the button received only the function, and later called it without an object in front, so `this` inside `pause` was `undefined`. The arrow function had done something after all: it remembered `player` and made the call as `player.pause()`.

Scope decides which variables a piece of code can see. **Closures** are what you get when a function keeps using the variables of the scope where it was created, after that scope has finished running. **`this`** is a hidden parameter whose value depends on how a function is called, not where it is written.

All three matter in React. Every event handler, effect and callback in a function component is a closure over one render's props and state. The most common React bug, the **stale closure**, is a closure doing exactly what the language says: reading the variables of the render that created it. You still meet `this` in class components (error boundaries), in libraries built on classes (MobX stores, event emitters, SDK clients), and in every JavaScript interview.

If you come from Swift or Dart, your intuitions about closures are mostly right. They break in two places: `var`, with its function scope and hoisting, and `this`, which JavaScript decides at the call site.

This topic covers scope, hoisting, the temporal dead zone, closures and their memory behaviour, a preview of stale closures in hooks, and the `this` rules with arrow functions and `bind`, `call` and `apply`. Prototypes and classes, and stale closures in hooks in full, have their own topics.

## How it works under the hood

### Lexical scope and environment records

JavaScript is **lexically scoped**: what a name refers to is decided by where the code is written, not by who calls it. The engine models each scope as an **environment record**, a table of bindings (names to values) with a pointer to its outer environment. Looking up a name walks the chain outward until it finds a binding or reaches the global scope, where an unknown name throws a `ReferenceError` (in strict mode, assigning to one throws too).

Scopes are created by:

- **Modules**: each file has its own scope. Top-level declarations are private to the module unless exported. Metro wraps every module in a function when it bundles, so even code compiled to CommonJS keeps per-file scope.
- **Functions**: each call creates a new environment for parameters and local declarations.
- **Blocks**: `{ }`, `if`, `for`, `while`, `try`, `catch` create a block scope for `let`, `const` and `class` declarations (and, in strict code, function declarations).

### `var`, `let` and `const`

| | `var` | `let` | `const` |
| --- | --- | --- | --- |
| Scope | Function (or module) | Block | Block |
| Hoisted | Yes, initialised to `undefined` | Yes, but uninitialised (TDZ) | Yes, but uninitialised (TDZ) |
| Redeclare in same scope | Allowed | `SyntaxError` | `SyntaxError` |
| Reassign | Yes | Yes | No (`TypeError`) |
| New binding per loop iteration | No | Yes | Yes (in `for...of` / `for...in`) |
| Creates a property on `globalThis` at script top level | Yes | No | No |

Modern code uses `const` by default, `let` when a variable is reassigned, and never `var`. You still need to understand `var` for interviews, legacy code and library internals.

### Hoisting and the temporal dead zone

Before running a scope, the engine creates all of its bindings. This is **hoisting**: declarations behave as if moved to the top of their scope.

- `var` bindings are created and initialised to `undefined`, so reading one before its line returns `undefined`.
- Function **declarations** are created and initialised with the whole function, so you can call them before the line where they appear.
- `let`, `const` and `class` bindings are created but **not initialised**. From the start of the scope until the declaration line runs, the binding is in the **temporal dead zone (TDZ)**, and any read or write throws a `ReferenceError` (V8 words it `Cannot access 'x' before initialization`).
- Function **expressions** and arrow functions assigned to variables follow the rules of the variable: `const f = () => {}` is in the TDZ until its line.

The TDZ is "temporal" because it is about execution time, not position in the text. A function declared above `const config` can mention `config`, as long as it is **called** after the declaration has run.

> [!NOTE]
> **Coming from Swift or Dart:** neither language has hoisting in this sense. Using a local before its declaration is a compile error in both. JavaScript's TDZ is the runtime version of that rule for `let` and `const`, and `var` is the legacy exception that silently returns `undefined` instead.

### Closures: functions capture bindings, not values

A function object stores a reference to the environment in which it was created. When it runs later, name lookups go through that saved environment. This is a **closure**. Two facts follow:

1. A closure sees the **current** value of a captured variable when it runs, not the value at creation time, because it holds the binding, not a copy.
2. A captured environment stays alive as long as any closure that references it is alive. The garbage collector cannot free it.

```mermaid
flowchart LR
  F["makeCounter call environment: count"] --> G["Module environment"]
  I["inc closure"] --> F
  R["read closure"] --> F
  C["Caller holds inc and read"] --> I
  C --> R
```

Both closures share one environment, so `inc()` changes what `read()` returns. Each call to `makeCounter` creates a new, independent environment.

The `for` loop is the classic demonstration. With `var`, there is one `i` for the whole function, and every callback reads its final value. With `let`, the specification creates a **fresh binding for each iteration** and copies the current value into it, so each callback captures its own `i`.

> [!NOTE]
> **Coming from Swift or Dart:** Swift closures also capture variables by reference, and a capture list (`[count]`) copies the value at creation time; JavaScript has no capture lists, so you copy into a new `const` instead. Dart's `for` loop creates a fresh variable per iteration, exactly like `let`. The big difference from Swift is memory: JavaScript has a tracing garbage collector, so closures that reference each other in a cycle are collected normally. You never write `[weak self]`. Leaks come from something long-lived (a global emitter, a timer, a native subscription) holding a closure, not from cycles.

### What closures keep alive

A closure keeps alive the environment it references and therefore every value reachable from it. Engines optimise this: variables that no inner function uses are usually not kept. But closures created in the same scope commonly share one environment object, so a large value captured by one closure can be retained by a sibling closure that never uses it. In React Native this shows up as a screen's large data retained by a listener that was never removed: the listener's closure holds the component's render scope, which holds the data.

The rule that prevents most leaks is simple: whatever subscribes must unsubscribe. In React, that means returning a cleanup function from `useEffect` for every listener, timer and subscription.

### Stale closures in React: a preview

A function component is called once per render. Each call creates new `const` bindings for that render's props and state, and every function created during the render closes over **that render's** bindings. A callback that outlives its render, such as an interval created once on mount, keeps reading the old values forever.

```mermaid
sequenceDiagram
  participant R1 as Render 1
  participant T as Interval callback
  participant R2 as Render 2
  R1->>T: created on mount, closes over count equal 0
  T->>R2: setCount with 0 plus 1
  R2-->>R2: new count binding equals 1
  T->>R2: still reads count equal 0, sets 1 again
```

The fixes are the language-level ones you would expect: read the latest value through a mutable box (a ref), compute from the previous value instead of the captured one (the updater form `setCount((c) => c + 1)`), or recreate the closure when its inputs change (correct dependency arrays). The `useEffect` and custom hooks topics cover the React side, including `useEffectEvent` from React 19.2.

### `this`: decided at the call site

Every non-arrow function call receives a hidden `this` value. It is determined by **how the function is called**, by four rules in order of precedence:

| Rule | Call form | `this` is |
| --- | --- | --- |
| 1. `new` binding | `new Fn()` | The newly created object |
| 2. Explicit binding | `fn.call(obj)`, `fn.apply(obj)`, `fn.bind(obj)()` | `obj` |
| 3. Implicit binding | `obj.fn()` | `obj`, the object before the dot at the moment of the call |
| 4. Default binding | `fn()` | `undefined` in strict mode, `globalThis` in sloppy mode |

Class bodies are always strict, and so are ES modules in an Expo app, so there the default binding is `undefined`, and calling a method that uses `this` without a receiver throws `TypeError: Cannot read property 'x' of undefined` (Hermes' wording). The Babel preset of a bare React Native app leaves strict mode out of modules, so outside classes the default binding is the global object there, and the same call fails silently.

Implicit binding is **lost** whenever the function is separated from the object before being called:

- `const { save } = store; save()` (destructuring)
- `setTimeout(store.save, 100)` (passing as a callback)
- `<Button onPress={this.handlePress} />` in a class component
- `(0, store.save)()` (the comma operator returns the bare function)

### Arrow functions

Arrow functions do not have their own `this`. They capture `this` lexically from the enclosing scope at creation time, exactly like any other variable. They also have no `arguments`, no `super` and no `new.target` of their own, cannot be called with `new`, and have no `prototype`. Because the binding is lexical, `call`, `apply` and `bind` cannot change an arrow function's `this`: the first argument is ignored.

This is why arrow functions became the default for callbacks: inside a method, `items.map((x) => this.format(x))` uses the method's `this`. It is also why an arrow function is the wrong choice for an object method that needs the object: `{ name: "a", greet: () => this.name }` reads `this` from the surrounding scope, not the object.

> [!NOTE]
> **Coming from Swift or Dart:** `self` in Swift and `this` in Dart are always the instance the method belongs to, no matter how the method is passed around. A Swift method reference `button.addTarget(self, action: #selector(tap))` or a Dart tear-off `onPressed: _handleTap` stays bound to its instance. In JavaScript, a method extracted from its object forgets its receiver unless you use an arrow function or `bind`. JavaScript's arrow functions behave like Swift and Dart closures; JavaScript's ordinary functions are the odd ones out.

### `bind`, `call` and `apply`

- `fn.call(thisArg, a, b)` calls `fn` immediately with that `this` and arguments listed.
- `fn.apply(thisArg, [a, b])` is the same with arguments as an array. The spread operator, `fn(...args)`, has replaced most uses.
- `fn.bind(thisArg, a)` returns a new **bound function** with `this` fixed permanently, optionally with leading arguments pre-filled (partial application). Binding a bound function again does not change its `this`. Calling a bound function with `new` ignores the bound `this` and constructs normally.

### Class fields and methods

In a class, methods are defined once on the prototype and receive `this` by the call-site rules, so they can lose it. A class field initialised with an arrow function, `handlePress = () => { ... }`, is created per instance in the constructor, and its `this` is lexically the instance. That is the standard fix in class components and in classes passed around as callbacks, at the cost of one function object per instance and no ability for subclasses to call it through `super`.

## Code examples

### Scope and hoisting

```javascript
function demo() {
  console.log(typeof helper); // "function": declarations are fully hoisted
  console.log(legacy); // undefined: var is hoisted and initialised to undefined

  // console.log(modern); // ReferenceError: modern is in the temporal dead zone

  var legacy = 'var';
  const modern = 'const';

  if (true) {
    var leaks = 'function scoped'; // visible after the block
    const contained = 'block scoped'; // gone after the block
  }
  console.log(leaks); // "function scoped"
  // console.log(contained); // ReferenceError

  function helper() {
    return modern; // fine: by the time helper is called, modern is initialised
  }
  return helper();
}
```

### Private state with closures

```typescript
// A factory that hides its state: there is no way to reach `count` except through the returned API.
export function createRateLimiter(limit: number, windowMs: number) {
  let timestamps: number[] = []; // captured, private, one per limiter

  return {
    tryAcquire(now = Date.now()): boolean {
      timestamps = timestamps.filter((t) => now - t < windowMs); // drop expired entries
      if (timestamps.length >= limit) return false;
      timestamps.push(now);
      return true;
    },
    remaining(now = Date.now()): number {
      return limit - timestamps.filter((t) => now - t < windowMs).length;
    },
  };
}

const otpLimiter = createRateLimiter(3, 60_000);
otpLimiter.tryAcquire(); // true
```

### `once` and `memoize`: closures as caches

```typescript
// Runs fn at most once; later calls return the first result (undefined if that call threw).
export function once<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R {
  let called = false;
  let result: R;
  return (...args: Args) => {
    if (!called) {
      called = true;
      result = fn(...args);
    }
    return result;
  };
}

// Memoises a one-argument function. The Map lives in the closure, private and per memoised function.
export function memoize<K, V>(fn: (key: K) => V): (key: K) => V {
  const cache = new Map<K, V>();
  return (key: K) => {
    if (cache.has(key)) return cache.get(key)!;
    const value = fn(key);
    cache.set(key, value);
    return value;
  };
}

const initAnalytics = once(() => {
  console.log('init'); // printed once no matter how many screens call it
  return { ready: true };
});
initAnalytics();
initAnalytics();
```

### The stale closure and its fixes

```tsx
import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';

export function Ticker() {
  const [count, setCount] = useState(0);

  // Bug: the effect runs once, so the interval callback closes over render 1's count (0).
  // It sets 1 forever, and the screen sticks at 1.
  // useEffect(() => {
  //   const id = setInterval(() => setCount(count + 1), 1000);
  //   return () => clearInterval(id);
  // }, []);

  // Fix 1: compute from the previous state instead of the captured value.
  useEffect(() => {
    const id = setInterval(() => setCount((c) => c + 1), 1000);
    return () => clearInterval(id); // cleanup: the closure is released when the screen unmounts
  }, []);

  // Fix 2: when a callback must read the latest value of something, keep it in a ref.
  const latest = useRef(count);
  useEffect(() => {
    latest.current = count; // written after each commit, not during render; the box is shared
  });
  useEffect(() => {
    const id = setInterval(() => console.log('latest', latest.current), 5000);
    return () => clearInterval(id);
  }, []);

  return <Text>{count}</Text>;
}
```

### Losing `this` and four ways to keep it

```typescript
class Uploader {
  private uploaded = 0;

  // Prototype method: `this` depends on the call site.
  onProgress(bytes: number) {
    this.uploaded += bytes;
  }

  // Arrow function field: one function per instance, `this` is lexically the instance.
  onProgressBound = (bytes: number) => {
    this.uploaded += bytes;
  };

  get total() {
    return this.uploaded;
  }
}

const uploader = new Uploader();
const emit = (listener: (bytes: number) => void) => listener(100);

// emit(uploader.onProgress); // TypeError: Cannot read property 'uploaded' of undefined (this is undefined)

emit(uploader.onProgressBound); // 1. arrow function field
emit((b) => uploader.onProgress(b)); // 2. wrap in an arrow at the call site
emit(uploader.onProgress.bind(uploader)); // 3. bind once
emit(function (this: Uploader, b: number) { this.onProgress(b); }.bind(uploader)); // 4. explicit, rarely worth it

console.log(uploader.total); // 400
```

### `this` in a class component (error boundary)

```tsx
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Text, View } from 'react-native';

type Props = { children: ReactNode; onReport: (error: Error, info: ErrorInfo) => void };
type State = { error: Error | null };

// Error boundaries are still class components in React 19, so `this` rules apply here.
export class ScreenErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onReport(error, info); // called by React as a method, so `this` is the instance
  }

  // Arrow field: passed to onPress as a bare function, so it must not depend on the call site.
  private retry = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      return (
        <View>
          <Text>Something went wrong.</Text>
          <Button title="Try again" onPress={this.retry} />
        </View>
      );
    }
    return this.props.children;
  }
}
```

### Writing `bind` yourself

```typescript
// A simplified bind: fixes `this` and pre-fills leading arguments.
// It ignores the `new` case, which real bind supports.
function myBind<T, A extends unknown[], B extends unknown[], R>(
  fn: (this: T, ...args: [...A, ...B]) => R,
  thisArg: T,
  ...bound: A
): (...rest: B) => R {
  return (...rest: B) => fn.apply(thisArg, [...bound, ...rest]);
}

function greet(this: { name: string }, greeting: string, punctuation: string) {
  return `${greeting}, ${this.name}${punctuation}`;
}

const hello = myBind(greet, { name: 'Faheem' }, 'Hello');
console.log(hello('!')); // "Hello, Faheem!"
```

## Pitfalls and interview traps

> [!TRAP]
> "`let` and `const` are not hoisted." They are hoisted: the binding exists from the start of the block, which is exactly why accessing it early throws a `ReferenceError` instead of reading an outer variable with the same name. The difference from `var` is initialisation, not hoisting.

> [!TRAP]
> The `var` loop: `for (var i = 0; i < 3; i++) setTimeout(() => console.log(i))` prints `3 3 3`. There is one `i` for the function, and the callbacks run after the loop finishes. With `let` each iteration gets a fresh binding and it prints `0 1 2`.

> [!TRAP]
> An arrow function as an object method: `const user = { name: "A", hi: () => this.name }`. The arrow takes `this` from the surrounding module or function, not from `user`. Use method shorthand, `hi() { return this.name; }`, when you need the object.

> [!TRAP]
> "`bind` can rebind an arrow function" or "binding twice changes `this`". Neither is true. An arrow's `this` is lexical and `bind` ignores the argument. A bound function's `this` is permanent; binding it again only adds pre-filled arguments.

> [!WARNING]
> Passing a class method as a callback (`emitter.on("data", this.handle)`, `onPress={this.save}`) loses `this`. It fails only when the callback fires, often in production, as `Cannot read property 'state' of undefined`. Use arrow function fields or wrap the call.

> [!TRAP]
> "Closures capture the value at creation." They capture the binding. If the variable is reassigned later, the closure sees the new value. React's stale closures happen not because closures copy, but because each render creates **new** `const` bindings and an old closure still points at the old ones.

> [!WARNING]
> Long-lived subscriptions keep screens alive. A closure registered on a global event emitter, `AppState`, a WebSocket or a native module event retains everything it references, including state and props of an unmounted screen. Always return the unsubscribe function from `useEffect`.

> [!TRAP]
> Depending on a TDZ error in production. In 0.89 the default React Native and Expo Babel presets still lower `let` and `const` to `var`, so in an app reading one early usually gives `undefined` where the specification says it should throw. Code must be correct by the specification; never rely on the error being thrown, or on it not being thrown.

## Interview questions

### Q1. What is the difference between `var`, `let` and `const`?

`var` is function-scoped: it is visible throughout the enclosing function, even outside the block where it was written, it can be redeclared, and it is hoisted and initialised to `undefined`, so reading it early gives `undefined`. At the top level of a classic script it even becomes a property of `globalThis`.

`let` and `const` are block-scoped. They are hoisted too, but left uninitialised, so accessing them before the declaration throws a `ReferenceError`: that window is the temporal dead zone. Redeclaring them in the same scope is a syntax error. `const` additionally forbids reassignment of the binding, though the object it points at can still be mutated. In loops, `let` gives each iteration its own binding.

My rule: `const` by default, `let` only for genuine reassignment such as accumulators, and `var` never, enforced by the `no-var` and `prefer-const` lint rules.

### Q2. What is hoisting?

Before a scope runs, the engine creates all the bindings declared in it, so declarations behave as if moved to the top. What differs is initialisation. Function declarations are initialised with the function, so you can call them before their line. `var` is initialised to `undefined`. `let`, `const` and `class` are created but uninitialised until their declaration executes; touching them earlier throws.

Practically, hoisting of function declarations is useful: you can put the main logic at the top of a module and helpers below. Hoisting of `var` is a source of bugs, which is one reason it is banned in modern code.

### Q3. What is the temporal dead zone and why does it exist?

It is the period between entering a scope and executing a `let`, `const` or `class` declaration, during which the binding exists but cannot be read or written. Access throws `ReferenceError: Cannot access 'x' before initialization`.

It exists to make `const` meaningful and to catch use-before-initialisation bugs. If `const` behaved like `var`, a `const` could be observed as `undefined` and then as its real value, which would make it not constant. It is temporal, not positional: a function written above a `const` can use it, as long as the function is called after the declaration has run. That matters for modules with circular imports: with native ES modules, one module can hit another's `const` export in the TDZ. In a React Native app you do not get that error: Metro's module transform reads a property that is not set yet, and the default Babel presets lower `const` to `var`, so you see `undefined`, often as "undefined is not a function" at app start.

### Q4. What is a closure? Give a practical example.

A closure is a function together with the environment it was created in. The function keeps a reference to that environment, so it can read and write the variables of the outer scope even after the outer function has returned. The variables stay alive as long as the function does.

Practical uses: private state (a factory that returns `increment` and `get` around a hidden counter), configuration (a `createApiClient(baseUrl)` whose methods close over the base URL and token getter), caches (`memoize` keeps its `Map` in a closure), and in React, every event handler and effect closes over the props and state of the render that created it. Hooks themselves are an API built on closures: the function you pass to `useEffect` captures the render's values.

### Q5. What does this print, and how do you fix it?

```javascript
for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log(i), 0);
}
```

It prints `3`, `3`, `3`. `var` creates one function-scoped `i`. The loop finishes synchronously, leaving `i` at `3`, and only then do the timer callbacks run; all three closures reference the same binding and read `3`.

The fix is `let i`: the specification creates a fresh binding for each iteration and copies the value forward, so each callback captures its own `i` and it prints `0 1 2` (on an Android device `1` and `2` can swap, because the three timers are due in the same millisecond). The pre-2015 fix was an immediately invoked function that took `i` as a parameter, which creates a new scope per iteration. Dart's `for` loop behaves like `let` here, so a Dart engineer's intuition is correct for `let` and wrong for `var`.

### Q6. Do closures capture values or variables?

Variables, more precisely bindings. A closure reads the current value of the binding when it runs. If the outer code reassigns the variable after creating the closure, the closure sees the new value, and if the closure assigns to it, the outer code sees that.

If you want the value at a moment in time, copy it into a new binding that never changes, for example `const snapshot = value` inside a block, or pass it as an argument. This is the JavaScript equivalent of a Swift capture list. In React, the reason closures look like they "captured old values" is that each render creates brand-new `const` bindings; an old closure still points at the previous render's bindings, which never change.

### Q7. What is a stale closure in React, and how do you avoid it?

It is a callback that reads props or state from an older render because it was created during that render and is still being used. The classic case is `useEffect(() => { const id = setInterval(() => setCount(count + 1), 1000); ... }, [])`: the effect runs once, the interval closes over `count` from the first render, and the counter gets stuck at 1.

There are three fixes depending on the need. If you are computing new state from old state, use the updater form, `setCount((c) => c + 1)`, which does not read the captured value at all. If the closure should be recreated when its inputs change, list them in the dependency array and let the effect re-subscribe. If a long-lived callback must always read the latest value without resubscribing, keep the value in a ref updated in an effect after every render, or use React 19.2's `useEffectEvent`, which gives you an event function that always sees the latest props and state. The exhaustive-deps lint rule catches most of these before you run the code, and the React Compiler does not change closure semantics, so the rule still applies.

### Q8. Can closures cause memory leaks? How is this different from Swift?

Yes, but the mechanism differs from Swift. Swift uses reference counting, so a closure that captures `self` strongly while `self` holds the closure is a cycle that never frees, which is why you write `[weak self]`. JavaScript uses a tracing garbage collector, so cycles are collected as soon as nothing reachable from the roots refers to them. You never need weak captures for cycles.

Leaks in JavaScript come from reachability: a closure registered somewhere long-lived keeps its whole environment alive. Examples in React Native are a listener added to `AppState`, `Keyboard`, `Dimensions`, a WebSocket or a native module emitter without removal; a `setInterval` never cleared; a module-level cache or array that collects callbacks; and closures that capture a large array or image data. Another subtle source is that closures created in the same scope often share one environment, so a small closure you keep can retain a large value that only its sibling used. The cure is disciplined cleanup in effect return functions and, when hunting, heap snapshots in React Native DevTools, which is covered in the performance topics.

### Q9. How is the value of `this` determined?

By the call site, using four rules in priority order. With `new Fn()`, `this` is the new object. With explicit binding, `fn.call(obj)`, `fn.apply(obj)`, or calling a function returned by `fn.bind(obj)`, `this` is `obj`. With implicit binding, `obj.method()`, `this` is the object before the dot at the moment of the call. Otherwise, a plain call `fn()` gets the default binding: `undefined` in strict mode, which covers ES modules and classes, or the global object in sloppy scripts.

Arrow functions are outside these rules: they have no `this` of their own and use the `this` of the scope where they were defined, permanently. So the question "what is `this`?" always means "how was this function called, and is it an arrow function?"

### Q10. What does this print?

```javascript
'use strict';
const user = {
  name: 'Ada',
  regular() { return this?.name; },
  arrow: () => typeof this,
  delayed() { return [function () { return this; }(), (() => this.name)()]; },
};
const { regular } = user;
console.log(user.regular(), regular(), user.delayed());
```

It prints `Ada undefined [undefined, 'Ada']`.

`user.regular()` is an implicit binding, so `this` is `user`. `regular()` after destructuring is a plain call in strict mode, so `this` is `undefined` and the optional chain returns `undefined`. Inside `delayed`, called as `user.delayed()`, the inner `function` expression is called plainly, so its `this` is `undefined`; the arrow function takes `this` from `delayed`, which is `user`, so it returns `"Ada"`. I left `user.arrow()` out of the log on purpose: its `this` is whatever the module's top-level `this` is, which is `undefined` in an ES module, and that is the point: arrows never use the object they are attached to.

### Q11. When should you use an arrow function and when a regular function?

Arrow functions for callbacks and anything that should inherit `this` and `arguments` from the surrounding code: array methods, promise handlers, event handlers in components, class fields that will be passed around. They are also shorter, which is why function components and hooks are usually written with them or with plain declarations.

Regular functions or method shorthand when you need dynamic `this`: object and class methods meant to be called on the object, functions used as constructors (although classes are better), generators (`function*`; there are no arrow generators), and top-level declarations you want hoisted. In a React Native codebase without classes, the choice is mostly stylistic, and teams pick one style for components with a lint rule.

### Q12. What is the difference between `call`, `apply` and `bind`?

All three set `this` explicitly. `call` invokes the function immediately with arguments listed individually. `apply` invokes immediately with arguments as an array; the spread operator has made it mostly unnecessary. `bind` does not call the function: it returns a new bound function whose `this` is fixed forever, optionally with leading arguments pre-filled.

Two details interviewers like: binding an already-bound function does not change its `this`, and calling a bound function with `new` ignores the bound `this` and constructs a new object. And none of them can change the `this` of an arrow function.

### Q13. Why do class methods lose `this` when passed as callbacks? What are the fixes?

Class methods live on the prototype and use the call-site rules. Passing `this.handlePress` to `onPress` passes the bare function; React Native later calls it as `onPress(event)`, a plain call with no receiver, and in strict class code `this` is `undefined`.

The fixes: define the method as an arrow function class field, which creates a per-instance function with lexical `this`; bind in the constructor (`this.handlePress = this.handlePress.bind(this)`), the pre-class-fields style; or wrap at the call site, `onPress={() => this.handlePress()}`, which creates a new function each render. Arrow fields are the usual choice. Their costs are one function per instance and that subclasses cannot override and call them through `super`, which rarely matters in React components. In function components the whole problem disappears, which is one of the reasons React moved away from classes.

### Q14. What does this print?

```javascript
function outer() {
  var value = 'outer';
  function inner() {
    console.log(value);
    var value = 'inner';
  }
  inner();
}
outer();
```

It prints `undefined`. The `var value` inside `inner` is hoisted to the top of `inner` and initialised to `undefined`, so it shadows the outer `value` from the very first line of `inner`. The `console.log` reads the inner binding before its assignment. With `let` instead of the inner `var`, the same code throws a `ReferenceError`, because the inner binding is in the TDZ, which is a much better failure: it points straight at the bug.

### Q15. How would you implement private state in JavaScript?

Three ways. Closures: a factory function whose local variables are only reachable through the functions it returns; truly private, and the traditional module pattern. Private class fields with `#`: `#count` is enforced by the language, invisible to `Object.keys`, reflection and subclasses, and accessed with a brand check, covered in the prototypes, classes and objects topic. Module scope: anything not exported from a module is private to that file, which in practice is the most common form of privacy in app code.

TypeScript's `private` keyword is not on this list because it is compile-time only: the property is an ordinary public property at runtime. In React Native apps I use module scope and closures for most things, `#` fields when writing classes such as SDK clients, and TypeScript `private` only where a codebase convention already uses it.

### Q16. What is an IIFE and is it still useful?

An immediately invoked function expression, `(() => { ... })()`, creates a function and calls it at once. Before block scope and modules, it was the only way to create a private scope, for example to avoid polluting globals or to capture a loop variable. Modules and `let` replaced both uses.

It is still occasionally useful to compute a `const` with complex logic in one expression, to run async code at the top of a script where top-level `await` is not available (`(async () => { ... })()`), or inside JSX to run a small block of logic, though extracting a function is usually more readable. Metro itself wraps every module in a function, which is conceptually the same trick applied by the bundler.

### Q17. What is wrong with this code?

```typescript
class Store {
  private listeners: Array<(n: number) => void> = [];
  private value = 0;
  subscribe(listener: (n: number) => void) {
    this.listeners.push(listener);
  }
  set(n: number) {
    this.value = n;
    this.listeners.forEach(function (l) { l(this.value); });
  }
}
```

Inside `set`, the callback passed to `forEach` is a regular function, so it gets its own `this`. `forEach` calls it without a `this` argument, so `this` is `undefined` in strict class code and `this.value` throws. Using an arrow function, `this.listeners.forEach((l) => l(this.value))`, fixes it, because the arrow uses `set`'s `this`. TypeScript's `strict` mode includes `noImplicitThis`, which flags this exact line at compile time ("'this' implicitly has type 'any'"), one of many reasons to keep `strict` on.

The second problem is design: `subscribe` returns nothing, so there is no way to unsubscribe, and every subscriber, including closures from unmounted React components, stays in the array forever. That is both a leak and a source of "setState on an unmounted component"-style bugs. `subscribe` should return an unsubscribe function, which is also the shape `useSyncExternalStore` expects.

### Q18. Senior: how do closures and `this` influence how you design APIs for a shared React Native codebase?

I design APIs so that consumers cannot get `this` wrong and cannot leak closures. Concretely: public functions are either free functions or methods bound by construction (arrow fields or object literals of closures), so passing `analytics.track` as a callback just works. Every subscription API returns an unsubscribe function, so it plugs directly into `useEffect` cleanup and `useSyncExternalStore`. Factories that close over configuration (`createApiClient({ baseUrl, getToken })`) are preferred over singletons with mutable fields, because they are easy to instantiate per test and per environment.

For hooks, I make the closure semantics explicit in the API: a hook that takes a callback either documents that it uses the latest callback (and implements that with a ref or `useEffectEvent`), or includes it in dependencies. Mixed semantics are where stale closure bugs come from. And I keep the lint rules on: `react-hooks/exhaustive-deps`, `no-var`, `prefer-const`, and `@typescript-eslint/unbound-method`, which flags passing a method that uses `this` as a bare callback. Those rules prevent whole categories of bugs across a large team more reliably than code review.

### Q19. Senior: a React Native screen's memory grows every time it is opened and closed. How could closures be involved, and how do you prove it?

The usual pattern is a closure registered with something that outlives the screen: an `AppState`, `Keyboard` or `Linking` listener, a native module event emitter, a WebSocket handler, a global event bus, a `setInterval`, or a module-level array or cache. The closure references the component's render scope, which references its props, state and anything those hold, such as large lists or decoded data. Each visit adds another retained scope.

To prove it, I take heap snapshots in React Native DevTools: open and close the screen several times, force garbage collection, snapshot, and compare. Retained instances of the screen's data or component-specific objects that grow per visit, with retainer paths ending in an emitter's listener array or a timer, confirm it. On the native side, Xcode's memory graph or Android Studio's profiler shows whether native objects are retained too, for example views held by a native module.

The fix is cleanup in every effect, `subscribe` APIs that return unsubscribe functions, and avoiding module-level mutable collections of callbacks. To keep it fixed, I add a lint rule or a review checklist item for effects without cleanup, and an end-to-end memory check on the most visited screens in the performance budget.

## Problem solving

### Problem 1: Predict the output

```javascript
'use strict';
const counter = {
  count: 0,
  inc() { this.count++; return this; },
  incLater() { setTimeout(function () { console.log('later', this?.count); }, 0); },
  incLaterArrow() { setTimeout(() => { this.count++; console.log('arrow', this.count); }, 0); },
};
const inc = counter.inc;
counter.inc().inc();
try { inc(); } catch (e) { console.log(e.constructor.name); }
counter.incLater();
counter.incLaterArrow();
console.log('sync', counter.count);
```

#### Solution

```text
TypeError
sync 2
later undefined
arrow 3
```

- `counter.inc().inc()` works because `inc` returns `this`, so the second call is also an implicit binding: `count` becomes `2`.
- `inc()` without a receiver gets `this === undefined` in strict mode, so `this.count++` throws a `TypeError`.
- `sync 2` prints before any timer callback, because timers run after the current script finishes (see the event loop topic).
- The regular function passed to `setTimeout` is called without a receiver. In React Native and in Node, `this` is not the counter, so `this?.count` is `undefined`. (In a browser's sloppy-mode script it would be `window`, another reason not to rely on default binding.)
- The arrow function uses `incLaterArrow`'s `this`, the counter, and increments it to `3`.

### Problem 2: Build `createEmitter` without leaks

Write a typed `createEmitter<Events>()` with `on(event, handler)` that returns an unsubscribe function, `emit(event, payload)`, and `once`. Handlers must be callable without `this`, and unsubscribing during `emit` must not skip other handlers.

#### Solution

```typescript
type Handler<T> = (payload: T) => void;

export function createEmitter<Events extends Record<string, unknown>>() {
  // Private state in a closure: a Set per event name. Sets keep insertion order.
  const handlers = new Map<keyof Events, Set<Handler<any>>>();

  function on<K extends keyof Events>(event: K, handler: Handler<Events[K]>): () => void {
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
    return () => {
      // Act only the first time: a second call must not drop a newer Set for the same event.
      if (set!.delete(handler) && set!.size === 0) handlers.delete(event); // let the Set be collected
    };
  }

  function once<K extends keyof Events>(event: K, handler: Handler<Events[K]>): () => void {
    const off = on(event, (payload) => {
      off(); // remove first so a throwing handler cannot fire twice
      handler(payload);
    });
    return off;
  }

  function emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = handlers.get(event);
    if (!set) return;
    // Iterate over a snapshot so handlers that unsubscribe during emit do not affect this round.
    for (const handler of [...set]) handler(payload);
  }

  return { on, once, emit }; // plain closures: safe to destructure or pass around
}

// Usage with React: the returned unsubscribe function is the effect cleanup.
type AppEvents = { logout: { reason: string }; tokenRefreshed: { expiresAt: number } };
export const appEvents = createEmitter<AppEvents>();
// useEffect(() => appEvents.on('logout', ({ reason }) => navigateToLogin(reason)), []);
```

Points to say out loud: the API returns closures, so there is no `this` to lose; `on` returns its own cleanup, which composes with `useEffect`; snapshot iteration makes unsubscribe-during-emit safe; empty sets are removed so the map does not grow forever. A follow-up is error isolation: one throwing handler currently stops later handlers, so a production version wraps each call in `try`/`catch` and reports errors.

### Problem 3: Fix the stale search

The search below sometimes shows results for an older query, and the debounce does not work. Explain both bugs in terms of closures and fix them.

```tsx
function Search({ api }: { api: { search: (q: string) => Promise<string[]> } }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[]>([]);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const onChange = (text: string) => {
    setQuery(text);
    clearTimeout(timer);
    timer = setTimeout(async () => {
      setResults(await api.search(query));
    }, 300);
  };

  return <TextInput value={query} onChangeText={onChange} />;
}
```

#### Solution

The debounce fails because `timer` is a local `let` created fresh on every render. Typing causes a re-render, so the next `onChange` closes over a new `timer` binding that is `undefined`, and `clearTimeout` cancels nothing. A value that must survive renders belongs in a ref.

The stale results have two causes. The timeout callback reads `query` from the render in which `onChange` ran, which is the value **before** this keystroke, so it searches one character behind. And responses can arrive out of order, so an older, slower request can overwrite a newer one.

```tsx
import { useEffect, useRef, useState } from 'react';
import { TextInput } from 'react-native';

export function Search({ api }: { api: { search: (q: string) => Promise<string[]> } }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined); // survives renders
  const latestRequest = useRef(0); // identifies the newest request

  const onChange = (text: string) => {
    setQuery(text);
    clearTimeout(timer.current);
    const requestId = ++latestRequest.current; // typing makes any request in flight outdated
    timer.current = setTimeout(async () => {
      try {
        const found = await api.search(text); // use the argument, not the captured state
        if (requestId === latestRequest.current) setResults(found); // ignore out-of-order responses
      } catch {
        if (requestId === latestRequest.current) setResults([]); // a real screen shows an error state
      }
    }, 300);
  };

  useEffect(() => () => clearTimeout(timer.current), []); // no timer firing after unmount

  return <TextInput value={query} onChangeText={onChange} />;
}
```

A senior answer mentions the alternatives: cancelling with `AbortController` instead of ignoring stale responses (covered in the async patterns topic), or moving search into TanStack Query keyed by the debounced query, which handles ordering and caching for you.

## Recap

- Scope is lexical: module, function and block scopes chained by environment records.
- `var` is function-scoped and initialised to `undefined`; `let` and `const` are block-scoped and in the temporal dead zone until their declaration runs. Use `const`, then `let`, never `var`.
- Function declarations are fully hoisted; function expressions and arrows follow their variable's rules.
- Closures capture bindings, not values, and keep their environment alive. `let` in loops creates a fresh binding per iteration.
- JavaScript's garbage collector handles cycles, so no `[weak self]`; leaks come from long-lived registrations. Every subscription needs cleanup.
- React's stale closures are old render bindings read by long-lived callbacks. Fix with updater functions, correct dependencies, refs or `useEffectEvent`.
- `this` priority: `new`, then explicit (`call`, `apply`, `bind`), then implicit (`obj.fn()`), then default (`undefined` in strict code).
- Arrow functions have lexical `this` that nothing can change; use them for callbacks, not for object methods that need the object.
- Passing a method as a callback loses `this`: use arrow fields, wrapping, or `bind`. Better, design APIs of closures that have no `this` to lose.
