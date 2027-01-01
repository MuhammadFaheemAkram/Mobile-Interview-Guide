---
title: Modules & Modern Syntax
summary: "ES modules versus CommonJS, live bindings and circular imports, how Metro resolves and bundles modules, tree shaking and barrel files, and the modern syntax every React Native codebase uses: destructuring, spread, optional chaining, nullish coalescing, logical assignment and the copy-based array methods."
level: core
tags: [javascript, typescript, modules, esm, commonjs, metro, syntax, immutability]
checked: 2026-12-23
---

## Overview

Two things in this topic look trivial and are not.

**Modules** decide how code is split into files, what each file shares, when each file's top-level code runs, and how the bundler turns hundreds of files into one JavaScript bundle shipped inside the app. JavaScript has two module systems: **ES modules** (`import`/`export`, the standard) and **CommonJS** (`require`/`module.exports`, from Node). React Native code is written as ES modules, but Metro, the bundler, has traditionally converted them to a CommonJS-style module system at build time. That conversion explains several behaviours interviewers ask about: circular imports that yield `undefined`, `.default` showing up on `require`, why tree shaking was historically missing, and why barrel files slow startup.

**Modern syntax** (ES2015 onwards) is what every React Native file is written in: destructuring props, spreading state, optional chaining through API responses, `??` for defaults. Interviewers use it for quick-fire checks ("what is `0 || 10` versus `0 ?? 10`?") and as a lens on immutability, because React decides whether to re-render by comparing references, so the way you copy and update objects is a correctness issue, not style.

> [!NOTE]
> **Coming from Flutter or iOS:** an ES module is closer to a Dart library file than to a Swift module. Each file is its own scope; nothing is visible outside unless exported, and nothing is visible inside unless imported, like Dart's `import` with `show`. Swift's module is a whole target with `internal` access; JavaScript has no target-wide visibility, so "module" in an interview almost always means "one file". `export` is like Dart's public-by-default top level, and an unexported binding is like a Dart `_private` name.

## How it works under the hood

### ES modules: static structure and live bindings

```typescript
// math.ts
export const PI = 3.14159;                 // named export
export function area(r: number) { return PI * r * r; }
export default function circumference(r: number) { return 2 * PI * r; } // default export

// app.ts
import circumference, { area, PI as pi } from './math';  // default + named + rename
import * as math from './math';                          // namespace object
import type { Config } from './config';                   // type-only, erased at build time
```

Properties of ES modules that matter in interviews:

- **Static.** `import` and `export` are top-level declarations, not statements you can put in an `if`. The bundler knows the full dependency graph without running code, which is what makes tree shaking and type checking possible. For conditional or lazy loading there is the `import()` expression, which returns a promise of the module's namespace.
- **Hoisted.** All imports are resolved and the imported modules evaluated before any code of the importing module runs, regardless of where the `import` lines appear.
- **Evaluated once.** A module's top-level code runs the first time it is needed; every importer shares the same instance. A module-level `const cache = new Map()` is effectively a singleton.
- **Live bindings.** An import is not a copy of the value. It is a read-only view of the exporting module's variable. If the exporter reassigns an exported `let`, importers see the new value. Importers cannot assign to it.
- **Strict mode** is always on by the specification. Expo keeps it; the Babel preset of a bare React Native app leaves it out, except in class bodies.

### CommonJS: dynamic and by value

```javascript
// counter.js (CommonJS)
let count = 0;
module.exports = { count, increment() { count += 1; } };

// main.js
const { count, increment } = require('./counter');
increment();
console.log(count); // 0: destructuring copied the value at require time
```

`require` is an ordinary function call that runs at runtime, returns the `module.exports` object, and can be called anywhere, including inside functions and `if` blocks. What you get is an object; destructuring it copies the current values.

| | ES modules | CommonJS |
| --- | --- | --- |
| Syntax | `import` / `export` | `require()` / `module.exports` |
| Structure | Static, analysable before running | Dynamic, known only by running |
| Bindings | Live, read-only views | Values copied out of an object |
| Loading | Hoisted; dependencies evaluated first | Synchronous, at the `require` call |
| Circular access before init | `ReferenceError` (temporal dead zone) | `undefined` from a partially filled `exports` |
| Default export | First-class (`export default`) | Convention: `module.exports = x` |
| Tree shaking | Possible | Practically impossible |

### What Metro does with your modules

Metro builds the bundle in three phases: **resolution** (turn each import specifier into a file path), **transformation** (run Babel on each file: strip TypeScript and Flow types, compile JSX, transform syntax the engine does not support, and by default convert ES modules to Metro's CommonJS-style module system), and **serialization** (concatenate all modules into one bundle, each wrapped in a factory function with a numeric id). In release builds the bundle is then compiled to Hermes bytecode. The full pipeline is covered in the Metro Bundler & the Build Pipeline topic.

```mermaid
flowchart LR
  A["import Button from './Button'"] --> B["Resolve: platform file, package exports"]
  B --> C["Transform with Babel: types, JSX, ESM to module factory"]
  C --> D["Serialize: one bundle of numbered factories"]
  D --> E["Release: Hermes bytecode"]
  D --> F["Runtime: require by id, run factory once, cache exports"]
```

Because Babel's module transform compiles each use of an imported name to a property read on the module's exports object (`_math.area(...)`, not a copied local), **live bindings survive** the conversion. What does not survive is the temporal dead zone for circular imports: a `const`, `let` or class that is not initialised yet reads as `undefined` instead of throwing a `ReferenceError`.

**Resolution rules worth knowing:**

- **Platform extensions.** For `./Button`, Metro prefers `Button.ios.tsx` or `Button.android.tsx` for the platform being bundled, then `Button.native.tsx`, then `Button.tsx`. This is how platform-specific files work (covered in the Platform-Specific Code & Responsive Design topic).
- **`package.json` fields.** For packages, Metro reads the `react-native` field before `browser` and `main`, so libraries can ship a React Native entry point.
- **Package `exports`.** Since React Native 0.79, Metro resolves the `exports` and `imports` fields of `package.json` by default, with a `react-native` condition. This was a breaking change for a few packages; the escape hatch is `resolver.unstable_enablePackageExports = false` in `metro.config.js`. With `exports`, a package can forbid deep imports into its internals.
- **Deep imports into React Native itself** (`react-native/Libraries/...`) are deprecated. Since React Native 0.87 the default Strict TypeScript API only types what the root `react-native` entry exports, so deep imports are type errors.

### Dynamic `import()` in React Native

`const { Chart } = await import('./Chart')` works in Metro. In development, with lazy bundling, Metro can fetch the module on demand. In a normal release build, the module is still inside the single bundle: `import()` defers **evaluation**, not download. That still helps startup, because the module's top-level code (and its dependencies) runs only when needed. Real bundle splitting with separately downloaded chunks is limited (Expo Router uses it for async routes on web). For native apps, the usual startup tool is deferring evaluation with inline requires or `import()`, covered in the Startup Time, Bundle Size & Memory topic.

### Tree shaking and barrel files

**Tree shaking** removes exports nobody imports. It needs static ES modules, so a bundler that converts everything to CommonJS early cannot do it. Historically Metro did not tree shake at all. Expo added tree shaking on top of Metro: experimental from SDK 52 and enabled by default from SDK 54, running only for production bundles and only on modules that use `import`/`export`. Plain React Native CLI apps rely on Metro's own dead-code elimination, which removes unreachable code inside a module but not unused modules.

A **barrel file** is an `index.ts` that re-exports everything in a folder:

```typescript
// components/index.ts (a barrel)
export * from './Button';
export * from './Chart';      // imports a heavy charting library
export * from './MapView';    // imports a native map module
```

`import { Button } from '@/components'` looks free, but without tree shaking it pulls `Chart` and `MapView` into the bundle and, unless inline requires defer it, **evaluates them at startup**. In large apps, barrels are a common cause of slow startup and of circular dependencies, because everything in the folder now depends on everything else through the barrel. Teams either ban them for internal code (lint rules such as `no-restricted-imports` or dedicated barrel-file plugins) or keep them only at package boundaries.

### Circular dependencies

```mermaid
sequenceDiagram
  participant App as App.ts
  participant A as session.ts
  participant B as api.ts
  App->>A: require session
  A->>B: require api, before session finished
  B->>A: require session again
  A-->>B: partially initialised exports, getToken is undefined
  B-->>A: api exports
  A-->>App: session exports
```

When `session.ts` imports `api.ts` and `api.ts` imports `session.ts`, whichever module starts first is only partly initialised when the other one reads it. In Metro's CommonJS-style runtime, anything not yet assigned reads as `undefined`. (Exported `function` declarations are the exception: they are hoisted and assigned first, so assume `getToken` here is an arrow function in a `const`.) If `api.ts` only uses `getToken` later, inside a function, it works; if it uses it at the top level (`const token = getToken()`), it crashes or silently misbehaves depending on load order. Metro prints a "Require cycle" warning in development for exactly this reason. Fixes, in order of preference: move the shared piece into a third module both import, invert the dependency (pass `getToken` into the API client), or defer the access into a function.

### Modern syntax that React Native code relies on

| Syntax | Meaning | Key rule |
| --- | --- | --- |
| `const { a, b = 1, ...rest } = obj` | Object destructuring with default and rest | Default applies only when the value is `undefined`, not `null` |
| `const [first, , third] = arr` | Array destructuring | Works on any iterable |
| `{ ...obj, a: 2 }`, `[...arr, x]` | Spread | Shallow copy: nested objects are shared |
| `user?.address?.city`, `fn?.()`, `arr?.[0]` | Optional chaining | Short-circuits to `undefined` if the left side is `null` or `undefined` |
| `a ?? b` | Nullish coalescing | Falls back only for `null` and `undefined` |
| `a \|\| b` | Logical or | Falls back for every falsy value: `0`, `''`, `false`, `NaN` |
| `a ??= b`, `a \|\|= b`, `a &&= b` | Logical assignment (ES2021) | Assigns only when the condition holds, and short-circuits |
| `` `Hello ${name}` ``, tagged templates | Template literals | Tagged form is how styled-components and `graphql` tags work |
| `1_000_000` | Numeric separators | Purely visual |
| `arr.at(-1)` | Relative indexing (ES2022) | Negative indexes from the end |
| `toSorted`, `toReversed`, `toSpliced`, `with` | Change array by copy (ES2023) | Return a new array; originals untouched |
| `Object.groupBy`, `Map.groupBy` | Grouping (ES2024) | In the Hermes of 0.89; check older releases |
| `structuredClone(value)` | Deep copy | A global in React Native since 0.89 |

Syntax is transformed by Babel through `@react-native/babel-preset` (or `babel-preset-expo`) when the engine needs it. **Built-in functions and methods are not transformed**: if the Hermes version in your React Native release does not implement a method such as `Array.fromAsync` (0.89 does not), Babel cannot add it, and the call throws `TypeError: ... is not a function` at runtime, often only on the path that uses it. Check the engine for recent built-ins, and polyfill deliberately if needed.

### Immutability: why copying style is a correctness issue

React decides whether state changed with `Object.is` on the old and new values. Mutating an object and setting it again passes the same reference, so React may skip the render, memoized children see "no change", and selectors return stale results.

```typescript
type Todo = { id: string; title: string; done: boolean };

// Wrong: mutates in place, same array reference
todos.find((t) => t.id === id)!.done = true;
setTodos(todos);

// Right: new array, new object for the changed item, other items shared
setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: true } : t)));
```

Structural sharing (copy only the path that changed, reuse everything else) is the pattern behind every immutable state library. Redux Toolkit and Zustand's middleware use Immer to let you write "mutating" code against a draft that produces a structurally shared copy. `Object.freeze` is shallow and runtime-only; TypeScript's `readonly` and `as const` are compile-time only. Neither replaces copying correctly.

> [!NOTE]
> **Coming from Flutter or iOS:** Swift structs give you value semantics for free: `var copy = state; copy.items.append(x)` never touches the original. JavaScript objects and arrays are always references, like Swift classes or Dart objects, so the copy has to be explicit. Spread is the equivalent of Dart's `copyWith`, written inline. `toSorted` exists because `sort` mutates in place, which was a common bug in state updates.

## Code examples

### Imports, exports and type-only imports

```typescript
// features/cart/cartStore.ts
import type { Product } from '@/features/catalog/types';  // erased from the bundle
import { formatPrice } from '@/shared/money';

export type CartLine = { product: Product; quantity: number };

// Module-level state: evaluated once, shared by every importer (a singleton)
const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);                 // unsubscribe
}

export function lineTotal(line: CartLine): string {
  return formatPrice(line.product.priceCents * line.quantity);
}
```

`import type` (and `export type`) tells both TypeScript and Babel that the import is only for types, so it is removed entirely. That matters because Babel compiles each file on its own without type information (`isolatedModules`), so it cannot always tell whether a name is a type. With `verbatimModuleSyntax` enabled, TypeScript forces you to mark type-only imports explicitly, which keeps what you write and what Babel emits identical. A type import also cannot create a runtime circular dependency.

### Defaults: `||` versus `??`, and destructuring defaults

```typescript
type Settings = { pageSize?: number | null; title?: string; retries?: number };

function readSettings(s: Settings) {
  const a = s.pageSize || 20;     // 0 becomes 20: a bug if 0 is a valid value
  const b = s.pageSize ?? 20;     // only null or undefined become 20

  const { title = 'Untitled', retries = 3 } = s;
  // `title` defaults only when s.title is undefined.
  // If the API sends title: null, `title` is null, not 'Untitled'.

  return { a, b, title, retries };
}

// Logical assignment: lazily initialise a cache entry
const cache = new Map<string, string[]>();
function bucket(key: string): string[] {
  let entry = cache.get(key);
  entry ??= [];                   // assign only if null or undefined
  cache.set(key, entry);
  return entry;
}
```

### Optional chaining through an API response

```typescript
type ApiUser = {
  profile?: { address?: { city?: string } | null } | null;
  onLogout?: () => void;
  tags?: string[];
};

function describe(user: ApiUser | undefined) {
  const city = user?.profile?.address?.city ?? 'Unknown city';
  user?.onLogout?.();             // call only if the function exists
  const firstTag = user?.tags?.[0];
  return { city, firstTag };
}
```

Optional chaining short-circuits the **whole** rest of the chain: if `user` is `undefined`, `user?.profile.address` does not throw on `.address`, because evaluation stops at the first `?.`. But `(user?.profile).address` does throw, because the parentheses end the chain.

### Updating nested state immutably

```typescript
type Conversation = {
  id: string;
  messages: { id: string; text: string; status: 'sending' | 'sent' | 'failed' }[];
  meta: { unread: number; lastSeenAt: number };
};

type State = { byId: Record<string, Conversation> };

// Mark one message as sent: copy only the path that changes.
function markSent(state: State, conversationId: string, messageId: string): State {
  const convo = state.byId[conversationId];
  if (!convo) return state;                          // unchanged: same reference

  return {
    ...state,
    byId: {
      ...state.byId,
      [conversationId]: {
        ...convo,
        messages: convo.messages.map((m) =>
          m.id === messageId ? { ...m, status: 'sent' } : m,  // other messages shared
        ),
      },
    },
  };
}

// Copy-based array methods avoid accidental mutation of state arrays.
function sortedByTitle(items: readonly { title: string }[]) {
  return items.toSorted((x, y) => x.title.localeCompare(y.title)); // original untouched
}
```

Returning the same `state` reference when nothing changed is deliberate: it lets React and selectors skip work.

### Lazy loading a heavy screen module

```tsx
import { lazy, Suspense } from 'react';
import { ActivityIndicator } from 'react-native';

// The chart module and its dependencies are evaluated only when this renders.
const AnalyticsChart = lazy(() => import('./AnalyticsChart'));

export function AnalyticsScreen() {
  return (
    <Suspense fallback={<ActivityIndicator />}>
      <AnalyticsChart />
    </Suspense>
  );
}
```

`React.lazy` expects a module with a default export. In a release build the code is in the same bundle, so this saves startup evaluation time rather than download size.

## Pitfalls and interview traps

> [!TRAP]
> "Spread makes a copy, so I can mutate the copy." It makes a **shallow** copy. `const next = { ...state }; next.user.name = 'x'` mutates `state.user` too, because both objects share the same `user`. Copy every level you change, use Immer, or use `structuredClone` when you truly need a deep copy (it throws on functions and drops class prototypes).

> [!TRAP]
> `count || 10` when `count` can be `0`. `||` treats `0`, `''`, `false` and `NaN` as missing. Use `??` for "use a default only when the value is absent". In JSX the same mistake renders a stray `0`: `{items.length && <List />}` renders `0` when the list is empty, and in React Native a bare number outside `<Text>` is an error. Use `items.length > 0 &&`.

> [!TRAP]
> Destructuring defaults do not apply to `null`. APIs often send `null` for missing fields, so `const { title = 'Untitled' } = apiItem` leaves `title` as `null`. Normalise at the API boundary with `??`.

> [!TRAP]
> "Imports copy values." ES module imports are live bindings, and Babel's CommonJS conversion preserves that by reading from the module object each time. But destructuring a `require` result, or reading an export into a local at module load, copies the value at that moment.

> [!WARNING]
> Calling a built-in your engine lacks. Babel transforms syntax, not library methods. A newer method like `Array.fromAsync` can work in Jest on Node and in a browser-based test but throw at runtime on device. Run important flows on a real build, and add an explicit polyfill where you rely on recent built-ins.

> [!TRAP]
> `arr.sort()` in a reducer or setter. `sort` and `reverse` mutate the array in place and return the same reference. Sorting a state array this way mutates state; and `setItems(items.sort(...))` passes the same reference, so React may bail out. Use `toSorted`, or copy first with `[...items].sort(...)`.

> [!WARNING]
> Circular imports between feature modules work until someone adds a top-level use of an import, then break in ways that depend on which screen loaded first. Treat Metro's "Require cycle" warnings as errors in large codebases, and enforce module boundaries with lint rules (covered in the Dependency Injection & Modularisation topic).

## Interview questions

### Q1. What is the difference between ES modules and CommonJS?

ES modules use `import` and `export`. They are static: imports are top-level declarations, so tools know the whole dependency graph without running code. They are hoisted, so dependencies are evaluated before the importing module's body. Imports are live, read-only bindings to the exporter's variables, and by the specification modules are always in strict mode (a bare React Native app's Babel preset leaves it out).

CommonJS uses `require()` and `module.exports`. `require` is a normal function evaluated at runtime, can appear anywhere, and returns an object; destructuring it copies values at that moment. It is synchronous and dynamic, which makes static analysis and tree shaking very hard.

In React Native you write ES modules, but Metro has traditionally transformed them into a CommonJS-style module system: each file becomes a factory function, registered with an id, run once on first `require`, with its exports cached. So you get ES module syntax with CommonJS-style runtime behaviour, which is why circular imports produce `undefined` rather than a `ReferenceError`.

### Q2. What are live bindings? Give an example where they matter.

An ES module import is not a copy of the exported value; it is a read-only view of the exporting module's variable. If the exporter reassigns it, every importer sees the new value.

```typescript
// featureFlags.ts
export let flags: Record<string, boolean> = {};
export function setFlags(next: Record<string, boolean>) { flags = next; }

// screen.ts
import { flags } from './featureFlags';
export const isNewCheckout = () => flags.newCheckout === true; // sees updates
```

After `setFlags` runs, `isNewCheckout()` reads the new object, because `flags` is a live binding. If `screen.ts` had done `const current = flags` at top level, it would hold the old object forever. With CommonJS, `const { flags } = require('./featureFlags')` copies the reference at require time and never sees the reassignment.

Babel's conversion keeps live bindings by compiling uses to `_featureFlags.flags`. In practice, I avoid exported mutable `let`s anyway: they are implicit global state. A store with a subscribe function is clearer and lets React re-render on change.

### Q3. What happens with circular imports in a React Native app?

If module A imports B and B imports A, then when A starts evaluating, it first requires B; B's body runs and requires A, but A is not finished, so B receives A's partially filled exports. In Metro's CommonJS-style runtime, a `const`, `let` or class that A has not yet assigned reads as `undefined` (function declarations are hoisted, so they already work). Inline requires, on by default in the React Native CLI's Metro config and off in Expo's, can hide this by loading A only at first use. In native ES modules it would be a `ReferenceError` from the temporal dead zone.

If B only uses A's exports inside functions called later, it works by luck of timing. If B uses them at its top level, for example `const client = createClient(getToken)` where `getToken` is a `const` arrow function, you get `undefined is not a function` or a subtly wrong value, and the failure depends on which module the app imported first, so it can appear only on one screen or one platform.

Metro warns "Require cycle" in development. The fixes are structural: extract the shared part into a third module, invert the dependency by injecting it, or remove barrel files that create accidental cycles. In big codebases I make the cycle check fail CI with a dependency analysis tool.

### Q4. How does Metro resolve `import Button from './Button'` and `import x from 'some-lib'`?

For a relative path, Metro tries file extensions from its `sourceExts` list with platform variants: the file for the platform being bundled, like `Button.ios.tsx`, wins over `Button.native.tsx`, which wins over `Button.tsx`. It also tries directories with an `index` file. That is the mechanism behind platform-specific files.

For a package name, Metro walks up `node_modules` folders like Node does, then reads the package's `package.json`. Since React Native 0.79 it honours the `exports` and `imports` maps by default, matching conditions that include `react-native`, so a package can expose a React Native build and block deep imports. Without `exports`, it uses `resolverMainFields`, which prefers the `react-native` field, then `browser`, then `main`.

Senior details: the 0.79 switch to `exports` broke a few packages, and the temporary escape hatch is `resolver.unstable_enablePackageExports = false`. Monorepos need `watchFolders` and correct `nodeModulesPaths` so Metro sees hoisted packages, and duplicate copies of React in a monorepo cause the "invalid hook call" error because two module instances exist.

### Q5. Does React Native do tree shaking?

Plain Metro historically did not: it converted modules to CommonJS early, then minified, so unused exports and unused modules imported through a barrel stayed in the bundle. The minifier removes dead code inside a module, not unused modules.

Expo added tree shaking on top of Metro: experimental from SDK 52, on by default from SDK 54. It only runs for production bundles and only on modules written with `import`/`export`; CommonJS files and packages marked with side effects are kept. It also expands `export *` barrels into named exports so unused ones can be dropped.

Even with tree shaking, I care more about **evaluation** than size for startup, because a native app's bundle is on disk, not downloaded. What hurts startup is running hundreds of module factories before the first screen. So I combine three things: avoid barrel imports in app code, use lazy evaluation (inline requires, `import()`, `React.lazy`) for heavy features, and measure with a bundle visualiser such as Expo Atlas.

### Q6. What is a barrel file and why do teams ban them?

A barrel is an `index.ts` that re-exports a folder: `export * from './Button'; export * from './Chart'`. It gives tidy imports, `import { Button } from '@/components'`, but it means importing one thing depends on everything in the folder.

The costs in React Native: without effective tree shaking or inline requires, every re-exported module is included and evaluated at startup, including heavy libraries pulled in by a component you never use on the first screen. Barrels also create circular dependencies: a component imports a sibling through the barrel, the barrel imports that component, and you have a cycle. They slow down Fast Refresh and test runs for the same reason: touching one file invalidates many.

My policy is to allow barrels at package boundaries, for example a design system package with a curated public API, and to ban them inside feature code with a lint rule. That keeps the public API clear while the internal graph stays shallow.

### Q7. What is the difference between `??` and `||`? What does this print?

```javascript
const a = 0 || 10;
const b = 0 ?? 10;
const c = '' || 'x';
const d = '' ?? 'x';
const e = null ?? undefined ?? 'z';
const f = false || null;
console.log(a, b, c, d, e, f);
```

It prints `10 0 x  z null` (with `d` being an empty string between `x` and `z`).

`||` returns the right side when the left is falsy: `0`, `''`, `false`, `NaN`, `null`, `undefined`. `??` returns the right side only when the left is `null` or `undefined`. So `0 ?? 10` keeps `0` and `'' ?? 'x'` keeps the empty string. `null ?? undefined` gives `undefined`, and `undefined ?? 'z'` gives `'z'`. `false || null` returns `null` because `||` returns the last operand evaluated, not a boolean.

The rule I use: `??` for defaults on data, where `0` and `''` are valid values, like a page size or a quantity; `||` only when every falsy value really means "absent". Mixing `??` with `||` or `&&` without parentheses is a syntax error, which is deliberate.

### Q8. Explain optional chaining precisely. What does `a?.b.c()` do when `a` is undefined?

`?.` checks whether the value on its left is `null` or `undefined`. If so, the **entire** remaining chain short-circuits and the expression evaluates to `undefined`; otherwise it continues normally. So `a?.b.c()` returns `undefined` when `a` is undefined: it does not try to read `.c` from `undefined`. But if `a` exists and `a.b` is undefined, `.c` throws, because there is no `?.` before it.

It has three forms: property `obj?.prop`, computed `obj?.[key]`, and call `fn?.()`, which calls only if `fn` is not nullish (a non-function value still throws). Parentheses end a chain: `(a?.b).c` throws when `a` is undefined.

The trade-off: optional chaining everywhere hides contract violations. If an API guarantees `user.profile`, writing `user?.profile?.name` turns a backend bug into silently missing UI. I prefer to validate responses at the API boundary (for example with zod), produce precise types, and use `?.` only where absence is legitimately part of the model.

### Q9. Is the spread operator a deep or shallow copy? How do you copy deeply?

Shallow. `{ ...obj }` creates a new object with the same top-level properties; nested objects and arrays are shared by reference. `[...arr]` copies the array but not its elements.

For a deep copy, `structuredClone(value)` handles nested objects, arrays, `Map`, `Set`, `Date`, typed arrays and cycles; it is a global in React Native since 0.89. It throws on functions and does not preserve class prototypes, so class instances come back as plain objects. `JSON.parse(JSON.stringify(x))` is the old trick, and it loses `undefined`, `Date` objects (they become strings), `Map`, `Set` and `NaN`.

In React state I rarely want a deep copy. I want structural sharing: copy only the path that changes, so unchanged subtrees keep their references and memoized children skip rendering. A deep copy creates new references everywhere and defeats memoization. The structuredClone and copying details are covered in the Values, Types & Coercion topic.

### Q10. Why does mutating state break React, and what are the modern array methods for it?

React compares the previous and next state with `Object.is`. If you mutate an array and pass the same array back, the reference is unchanged, so React can bail out of the update, memoized components and selectors see "no change", and you get stale UI. Even when a re-render happens for another reason, mutation breaks things like concurrent rendering, where React may render with a snapshot that should not have changed.

The mutating array methods are `push`, `pop`, `splice`, `sort`, `reverse`, `fill` and index assignment. ES2023 added copy versions: `toSorted`, `toReversed`, `toSpliced` and `with(index, value)`, which return new arrays. Together with `map`, `filter`, `concat` and spread they cover state updates without mutation.

The caveat for React Native is runtime support: Babel cannot polyfill methods, so recent built-ins depend on the Hermes version in your React Native release. For built-ins newer than these, I check before use, or polyfill explicitly.

### Q11. What does this print?

```javascript
const settings = { theme: { mode: 'dark' }, fontScale: 1 };
const copy = { ...settings, fontScale: 1.2 };
copy.theme.mode = 'light';

const { theme: { mode }, missing = 'default', fontScale: scale = 2 } = settings;
console.log(settings.theme.mode, copy.fontScale, settings.fontScale, mode, missing, scale);
```

It prints `light 1.2 1 light default 1`.

The spread copied `settings` shallowly, so `copy.theme` and `settings.theme` are the same object; setting `mode` to `'light'` changes both. `fontScale` was overridden only on the copy. The destructuring then reads from `settings`: nested destructuring pulls `mode`, which is now `'light'`; `missing` is undefined so its default applies; `fontScale` exists, so the renamed `scale` takes `1` and the default `2` is ignored.

### Q12. What does `import type` do, and why does it matter with Babel?

`import type { User } from './types'` declares that the import is only used as a type, so it is erased completely from the output. Babel compiles each file in isolation without type information, so for a normal `import { User } from './types'` it cannot always know whether `User` is a type or a value. TypeScript's `isolatedModules` option flags code that a single-file transpiler cannot compile safely, and `verbatimModuleSyntax` goes further: imports without `type` are kept exactly as written, and type-only imports must be marked.

Why it matters in practice: a type-only import that is not erased becomes a runtime import, which can create a circular dependency, load a heavy module just for a type, or fail if the module only exports types. Marking type imports keeps the runtime dependency graph honest. In a large React Native codebase I turn on `verbatimModuleSyntax` or at least the `consistent-type-imports` lint rule.

### Q13. How does `import()` work in React Native, and does it reduce bundle size?

`import('./Module')` returns a promise for the module's namespace object. Metro supports it. In development with lazy bundling, the module can be built and fetched on demand. In a standard native release build there is still one bundle, so the code is included; what you gain is **deferred evaluation**: the module's top-level code and its dependency tree run only when the promise is requested.

That is still valuable, because a native app does not download its bundle at startup and Hermes bytecode already removes most of the parse cost, so what is left is evaluating JavaScript. So `React.lazy(() => import('./Settings'))` for heavy, rarely visited screens shortens the time to the first screen. Separate downloadable chunks exist mainly for web through Expo Router's async routes. For native, I pair `import()` with inline requires and measure with the startup tools in the Startup Time, Bundle Size & Memory topic.

### Q14. What is the difference between default and named exports? Which do you prefer?

A module can have one default export, imported with any name (`import Anything from './x'`), and any number of named exports, imported by their exact name or renamed explicitly (`import { a as b }`).

I prefer named exports for application code. Names are consistent across the codebase, so search and refactoring tools work; auto-import picks the right name; and renaming the export updates every import. Defaults allow the same component to be imported as `Button`, `Btn` and `PrimaryButton` in three files.

Defaults are still required by some APIs: `React.lazy` expects a module whose default export is the component, and Expo Router route files must default-export the screen. And with CommonJS interop, a default export becomes `module.exports.default`, which is why some `require` calls need `.default`, as React Native 0.79's move of internal modules to `export` syntax showed.

### Q15. How would you detect and fix a missing built-in that crashes only on device?

The symptom is `TypeError: undefined is not a function` on a line like `Array.fromAsync(...)`, often reported from production and not seen in Jest, because Jest runs on Node, whose V8 has the method.

First I confirm with a quick check on a device build: `typeof Array.fromAsync`. Then I choose: replace the call with an equivalent that the engine has (a `for await` loop), add a targeted polyfill for that one method early in the entry file, or upgrade React Native to a release whose Hermes implements it.

To prevent it, I align the TypeScript `lib` setting with what the engine provides, so the type checker rejects methods we do not have, rather than leaving `lib` on the latest ECMAScript. And I run critical flows on real release builds in CI with an end-to-end tool, because only that exercises the real engine.

### Q16. How would you structure modules in a large React Native app to keep startup fast and dependencies sane?

I think about the module graph as an architecture artefact, not an accident.

Structure: feature folders that expose a small public API (one entry file per feature, not a barrel of everything), with shared code in `shared` or separate workspace packages. Features may depend on shared code, never on each other's internals; cross-feature communication goes through navigation, events or injected interfaces. I enforce this with lint rules on import paths or a dependency-graph checker in CI, including a check for cycles.

Startup: the root imports only what the first screen needs. Heavy features load through `React.lazy` or navigation-level lazy loading, Metro inline requires defer module evaluation until first use, and modules avoid side effects at the top level (no network calls or heavy computation at import time), so deferring them is safe. I measure time to interactive on a mid-range Android device in release builds before and after changes.

Hygiene: `import type` everywhere for types, no deep imports into libraries or React Native internals, and periodic bundle analysis to catch a dependency that pulled in something large. The trade-off is a bit more ceremony per feature; the payoff is a graph that stays understandable at a hundred engineers.

### Q17. What are logical assignment operators and where are they useful?

ES2021 added `a ||= b`, `a &&= b` and `a ??= b`. Each assigns only if the condition holds, and, importantly, short-circuits: the right side is not evaluated and no assignment happens otherwise. `a ??= b` means `a ?? (a = b)`, not `a = a ?? b`; the difference matters for setters and read-only properties, because no write happens when `a` already has a value.

Typical uses: lazy initialisation (`cache[key] ??= computeExpensive()`), filling defaults in an options object, and conditional updates (`user.name &&= user.name.trim()`). In React state they appear less, because state updates must create new objects rather than assign into existing ones.

### Q18. Why can't you write `{items.length && <List />}` in React Native?

When `items` is empty, `items.length && <List />` evaluates to `0`, because `&&` returns the first falsy operand. React renders numbers as text. On the web you see a stray "0"; in React Native, a raw string or number outside a `<Text>` component is an error ("Text strings must be rendered within a `<Text>` component"). Current versions log it in development and draw nothing; older versions threw it, which crashed the screen, and React Native Testing Library still throws.

The fix is to make the condition a real boolean: `items.length > 0 && <List />`, `!!items.length && ...`, or a ternary with `null`. It is a classic example of `&&`/`||` returning operands rather than booleans, and it is worth a lint rule (`react/jsx-no-leaked-render`) in React Native codebases.

## Problem solving

### Problem 1: A typed, immutable `setIn`

Write `setIn(obj, path, value)` that returns a new object with the value at `path` replaced, copying only the objects along the path (structural sharing), returning the same object if the value is already equal, and leaving the input untouched. Keep it to plain objects and arrays.

#### Solution

```typescript
type Path = readonly (string | number)[];

export function setIn<T>(obj: T, path: Path, value: unknown): T {
  if (path.length === 0) {
    return (Object.is(obj, value) ? obj : value) as T;  // unchanged: same reference
  }

  const [key, ...rest] = path;
  const container = (obj ?? (typeof key === 'number' ? [] : {})) as Record<string | number, unknown>;
  const current = container[key];
  const nextChild = setIn(current, rest, value);

  if (Object.is(current, nextChild)) return obj;       // nothing changed below: share

  if (Array.isArray(container)) {
    const copy = [...container];
    copy[key as number] = nextChild;                    // also works one past the end
    return copy as T;
  }
  return { ...container, [key]: nextChild } as T;       // copy this level only
}

// Usage
const state = { users: [{ name: 'Ada', prefs: { theme: 'dark' } }], version: 1 };
const next = setIn(state, ['users', 0, 'prefs', 'theme'], 'light');
// next !== state, next.users !== state.users, next.version === 1
// setIn(state, ['version'], 1) === state (no change, same reference)
```

What to point out: only the four containers along the path are new; everything else is shared, which keeps memoized components and selectors cheap. Returning the original reference when nothing changed is what lets React skip work. ES2023's `container.with(index, nextChild)` looks shorter, but it throws a `RangeError` when the index is outside the array, so it cannot append or fill a missing array. The precise TypeScript typing of paths (so `['users', 0, 'oops']` is a compile error) needs recursive conditional types, covered in the TypeScript Advanced Types for React topic.

### Problem 2: Break a circular dependency

```typescript
// auth/session.ts
import { apiClient } from '../api/client';
export let accessToken: string | null = null;
export async function login(email: string, password: string) {
  const res = await apiClient.post('/login', { email, password });
  accessToken = res.token;
}

// api/client.ts
import { accessToken } from '../auth/session';
export const apiClient = createClient({ headers: { Authorization: `Bearer ${accessToken}` } });
```

Explain what goes wrong and restructure it.

#### Solution

There are two bugs. The cycle: if `session.ts` loads first, it requires `client.ts`, which requires `session.ts` while it is half-evaluated, so `accessToken` reads as `undefined` at that moment (in Metro's CommonJS runtime). The second bug would exist even without the cycle: `client.ts` reads `accessToken` once, at module load, into a header string, so the header never changes after login.

Fix both by inverting the dependency: the client asks for the token when it sends a request, through a function injected at the composition root.

```typescript
// api/client.ts: knows nothing about auth
type TokenProvider = () => string | null;
let getToken: TokenProvider = () => null;
export function setTokenProvider(provider: TokenProvider) { getToken = provider; }

export async function post<T>(path: string, body: unknown): Promise<T> {
  const token = getToken();                               // read at call time, not load time
  const res = await fetch(`https://api.example.com${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

// auth/session.ts: depends on the client, not the other way round
import { post } from '../api/client';
let accessToken: string | null = null;
export const currentToken = () => accessToken;
export async function login(email: string, password: string) {
  accessToken = (await post<{ token: string }>('/login', { email, password })).token;
}

// app/bootstrap.ts: the composition root wires them together once
import { setTokenProvider } from '../api/client';
import { currentToken } from '../auth/session';
setTokenProvider(currentToken);
```

The dependency now points one way (auth depends on api), the token is read per request, and the wiring is explicit at startup. In a real app the token lives in a store backed by secure storage, and refresh uses single-flight deduplication (covered in the Promises & async/await topic and the Networking & API Layer topic).

### Problem 3: A safe `groupBy` for any engine

Implement a typed `groupBy(items, keyFn)` that returns `Record<K, T[]>`, uses the native `Object.groupBy` when available, and falls back otherwise. It must not mutate the input.

#### Solution

```typescript
export function groupBy<T, K extends PropertyKey>(
  items: Iterable<T>,
  keyFn: (item: T, index: number) => K,
): Partial<Record<K, T[]>> {
  // Use the engine's implementation when present (ES2024).
  const native = (Object as unknown as {
    groupBy?: (items: Iterable<T>, fn: (item: T, index: number) => K) => Partial<Record<K, T[]>>;
  }).groupBy;
  if (typeof native === 'function') return native(items, keyFn);

  // Fallback: a null-prototype object, like the native version,
  // so keys such as "constructor" or "__proto__" are safe.
  const result = Object.create(null) as Partial<Record<K, T[]>>;
  let index = 0;
  for (const item of items) {
    const key = keyFn(item, index++);
    (result[key] ??= []).push(item);                  // logical assignment for lazy init
  }
  return result;
}

// Usage
type Ride = { id: string; status: 'requested' | 'active' | 'done' };
const rides: Ride[] = [
  { id: '1', status: 'active' },
  { id: '2', status: 'done' },
  { id: '3', status: 'active' },
];
const byStatus = groupBy(rides, (r) => r.status);
// { active: [ride 1, ride 3], done: [ride 2] }; requested is absent, hence Partial
```

Details worth saying: the return type is `Partial` because a key with no items is absent, which is also how the native method is typed. The null-prototype object matches the standard and avoids prototype pollution through keys like `__proto__`. Accepting any `Iterable` matches the standard and lets callers pass a `Set` or a generator.

## Recap

- ES modules are static, hoisted, evaluated once, and export live read-only bindings; CommonJS `require` is dynamic and copies values when destructured.
- Metro resolves (platform files, `react-native` field, package `exports` by default since 0.79), transforms with Babel (types, JSX, ESM to module factories) and serializes one bundle of numbered factories; release builds become Hermes bytecode.
- Babel's module transform keeps live bindings, but circular imports read `undefined` instead of throwing; Metro warns "Require cycle". Fix cycles by extracting shared code or inverting dependencies.
- Metro alone does not tree shake; Expo tree shaking is on by default since SDK 54, production and ESM only. Barrel files cost startup evaluation and create cycles.
- `import()` and `React.lazy` defer evaluation in native release builds; they do not split the download.
- `??` falls back only for `null`/`undefined`; `||` for every falsy value. Destructuring defaults apply only to `undefined`. `?.` short-circuits the whole rest of the chain.
- Spread is shallow. React compares by reference, so update state by copying the changed path (structural sharing). Use `toSorted`, `toReversed`, `toSpliced`, `with`; avoid `sort` on state.
- Babel transforms syntax, not built-ins: check the Hermes version for recent methods such as `Array.fromAsync`, align TypeScript's `lib` with the engine, and polyfill deliberately.
- Use `import type` and `verbatimModuleSyntax` so type-only imports never become runtime dependencies.
- `{count && <X />}` can render a bare `0`, which is an error in React Native outside `<Text>`; use a boolean condition.
