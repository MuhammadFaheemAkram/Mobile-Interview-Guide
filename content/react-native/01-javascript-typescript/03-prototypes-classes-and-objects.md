---
title: Prototypes, Classes & Objects
summary: How property lookup walks the prototype chain, what new and class really do, fields, private members and accessors, property descriptors and the Object APIs, Map, Set, WeakMap and WeakRef, and the iterator and generator protocols.
level: advanced
tags: [javascript, prototypes, classes, private-fields, objects, map, set, weakmap, iterators, generators]
checked: 2026-12-23
---

## Overview

JavaScript's object model is built on **prototypes**: every object can delegate property lookups to another object, its prototype. Classes, added in 2015, are a cleaner syntax over the same mechanism, not a separate system. An engineer from Swift or Dart reads `class User extends Model` and assumes nominal types, vtables and compile-time layout. What actually exists at runtime is a chain of ordinary objects that the engine walks when you read a property.

Interviewers ask about this for three reasons. First, it explains behaviour that otherwise looks random: why a method loses `this`, why `JSON.stringify` drops getters, why a class instance put into a state store stops behaving like a class after persistence, why `instanceof` fails across bundles. Second, library code (MobX, SDKs, error types, data models) still uses classes heavily. Third, it is a good probe of depth: "what does `new` do, step by step?" quickly separates people who know the language from people who know the syntax.

This topic covers the prototype chain, constructors and `new`, classes with fields, private members, accessors and static blocks, inheritance pitfalls, property descriptors and the `Object` APIs, the keyed collections `Map`, `Set`, `WeakMap`, `WeakSet` and `WeakRef`, and the iterator and generator protocols. `this` binding rules are in the scope, closures and `this` topic, and TypeScript's structural typing is in the TypeScript topics.

## How it works under the hood

### Objects are property maps with a hidden prototype link

An object is a collection of **properties**, each keyed by a string or a symbol, plus an internal link called `[[Prototype]]` that points to another object or `null`. You read the link with `Object.getPrototypeOf(obj)` (the legacy `__proto__` accessor does the same and should not be used in new code).

**Reading** a property walks the chain: look on the object itself (an **own** property); if it is missing, look on its prototype, then the prototype's prototype, until the property is found or the chain ends at `null`, which gives `undefined`.

**Writing** a property with `obj.x = value` does **not** walk the chain for data properties: it creates or updates an own property on `obj`, **shadowing** any `x` further up. The exception is when the chain contains a setter for `x`, which is called instead, or a non-writable `x`, which blocks the write.

```mermaid
flowchart LR
  U["user: own name, email"] --> UP["User.prototype: greet, get displayName"]
  UP --> MP["Model.prototype: save, toJSON"]
  MP --> OP["Object.prototype: toString, hasOwnProperty"]
  OP --> N["null"]
```

Reading `user.save` finds it on `Model.prototype`; `user.toString` comes from `Object.prototype`. Methods are shared through the chain: one function object on the prototype serves every instance.

> [!NOTE]
> **Coming from Swift or Dart:** in Swift and Dart a class's layout and method table are fixed at compile time, and an instance cannot change its class. In JavaScript the "class" is just the object at the top of a chain, and both the chain and the objects on it can be changed at runtime. Adding a method to `Array.prototype` changes every array in the app, which is the JavaScript version of a Swift extension, without the compiler's protection. Never modify built-in prototypes in an app or a library.

### Constructor functions and what `new` does

Before classes, a "class" was a function plus its `prototype` property. Every ordinary function has a `prototype` object whose `constructor` property points back to the function. `new Fn(args)` performs four steps:

1. Create a new empty object.
2. Set its `[[Prototype]]` to `Fn.prototype`.
3. Call `Fn` with `this` set to the new object.
4. If `Fn` returns an object, use that; otherwise return the new object.

`instanceof` reverses step 2: `obj instanceof Fn` walks `obj`'s prototype chain looking for `Fn.prototype`. It can be customised with `static [Symbol.hasInstance]`.

### Classes: the same mechanism with better defaults

`class User { constructor(name) { ... } greet() { ... } }` creates a constructor function `User` and puts `greet` on `User.prototype`. The class syntax adds rules that constructor functions lacked:

- Calling a class without `new` throws a `TypeError`.
- Class bodies are always strict mode.
- Methods are **non-enumerable**, so `for...in` and `Object.keys` do not list them.
- Class declarations are hoisted but in the temporal dead zone until evaluated, like `let`.
- `extends` sets up **two** prototype chains: `Child.prototype` inherits from `Parent.prototype` (instance methods), and `Child` itself inherits from `Parent` (static methods).
- In a derived class, `this` does not exist until `super()` returns. Touching `this` earlier throws a `ReferenceError`, because in a derived class the **parent** constructor creates the object. That is also what makes subclassing built-ins such as `Error`, `Array` and `Map` work properly.

### Fields, accessors, static members and private members

| Feature | Syntax | Where it lives | Notes |
| --- | --- | --- | --- |
| Method | `save() {}` | Prototype, shared | Non-enumerable, `this` from the call site |
| Public field | `count = 0` | Own property of each instance | Defined during construction, enumerable |
| Arrow function field | `onPress = () => {}` | Own property, one function per instance | Lexical `this` |
| Getter and setter | `get total() {}` / `set total(v) {}` | Prototype accessor | Not copied by spread or `JSON.stringify` |
| Static field or method | `static create() {}` | On the class itself | Inherited by subclasses through the constructor chain |
| Static block | `static { ... }` | Runs once when the class is evaluated | For complex static initialisation |
| Private field or method | `#token`, `#refresh()` | Hidden slot on the instance | Hard privacy; brand check with `#token in obj` |

**Field initialisation order** is the source of a classic bug. In a derived class, fields are initialised **right after `super()` returns**, before the rest of the child constructor. So if the parent constructor calls a method that the child overrides, that override runs **before** the child's fields exist and sees `undefined`.

> [!NOTE]
> **Coming from Swift or Dart:** Swift's two-phase initialisation makes this impossible: a subclass must initialise all its stored properties before calling `super.init`, so overridden methods called from the superclass always see initialised fields. Dart runs subclass field initialisers before the superclass constructor body, so the override also sees them. JavaScript initialises the subclass's fields after the parent constructor has finished, so the override sees `undefined`. Never call overridable methods from a constructor.

Fields are created with **define semantics**: a field `name = "x"` in a subclass creates an own data property, so a setter named `name` on the parent is **not** called. TypeScript follows this when `useDefineForClassFields` is on, which is the default when the target is ES2022 or later. Code written for the older "assign" behaviour (some decorator-based libraries and older MobX patterns) can change behaviour when that flag flips.

**Private members** (`#name`) are enforced by the language. They are not properties: they do not appear in `Object.keys`, `Reflect.ownKeys`, `JSON.stringify` or the debugger's property list as ordinary keys, subclasses cannot access them, and reading `obj.#x` on an object that lacks the slot throws. `#x in obj` is the safe brand check. TypeScript's `private` keyword is different: it is erased at compile time, and the property is public at runtime.

In React Native, the Babel preset compiled classes, class fields and private members for the older Hermes, in a "loose" mode that assigned fields instead of defining them. Hermes V1 (the default engine since React Native 0.84) runs ES classes, fields and private members natively with the specification's semantics, so write to the specification.

### Property descriptors

Every property has attributes. A **data property** has `value` and `writable`; an **accessor property** has `get` and `set`. Both have `enumerable` (shows up in `Object.keys`, spread, `JSON.stringify`, `for...in`) and `configurable` (can be deleted or redefined). Properties created by assignment or object literals are writable, enumerable and configurable; `Object.defineProperty` defaults all three to `false`.

The integrity levels build on descriptors:

| Function | Add properties | Delete | Change values |
| --- | --- | --- | --- |
| `Object.preventExtensions` | No | Yes | Yes |
| `Object.seal` | No | No | Yes |
| `Object.freeze` | No | No | No |

All three are shallow.

### Property order

`Object.keys`, `JSON.stringify`, spread and `for...in` follow a defined order: **integer-like keys in ascending numeric order first**, then string keys in insertion order, then (for APIs that include them) symbols in insertion order. So `{ b: 1, 10: 1, a: 1, 2: 1 }` lists `2, 10, b, a`. If you key an object by numeric IDs and expect insertion order, you get sorted order instead. A `Map` always preserves insertion order for every key type.

### Keyed collections

| | Plain object | `Map` | `WeakMap` |
| --- | --- | --- | --- |
| Key types | Strings and symbols (numbers become strings) | Any value, objects by identity | Objects (and non-registered symbols) only |
| Order | Integer keys sorted, then insertion order | Insertion order | Not iterable |
| Size | `Object.keys(o).length`, linear time | `map.size`, constant time | Not available |
| Inherited keys | Yes, unless created with `Object.create(null)` | No | No |
| Frequent add and delete | Can deoptimise the object's hidden class | Designed for it | Designed for it |
| JSON | Directly serialisable | Needs conversion (`Object.fromEntries`, `[...map]`) | Not serialisable |
| Keeps keys alive | Yes | Yes | No: entry disappears when the key is collected |

`Set` and `WeakSet` are the value-only equivalents. `Map` and `Set` compare keys with SameValueZero (so `NaN` works as a key, and objects are compared by identity, not by content).

**`WeakMap`** holds its keys weakly: an entry does not keep its key alive, and when the key object becomes unreachable, the entry disappears. It is the right tool for attaching data to objects you do not own without leaking: caching a computed value per object, tracking which objects have been processed, or storing private data per instance in pre-`#` code.

**`WeakRef`** holds a weak reference to a single object, which you read with `deref()` (returns `undefined` once the object has been collected). **`FinalizationRegistry`** runs a callback some time after an object is collected. Both are non-deterministic and the specification discourages relying on them for program logic. Hermes in React Native 0.89 has both, but older Hermes versions did not ship `FinalizationRegistry`, so feature-detect it (`typeof FinalizationRegistry !== 'undefined'`) in code that supports older releases, and never use them for app logic such as closing resources: use explicit `close()` or `dispose()` methods.

### Iterators and generators

The **iteration protocol** is what `for...of`, spread, destructuring, `Array.from`, `Promise.all`, and the `Map` and `Set` constructors consume:

- An **iterable** has a `[Symbol.iterator]()` method that returns an iterator.
- An **iterator** has a `next()` method that returns `{ value, done }`, and optionally `return()`, which `for...of` calls when you `break` early so the iterator can clean up.

Arrays, strings, `Map`, `Set`, `arguments` and typed arrays are iterable. Plain objects are not, which is why `for (const x of {})` throws and you use `Object.entries` instead.

**Generators** (`function*`) are the easy way to write iterators. Calling a generator function does not run its body; it returns a generator object. Each `next()` resumes the body until the next `yield`, which produces a value and pauses, keeping all local state. That makes generators **lazy**: an infinite sequence is fine as long as the consumer stops. `next(value)` sends a value back in as the result of the paused `yield`, and `return()` ends the generator, running any `finally` blocks.

**Async iterators** use `Symbol.asyncIterator` and `for await...of`, and `async function*` generators produce them. They model streams of values over time, such as paginated API results, which is covered with promises in the promises and async/await topic.

> [!NOTE]
> **Coming from Swift or Dart:** JavaScript's iterable and iterator are Swift's `Sequence` and `IteratorProtocol`, and Dart's `Iterable` and `Iterator`. `function*` with `yield` is Dart's `sync*` with `yield`, and `async function*` with `for await` is Dart's `async*` with `await for`, or Swift's `AsyncSequence` with `for await`. One difference: JavaScript arrays are eager, and before iterator helpers, `map` and `filter` existed only on arrays, so lazy pipelines needed generators.

### Prototypes and React

React components are functions, not classes, and React discourages inheritance between components: composition through props and children replaces it. Where prototypes still matter in a React Native app:

- **State stores and serialisation.** Redux and most persistence layers expect plain, serialisable objects. A class instance in state loses its prototype when persisted and rehydrated (JSON has no prototypes), so methods and getters vanish after an app restart. Keep state as plain data and put behaviour in functions or selectors.
- **Error classes.** `class ApiError extends Error` with a `name`, a `status` and a `cause` is the clean way to model failures, and `instanceof` or a discriminating `name` lets you branch on them.
- **Library models.** MobX stores, SDK clients and ORMs (WatermelonDB models) are classes, and their methods follow the `this` rules.

## Code examples

### What `new` and `extends` build

```typescript
// The pre-2015 way: a constructor function and its prototype object.
function LegacyPoint(this: { x: number; y: number }, x: number, y: number) {
  this.x = x;
  this.y = y;
}
LegacyPoint.prototype.length = function (this: { x: number; y: number }) {
  return Math.hypot(this.x, this.y);
};

// The class way: the same structure, with strict mode, non-enumerable methods and a mandatory `new`.
class Point {
  constructor(public x: number, public y: number) {} // TypeScript parameter properties create own fields
  length() {
    return Math.hypot(this.x, this.y); // lives on Point.prototype, shared by all points
  }
}

class Point3D extends Point {
  constructor(x: number, y: number, public z: number) {
    super(x, y); // `this` exists only after super() returns
  }
  override length() {
    return Math.hypot(super.length(), this.z); // super.method looks up Point.prototype
  }
}

const p = new Point3D(1, 2, 2);
console.log(Object.getPrototypeOf(p) === Point3D.prototype); // true
console.log(Object.getPrototypeOf(Point3D.prototype) === Point.prototype); // true: instance chain
console.log(Object.getPrototypeOf(Point3D) === Point); // true: static chain
console.log(Object.keys(p)); // ["x", "y", "z"]: methods are not own, not enumerable
```

### A domain error hierarchy

```typescript
// Errors are one of the few places where class inheritance is the idiomatic choice.
export class AppError extends Error {
  // A string literal, not new.target.name: a minified bundle shortens class names.
  override name = 'AppError';

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options); // `cause` keeps the original error for logging
  }
}

export class NetworkError extends AppError {
  override name = 'NetworkError';

  constructor(public readonly status: number | null, options?: { cause?: unknown }) {
    super(status === null ? 'Network unreachable' : `HTTP ${status}`, options);
  }
  get isRetryable(): boolean {
    return this.status === null || this.status >= 500 || this.status === 408 || this.status === 429;
  }
}

export class ValidationError extends AppError {
  override name = 'ValidationError';

  constructor(public readonly field: string, message: string) {
    super(message);
  }
}

function describe(error: unknown): string {
  if (error instanceof NetworkError) return error.isRetryable ? 'Try again' : 'Request failed';
  if (error instanceof ValidationError) return `Check ${error.field}`;
  if (error instanceof Error) return error.message;
  return 'Unknown error'; // anything can be thrown in JavaScript, including strings
}

console.log(describe(new NetworkError(503))); // "Try again"
```

### Private fields, accessors and a static factory

```typescript
type Tokens = { access: string; refresh: string; expiresAt: number };

export class Session {
  // Hard-private: not reachable from outside, not serialised, not visible to subclasses.
  #tokens: Tokens;
  #refreshing: Promise<Tokens> | null = null;

  private constructor(tokens: Tokens, private readonly refreshFn: (refresh: string) => Promise<Tokens>) {
    this.#tokens = tokens;
  }

  // Static factory: validates input and keeps the constructor private (TypeScript-level privacy).
  static fromStorage(raw: unknown, refreshFn: (refresh: string) => Promise<Tokens>): Session | null {
    if (!Session.#isTokens(raw)) return null;
    return new Session(raw, refreshFn);
  }

  static #isTokens(value: unknown): value is Tokens {
    const v = value as Partial<Tokens> | null;
    return !!v && typeof v.access === 'string' && typeof v.refresh === 'string' && typeof v.expiresAt === 'number';
  }

  get isExpired(): boolean {
    return Date.now() >= this.#tokens.expiresAt - 30_000; // refresh 30 seconds early
  }

  // Concurrent callers share one refresh request instead of racing.
  async accessToken(): Promise<string> {
    if (!this.isExpired) return this.#tokens.access;
    this.#refreshing ??= this.refreshFn(this.#tokens.refresh).finally(() => {
      this.#refreshing = null;
    });
    this.#tokens = await this.#refreshing;
    return this.#tokens.access;
  }

  static isSession(value: object): value is Session {
    return #tokens in value; // brand check: true only for real Session instances
  }
}
```

### Map, Set and WeakMap in practice

```typescript
type Message = { id: string; threadId: string; text: string };

// Map: ordered, any key type, O(1) size, safe for frequent inserts and deletes.
const byThread = new Map<string, Message[]>();
function addMessage(m: Message) {
  const list = byThread.get(m.threadId) ?? [];
  byThread.set(m.threadId, [...list, m]);
}

// Set: deduplicate by identity or primitive value.
const seenIds = new Set<string>();
function isDuplicate(m: Message): boolean {
  if (seenIds.has(m.id)) return true;
  seenIds.add(m.id);
  return false;
}

// WeakMap: cache derived data per object without keeping the object alive.
// When a message object is dropped from state and collected, its cache entry goes too.
const layoutCache = new WeakMap<Message, { lines: number }>();
function measure(m: Message): { lines: number } {
  let cached = layoutCache.get(m);
  if (!cached) {
    cached = { lines: Math.ceil(m.text.length / 40) }; // stand-in for an expensive measurement
    layoutCache.set(m, cached);
  }
  return cached;
}

// Converting for JSON or storage: Maps are not JSON-serialisable directly.
const serialised = JSON.stringify(Object.fromEntries(byThread));
const restored = new Map<string, Message[]>(Object.entries(JSON.parse(serialised)));
```

### Generators: lazy pagination and a custom iterable

```typescript
// A finite custom iterable: works with for...of, spread and destructuring.
class DateRange implements Iterable<Date> {
  constructor(private start: Date, private end: Date) {}

  *[Symbol.iterator](): Generator<Date> {
    const current = new Date(this.start);
    while (current <= this.end) {
      yield new Date(current); // yield a copy so consumers cannot mutate our cursor
      current.setDate(current.getDate() + 1);
    }
  }
}

const days = [...new DateRange(new Date(2026, 11, 1), new Date(2026, 11, 3))];
console.log(days.length); // 3

// An async generator that walks a cursor-paginated API lazily.
type Page<T> = { items: T[]; nextCursor: string | null };

export async function* paginate<T>(fetchPage: (cursor: string | null) => Promise<Page<T>>) {
  let cursor: string | null = null;
  do {
    const page: Page<T> = await fetchPage(cursor);
    yield* page.items; // yield each item; the caller decides when to stop
    cursor = page.nextCursor;
  } while (cursor !== null);
}

// The caller can stop early; `break` calls return() on the generator, so no further pages load.
// for await (const order of paginate(api.ordersPage)) {
//   if (order.status === 'open') { openOrder = order; break; }
// }
```

## Pitfalls and interview traps

> [!TRAP]
> Calling an overridable method from a base class constructor. The subclass's fields are initialised only after `super()` returns, so the override sees `undefined`. Swift's two-phase initialisation and Dart's field initialisation order both prevent this; JavaScript does not.

> [!TRAP]
> "Classes in JavaScript work like classes in Swift." They are syntax over prototypes: methods live on a shared prototype object, `this` is decided at the call site, the chain can be modified at runtime, and `instanceof` is a prototype-chain search, not a nominal type check.

> [!TRAP]
> Mutable values on the prototype are shared. `Model.prototype.tags = []` gives every instance the same array, so `a.tags.push("x")` shows up on `b`. Initialise per-instance state in the constructor or as a class field.

> [!WARNING]
> Class instances in Redux, Zustand persistence, navigation params or MMKV. Persistence and serialisation produce plain objects: methods and getters disappear after rehydration, and `instanceof` checks start failing on the next app launch. Keep stored state as plain data. React Navigation also warns about non-serialisable params because they break state persistence and deep linking.

> [!TRAP]
> "TypeScript `private` makes a field private." It is compile-time only; the field is an ordinary public property at runtime and shows up in `JSON.stringify` and logs. Use `#private` for real privacy, for example for tokens in an SDK client.

> [!TRAP]
> Numeric keys reorder. An object keyed by numeric IDs iterates in ascending numeric order, not insertion order. If order matters, use a `Map` or keep an ordered array of IDs alongside a lookup object, which is what normalised state does.

> [!WARNING]
> Spreading a class instance (`{ ...user }`) or `JSON.stringify(user)` copies only own enumerable properties. Prototype getters (`get fullName()`) and methods are lost, and the result is a plain object.

> [!TRAP]
> `instanceof` can fail even when the object "is" the class: when two copies of a package are bundled (duplicate dependencies in a monorepo), each has its own class and prototype, so an object from one copy is not an instance of the other. Use discriminating fields (`error.name === "ApiError"`) or a brand check across package boundaries, and deduplicate dependencies.

## Interview questions

### Q1. What is a prototype and how does property lookup work?

Every object has an internal link, `[[Prototype]]`, to another object or `null`. When you read a property, the engine looks on the object itself first; if it is not an own property, it follows the link and looks there, and so on until it finds the property or reaches `null` and returns `undefined`. That chain is how methods are shared: a class's methods live once on `Class.prototype`, and every instance finds them through its link.

Writes are different: assigning `obj.x = 1` creates or updates an own property on `obj`, shadowing anything with that name further up, unless the chain has a setter for `x` or a non-writable `x`. So reads delegate, writes stay local. That asymmetry explains why mutable arrays on a prototype are shared (you mutate the found array, you do not assign) while assigning a number creates a per-instance copy.

### Q2. What does the `new` keyword do?

Four steps. It creates a new empty object; sets that object's prototype to the constructor's `prototype` property; calls the constructor with `this` bound to the new object; and returns the new object, unless the constructor explicitly returns a different object, in which case that object is returned.

For classes there are two refinements. Calling a class without `new` throws. And in a derived class, the object is created by the base constructor during `super()`, which is why `this` is unavailable before `super()` returns and why subclassing built-ins like `Error` and `Map` works correctly with class syntax but was awkward with constructor functions.

### Q3. Are JavaScript classes "real" classes?

They are a real language feature with their own semantics, but not a separate object model. A class declaration produces a constructor function and a prototype object; methods are properties on that prototype; inheritance is prototype linking. What class syntax adds on top is meaningful: mandatory `new`, strict mode, non-enumerable methods, `super`, fields, static blocks, private members and correct subclassing of built-ins.

The comparison with Swift and Dart is where people go wrong. There is no compile-time layout, no vtable fixed at compile time, no nominal type identity: `instanceof` searches the prototype chain at runtime, and TypeScript compares types structurally, so any object with the right shape satisfies a class type. That is why I treat classes in JavaScript as one tool among several, mainly for errors, SDK clients and stateful services, not as the default way to model data.

### Q4. What does this print?

```javascript
class Base {
  constructor() { this.init(); }
  init() {}
}
class Child extends Base {
  value = 1;
  init() { console.log('init sees', this.value); }
}
new Child();
```

It prints `init sees undefined`. Creating a `Child` runs the `Base` constructor first through the implicit `super()`. `Base` calls `this.init()`, which dispatches to `Child.prototype.init` because the object's prototype chain starts at `Child.prototype`. But `Child`'s field `value = 1` is initialised only after `super()` returns, so at that moment `this.value` is still undefined.

Swift's two-phase initialisation would not compile an equivalent ordering, and Dart initialises subclass fields before the superclass constructor body runs, so a native engineer often expects `1`. The rule is: never call overridable methods from a constructor; use a separate `init()` called by the factory, or compose instead of inheriting.

### Q5. How do private class fields differ from TypeScript's `private`?

`#field` is a runtime feature. The value lives in a hidden slot, not as a property, so it does not appear in `Object.keys`, `JSON.stringify` or reflection, subclasses cannot read it, and code outside the class body cannot even mention it: `obj.#field` outside the class is a syntax error. Accessing it on an object that lacks the slot throws, and `#field in obj` is a reliable brand check.

TypeScript's `private` is a compile-time check that is erased. At runtime the property is public: it is serialised, logged and readable with bracket access. I use `#` for anything sensitive, like tokens inside an auth client, and TypeScript `private` only for encapsulation hints in code where runtime privacy does not matter. One cost of `#` fields: they do not work with JavaScript `Proxy` objects, which matters for libraries like MobX or Vue-style reactivity that wrap instances in proxies.

### Q6. What is the difference between an own property and an inherited one, and how do you check?

An own property is stored on the object itself; an inherited one is found through the prototype chain. `Object.hasOwn(obj, key)` (or the older `Object.prototype.hasOwnProperty.call(obj, key)`) checks own properties only. The `in` operator checks the whole chain, so `"toString" in {}` is `true`. `Object.keys`, `Object.entries`, spread and `JSON.stringify` see only own enumerable string-keyed properties, while `for...in` also walks enumerable inherited properties, which is why `for...in` on objects is discouraged.

This matters when you use objects as dictionaries of user data: a key like `"constructor"` or `"__proto__"` collides with inherited names. That is a reason to use `Map` or `Object.create(null)` for arbitrary keys, and to check with `Object.hasOwn`.

### Q7. When would you use a `Map` instead of a plain object?

When keys are not known strings (objects, numbers you want to keep as numbers), when you need insertion order for all keys (plain objects put integer-like keys first in ascending order), when you add and delete keys frequently, when you need the size cheaply, or when keys come from users and could collide with inherited names like `__proto__`.

A plain object is better when the shape is fixed and known (a record), when you want direct JSON serialisation, and in React state, where most tooling and devtools expect plain objects. In normalised state I usually store `Record<string, Entity>` plus an array of IDs for order, because it serialises and persists trivially; inside services and caches I use `Map`. The conversion is easy either way: `Object.fromEntries(map)` and `new Map(Object.entries(obj))`.

### Q8. What is a `WeakMap` and when do you use one?

A `WeakMap` maps object keys to values without keeping the keys alive. If the only reference to a key is the `WeakMap` entry, the garbage collector can collect the key and the entry disappears. Because entries can vanish at any time, a `WeakMap` is not iterable and has no `size`.

It is the right tool for associating data with objects whose lifetime you do not control: caching a computed measurement per message object in a list, memoising a selector result per input object, recording which objects have been registered or processed, or keeping per-instance private data in code that predates `#` fields. A normal `Map` in those cases is a leak: the cache would keep every object ever seen alive. The trade-off is that you cannot enumerate or clear it selectively, and keys must be objects, so for string IDs you need a regular `Map` with explicit eviction, such as an LRU.

### Q9. What are `WeakRef` and `FinalizationRegistry`, and would you use them in a React Native app?

`WeakRef` holds a reference that does not prevent garbage collection; `deref()` returns the object or `undefined` once it has been collected. `FinalizationRegistry` lets you register a callback that runs at some point after an object is collected. Both are deliberately non-deterministic: the specification does not promise when, or even whether, a finaliser runs, and engines differ.

In a React Native app I would almost never use them for application logic. Older Hermes versions did not ship `FinalizationRegistry` (React Native 0.89 has it), so libraries that support them must feature-detect it, and even where it exists, releasing resources like sockets, file handles or native objects must be explicit: a `close()` or `dispose()` method called from effect cleanup. Where they do appear is in libraries bridging JavaScript and native memory, as a safety net behind explicit disposal, and in caches that want to drop entries under memory pressure. Native engineers may recognise the idea from Swift's `weak` references, but the semantics differ: `weak` in Swift is tied to deterministic reference counting, whereas `WeakRef` depends on a tracing collector's schedule.

### Q10. Explain the iterator protocol and generators.

An iterable is any object with a `[Symbol.iterator]()` method returning an iterator, and an iterator is an object with `next()` that returns `{ value, done }`. Everything that consumes sequences, `for...of`, spread, destructuring, `Array.from`, `new Map(iterable)`, `Promise.all`, speaks this protocol. Iterators can also implement `return()`, which `for...of` calls on early exit so the producer can clean up.

Generators make writing iterators easy. A `function*` returns a generator object without running; each `next()` runs the body to the next `yield` and pauses there with all local state preserved. That gives lazy, possibly infinite sequences, and two-way communication: `next(value)` resumes the paused `yield` with that value. Async generators, `async function*` with `for await`, model streams over time, such as walking a paginated API where the consumer can `break` after the item it needs, and the remaining pages are never fetched. They map directly onto Dart's `sync*` and `async*` and Swift's `Sequence` and `AsyncSequence`.

### Q11. What does this print?

```javascript
function Animal() {}
Animal.prototype.legs = 4;
Animal.prototype.tags = [];
const a = new Animal();
const b = new Animal();
a.legs = 3;
a.tags.push('pet');
console.log(a.legs, b.legs, b.tags);
delete a.legs;
Animal.prototype.legs = 2;
console.log(a.legs, b.legs, Object.hasOwn(a, 'tags'));
```

It prints `3 4 ['pet']` and then `2 2 false`.

`a.legs = 3` creates an own property on `a`, shadowing the prototype's `4`, so `b` still reads `4`. `a.tags.push` reads `tags` through the chain, finds the single shared array on the prototype and mutates it, so `b.tags` shows `"pet"` too. After `delete a.legs`, the own property is gone and lookups fall through to the prototype again, which now says `2` for both. `tags` was never an own property of `a`, because pushing does not assign. The lesson: per-instance mutable state belongs in the constructor or a class field, never on the prototype.

### Q12. What is wrong with storing class instances in Redux or persisted state?

Three things. First, persistence and serialisation go through JSON or a structured format that has no prototypes, so after rehydration the objects are plain: methods and getters are gone, and `instanceof` checks fail, usually only on the second launch, which makes the bug hard to reproduce. Second, class instances usually encapsulate mutation through methods, and calling a mutating method on state breaks React's reference-based change detection. Third, Redux Toolkit's serialisability middleware warns about them, and devtools and time travel cannot reliably snapshot them.

The pattern I use is plain data in state and behaviour in pure functions: selectors for derived values, reducers or actions for changes. If the domain really wants a class, for example a `Money` value object, I construct it at the edge (in a selector or a component) from plain stored data, and never store the instance.

### Q13. How does `extends` set up inheritance for static members?

`class Child extends Parent` creates two links. `Child.prototype`'s prototype becomes `Parent.prototype`, so instances inherit instance methods. And the `Child` constructor's own prototype becomes `Parent`, so `Child` inherits static methods and fields: `Child.create()` finds `Parent.create` through the chain, and inside it `this` is `Child`, which lets a static factory written once in the parent construct the right subclass with `new this()`.

Static fields are own properties of the class where they are declared. A subclass reading `Child.count` finds the parent's value through the chain, but writing `Child.count = 1` creates a separate own static property on `Child`, the same read-delegates, write-shadows rule as instances.

### Q14. What is the difference between `Object.freeze`, `Object.seal` and `Object.preventExtensions`?

`preventExtensions` stops new properties from being added; existing ones can still change or be deleted. `seal` additionally makes all properties non-configurable, so they cannot be deleted or redefined, but writable values can still change. `freeze` additionally makes data properties non-writable, so nothing about the object can change. All three are shallow, and in strict mode a violating write throws a `TypeError`, while sloppy mode ignores it.

In app code I use `freeze` mainly for constant configuration and lookup tables, and I leave the auto-freezing that Immer does for Redux Toolkit state switched on. TypeScript's `readonly` and `as const` give the same guarantee at compile time without runtime cost, which is usually enough.

### Q15. Why is `JSON.stringify(user)` missing the `fullName` getter?

`JSON.stringify` serialises an object's own enumerable string-keyed properties, unless the object has a `toJSON` method. A getter defined in a class body lives on the prototype as an accessor, so it is neither own nor enumerable on the instance. The same applies to spread and `Object.keys`.

If the serialised form needs derived values, implement `toJSON()` explicitly, or better, keep the data plain and compute derived values where they are displayed. This is the same mechanism that strips methods from class instances in persisted state.

### Q16. How do you write a good custom error class, and why bother?

Extend `Error`, call `super(message, { cause })` so the original error is kept for logs, set `name` to a string literal in each class, and add typed fields such as `status`, `code` or `field`. I avoid deriving the name from `new.target.name` or `constructor.name`, because a minified bundle shortens class names to single letters, which turns every error in the crash reporter into `t`. (React Native turns the minifier off for Hermes release builds, but a web bundle or a custom setup may still minify.) Throwing typed errors lets callers branch with `instanceof` or on `name`, lets crash reporting group them properly, and keeps the original stack through `cause`.

In React Native there are two extra considerations. Errors that cross a native module boundary arrive as generic errors with a `code` and `message` from the native side, so I map them into domain errors at the module wrapper. And across package boundaries in a monorepo, `instanceof` can fail if the package is duplicated, so I also expose a discriminating `name` or a type guard. Finally, JavaScript can throw anything, including strings, so the top-level handler should normalise unknown values into `Error` objects before reporting.

### Q17. Senior: when do you choose classes over functions and closures in a TypeScript React Native codebase?

My default is plain data plus functions, and function components with hooks, because they compose well, serialise cleanly, work with React's immutable model and avoid the `this` and initialisation-order traps. Closures give privacy and configuration without a class.

I choose classes when there is a long-lived object with identity, internal state and a lifecycle that is not React state: an API or WebSocket client with connection state and retry policy, a session or token manager, a native-module wrapper, an analytics batcher. Classes give a clear shape for dependency injection and testing (construct with fake collaborators), and `#private` fields protect secrets. Errors are the other case. I avoid inheritance hierarchies beyond one level, avoid classes for data that goes into state or storage, and expose class-based services to components through hooks and context so components never deal with `this`. For a team, the main point is consistency: a written guideline saying which layers use classes prevents a mix of styles that makes the codebase hard to navigate.

### Q18. Senior: a monorepo's error handling breaks after adding a second app: `error instanceof ApiError` is false for errors that clearly are `ApiError`. What happened and how do you fix it?

Almost certainly two copies of the package that defines `ApiError` ended up in the bundle, for example because two workspaces resolved different versions, or because one import goes through a symlinked source path and another through `node_modules`. Each copy evaluates its own `class ApiError`, with its own prototype object. An error created by one copy has the other copy's prototype nowhere on its chain, so `instanceof` returns false even though the name and shape match.

To confirm, I check the bundle (Metro's bundle visualiser or a search for the module path twice), and the lockfile for duplicate versions. The fix has layers: deduplicate the dependency (a single version via the package manager's resolutions or overrides, and Metro's resolver configured to resolve one path for the package in the monorepo); make the error contract robust to duplication by giving errors a stable `name` or a symbol from `Symbol.for("acme.ApiError")` and an `isApiError()` type guard that checks it; and add a CI check that fails on duplicate copies of core packages. The same issue hits React itself (two Reacts break hooks), so the dependency hygiene is worth enforcing anyway.

### Q19. What does this print?

```javascript
const target = { b: 1, 10: 'ten', a: 2, 2: 'two' };
const copy = { ...target, [Symbol('s')]: 3 };
const m = new Map([['b', 1], [10, 'ten'], ['a', 2], [2, 'two']]);
console.log(Object.keys(copy), [...m.keys()]);
```

It prints `['2', '10', 'b', 'a']` and `['b', 10, 'a', 2]`.

Ordinary objects order integer-like keys ascending first, as strings, then other string keys in insertion order; symbol keys are excluded from `Object.keys`. A `Map` keeps every key in insertion order and keeps its type, so `10` and `2` stay numbers. That is why a server response keyed by numeric IDs can come out "sorted" in the client, and why ordered collections should be arrays or `Map`s.

## Problem solving

### Problem 1: Implement `myNew` and `myInstanceOf`

Write `myNew(Ctor, ...args)` that does what `new` does for constructor functions, and `myInstanceOf(obj, Ctor)` that does what `instanceof` does without `Symbol.hasInstance`.

#### Solution

```typescript
type AnyCtor = (...args: any[]) => unknown;

export function myNew(Ctor: AnyCtor & { prototype: object }, ...args: unknown[]): unknown {
  const obj = Object.create(Ctor.prototype); // steps 1 and 2: new object linked to Ctor.prototype
  const result = Ctor.apply(obj, args); // step 3: run the constructor with this = obj
  // step 4: an explicitly returned object replaces the new one; primitives are ignored
  return result !== null && (typeof result === 'object' || typeof result === 'function') ? result : obj;
}

export function myInstanceOf(obj: unknown, Ctor: { prototype: object }): boolean {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function')) return false;
  let proto = Object.getPrototypeOf(obj);
  while (proto !== null) {
    if (proto === Ctor.prototype) return true; // found the constructor's prototype on the chain
    proto = Object.getPrototypeOf(proto);
  }
  return false;
}

function Car(this: { make: string }, make: string) {
  this.make = make;
}
const car = myNew(Car, 'Tesla') as { make: string };
console.log(car.make, myInstanceOf(car, Car), myInstanceOf(car, Object), myInstanceOf(1, Number)); // Tesla true true false
```

Mention the limits: real `new` throws for classes called through `apply` (class constructors cannot be called without `new`), so a full version needs `Reflect.construct(Ctor, args)`; and real `instanceof` checks `Symbol.hasInstance` first.

### Problem 2: An LRU cache with `Map`

Implement `LRUCache<K, V>` with `get` and `set` in constant time and a fixed capacity. Use it to cache decoded avatar metadata in a chat app.

#### Solution

```typescript
export class LRUCache<K, V> {
  #map = new Map<K, V>(); // Map keeps insertion order: the first key is the least recently used

  constructor(private readonly capacity: number) {
    if (capacity < 1) throw new RangeError('capacity must be at least 1');
  }

  get(key: K): V | undefined {
    if (!this.#map.has(key)) return undefined;
    const value = this.#map.get(key)!;
    this.#map.delete(key); // move to the most recent position
    this.#map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.#map.has(key)) this.#map.delete(key);
    this.#map.set(key, value);
    if (this.#map.size > this.capacity) {
      const oldest = this.#map.keys().next().value as K; // first key in insertion order
      this.#map.delete(oldest);
    }
  }

  get size(): number {
    return this.#map.size;
  }
}

const cache = new LRUCache<string, { w: number; h: number }>(2);
cache.set('a', { w: 1, h: 1 });
cache.set('b', { w: 2, h: 2 });
cache.get('a'); // a is now most recent
cache.set('c', { w: 3, h: 3 }); // evicts b
console.log(cache.get('b'), cache.size); // undefined 2
```

Explain why `Map` makes this simple: deletion and re-insertion move a key to the end, and `keys().next()` gives the oldest in constant time. Compare with the textbook doubly linked list plus hash map, which you would write in Swift or Kotlin. A follow-up is "why not a `WeakMap`?": keys here are strings, which cannot be weak keys, and an LRU needs deterministic eviction by count.

### Problem 3: Make a paginated collection iterable

Given `fetchPage(cursor)` returning `{ items, nextCursor }`, write a class `Feed` that supports `for await (const post of feed)`, never fetches a page until it is needed, and stops fetching when the consumer breaks.

#### Solution

```typescript
type Post = { id: string; title: string };
type Page = { items: Post[]; nextCursor: string | null };

export class Feed implements AsyncIterable<Post> {
  constructor(private readonly fetchPage: (cursor: string | null) => Promise<Page>) {}

  async *[Symbol.asyncIterator](): AsyncGenerator<Post> {
    let cursor: string | null = null;
    let pagesLoaded = 0;
    try {
      do {
        const page: Page = await this.fetchPage(cursor); // fetched only when the consumer asks for more
        pagesLoaded++;
        yield* page.items;
        cursor = page.nextCursor;
      } while (cursor !== null);
    } finally {
      // Runs on completion and also when the consumer breaks early (for await calls return()).
      console.log(`feed closed after ${pagesLoaded} page(s)`);
    }
  }
}

// Demo with a fake API of three pages.
const fakeApi = async (cursor: string | null): Promise<Page> => {
  const n = cursor === null ? 0 : Number(cursor);
  return {
    items: [{ id: `${n}a`, title: 'A' }, { id: `${n}b`, title: 'B' }],
    nextCursor: n < 2 ? String(n + 1) : null,
  };
};

(async () => {
  for await (const post of new Feed(fakeApi)) {
    if (post.id === '1a') break; // logs "feed closed after 2 page(s)"; page 3 is never requested
  }
})();
```

The key points are laziness (a generator runs only when `next()` is called), early termination through `return()` running the `finally` block, and that this is the same shape as Dart's `async*` stream or a Swift `AsyncSequence`. In a React Native screen, you would drive this from an infinite list's `onEndReached` or use TanStack Query's infinite queries, which add caching and refetching.

## Recap

- Objects delegate reads up the prototype chain; writes create own properties that shadow inherited ones.
- `new` creates an object linked to `Fn.prototype`, runs the constructor with that `this`, and returns it unless the constructor returns another object. `instanceof` searches the chain.
- Classes are prototype syntax with better rules: mandatory `new`, strict mode, non-enumerable methods, `super`, and a base-created `this` that makes subclassing built-ins work.
- Subclass fields initialise after `super()` returns, so never call overridable methods from constructors. Swift and Dart order initialisation differently.
- `#private` is real runtime privacy with `#x in obj` brand checks; TypeScript `private` is erased.
- Getters and methods live on the prototype: spread, `JSON.stringify` and persistence drop them. Keep state plain.
- Objects order integer keys first; `Map` keeps insertion order for all key types and is better for dynamic keys.
- `WeakMap` caches per object without leaks; `WeakRef` and `FinalizationRegistry` are non-deterministic, and older Hermes versions lack `FinalizationRegistry`, so never use them for app logic.
- Iterables power `for...of` and spread; generators are lazy, stateful iterators, and async generators model paginated streams with clean early exit.
