---
title: Values, Types & Coercion
summary: The seven primitives versus objects, references and copying, the four kinds of equality, how coercion really works, truthiness, NaN and floating-point precision, BigInt and safe IDs, and structuredClone in React Native 0.89.
level: core
tags: [javascript, types, coercion, equality, numbers, bigint, immutability, structuredclone]
checked: 2026-12-23
---

## Overview

JavaScript has a small, dynamic type system: seven **primitive** types and one **object** type, and the language converts between them silently in many places. Engineers who come from Swift or Dart are used to the compiler rejecting `1 + "2"`. JavaScript accepts it and returns `"12"`. TypeScript catches much of this at compile time, but TypeScript types are erased: at runtime, every React Native app is plain JavaScript running on Hermes, and data that comes from the network, storage or a native module has whatever type it actually has.

Interviewers use this topic in two ways. Screening rounds ask "what does `[] == ![]` print" to see whether you know the rules or memorised a meme. Senior rounds ask the questions that cause production bugs: why a 64-bit order ID from the backend changed its last digits, why a stray `0` triggered a text error on a screen, why a state update did not re-render, why a deep copy dropped every `Date`. A strong answer explains the mechanism (references, `ToPrimitive`, IEEE 754) and then the rule you apply on a team.

This topic covers values, references, equality, coercion, truthiness, numbers, `BigInt`, strings, immutability and copying. Scope and closures, prototypes and the event loop have their own topics in this section, and TypeScript's static types are covered in the TypeScript essentials topic.

## How it works under the hood

### Seven primitives and one object type

| Type | Example | `typeof` | Notes |
| --- | --- | --- | --- |
| `undefined` | `undefined` | `"undefined"` | The value of a declared variable that was never assigned, a missing property, a missing argument |
| `null` | `null` | `"object"` | An intentional "no value". The `typeof` result is a bug from 1995 kept for compatibility |
| `boolean` | `true` | `"boolean"` | |
| `number` | `42`, `3.14`, `NaN`, `Infinity` | `"number"` | Always a 64-bit IEEE 754 double. There is no separate integer type |
| `bigint` | `42n` | `"bigint"` | Arbitrary-precision integers. Supported by Hermes |
| `string` | `"hi"` | `"string"` | Immutable sequence of UTF-16 code units |
| `symbol` | `Symbol("id")` | `"symbol"` | Unique, used as non-colliding property keys and for protocols such as `Symbol.iterator` |
| object | `{}`, `[]`, functions, `Date`, `Map` | `"object"` or `"function"` | Everything that is not a primitive |

Primitives are **immutable values**. `"abc".toUpperCase()` returns a new string; there is no way to change the characters of an existing string. When you call a method on a primitive, the engine temporarily wraps it in a wrapper object (`String`, `Number`, `Boolean`), which is why `"abc".length` works. You should never create wrappers yourself: `new Boolean(false)` is an object, and every object is truthy.

Everything else is an **object**: a collection of properties with an identity. Arrays, functions, dates, maps, class instances and plain `{}` literals are all objects. Functions are objects that can be called, which is why `typeof` reports them separately.

### References: what "pass by value" means in JavaScript

Variables hold either a primitive value or a **reference** to an object. Assignment and argument passing always copy what the variable holds. For a primitive, that is the value. For an object, that is the reference, so both variables point at the same object. The usual name for this is "call by sharing".

```mermaid
flowchart LR
  A["const a = 1"] --> V1["1"]
  B["let b = a"] --> V2["1, an independent copy"]
  C["const user = object"] --> O["Object with name Ada"]
  D["const alias = user"] --> O
```

Mutating the object through `alias` is visible through `user`. Reassigning `alias` to a new object is not: it only changes what `alias` points at. Functions follow the same rule: a function can mutate an object you pass to it, but it cannot make your variable point somewhere else.

> [!NOTE]
> **Coming from Swift or Dart:** JavaScript has no value types besides primitives. There is no `struct` with copy semantics, so every array and object behaves like a Swift `class` instance or a Dart object: assigning it shares it. Swift's `Array` and `Dictionary` copy on assignment (with copy-on-write); a JavaScript array never does. This single difference explains most React state bugs that native engineers write in their first week: mutating an array in place and wondering why the screen did not update.

### Four kinds of equality

JavaScript has four equality algorithms, and each API uses one of them.

| Algorithm | Used by | `NaN` equals `NaN` | `+0` equals `-0` | Converts types |
| --- | --- | --- | --- | --- |
| Loose equality | `==`, `!=` | No | Yes | Yes |
| Strict equality | `===`, `!==`, `indexOf`, `switch` | No | Yes | No |
| SameValueZero | `includes`, `Map` and `Set` keys | Yes | Yes | No |
| SameValue | `Object.is`, React's state and dependency comparisons | Yes | No | No |

For objects, every algorithm compares **identity**: two objects are equal only if they are the same object. `{} === {}` is `false`, and there is no operator overloading, so you cannot make two `Point` objects compare equal with `===`. Structural comparison is something you write or import.

React compares state, props in `memo`, and hook dependency arrays with `Object.is`. That is why returning the same mutated array from a state update does nothing: `Object.is(oldArray, oldArray)` is `true`, so React bails out.

> [!NOTE]
> **Coming from Swift or Dart:** Swift's `==` calls your `Equatable` implementation and `===` checks class identity. Dart's `==` is an overridable operator and `identical()` checks identity. In JavaScript, `===` is always identity for objects and cannot be customised. Value equality for objects needs a function (`isEqual` from a library, or your own deep-equal), which is also why React needs immutable updates instead of comparing deeply.

### Loose equality, step by step

`==` is defined by an algorithm, not by intuition. The important steps:

1. Same type: compare like `===`.
2. `null == undefined` is `true`, and neither is loosely equal to anything else (`null == 0` is `false`).
3. Number and string: convert the string to a number.
4. A boolean on either side: convert the boolean to a number first (`true` to `1`, `false` to `0`).
5. An object and a primitive: convert the object with `ToPrimitive`, then compare again.
6. `BigInt` and number or string: compare mathematical values.

So `"0" == false` is `true` (false becomes `0`, `"0"` becomes `0`), and `[] == ![]` is `true`: `![]` is `false` because every object is truthy, `false` becomes `0`, `[]` becomes `""` through `ToPrimitive`, and `""` becomes `0`.

Relational operators (`<`, `>=`) use a different path. They convert both sides to primitives and then to numbers unless **both** are strings, in which case they compare strings code unit by code unit. That is why `null >= 0` is `true` while `null == 0` is `false`, and why `"10" < "9"` is `true`.

> [!TIP]
> The rule most teams adopt: always use `===`, enforced by ESLint's `eqeqeq` rule, with one optional exception, `value == null`, which checks for both `null` and `undefined`. Modern code usually writes `value === null || value === undefined` or relies on `??` instead.

### `ToPrimitive`: how objects become primitives

When an operator needs a primitive and gets an object, the engine runs `ToPrimitive` with a **hint**:

- `"number"` hint (arithmetic, relational comparisons): call `valueOf()`, and if that does not return a primitive, `toString()`.
- `"string"` hint (template literals, `String(x)`, property keys): call `toString()` first, then `valueOf()`.
- `"default"` hint (`+` and `==`): behaves like `"number"` for most objects, but `Date` treats it as `"string"`.

An object can take over completely with a `[Symbol.toPrimitive](hint)` method. For plain objects, `valueOf()` returns the object itself, so `toString()` runs and produces `"[object Object]"`. For arrays, `toString()` joins the elements with commas, so `[1, 2] + [3]` is `"1,23"` and `[] + []` is `""`.

### The `+` operator

`+` is both addition and string concatenation. After converting both operands to primitives, **if either is a string, it concatenates**; otherwise it converts both to numbers and adds. Every other arithmetic operator (`-`, `*`, `/`, `%`, `**`) always converts to numbers.

| Expression | Result | Why |
| --- | --- | --- |
| `1 + "2"` | `"12"` | One side is a string |
| `"3" - 1` | `2` | `-` is numeric only |
| `"1" + 2 - 1` | `11` | Left to right: `"12"`, then `12 - 1` |
| `true + 1` | `2` | `true` becomes `1` |
| `null + 1` | `1` | `null` becomes `0` |
| `undefined + 1` | `NaN` | `undefined` becomes `NaN` |
| `[] + {}` | `"[object Object]"` | Both become strings |
| `+"42"` | `42` | Unary plus converts to a number |

### Converting to a number

| Input | `Number(x)` | `parseInt(x, 10)` / `parseFloat(x)` |
| --- | --- | --- |
| `""` or `"   "` | `0` | `NaN` |
| `" 12 "` | `12` | `12` |
| `"12px"` | `NaN` | `12` (parses a prefix) |
| `null` | `0` | `NaN` |
| `undefined` | `NaN` | `NaN` |
| `[]` | `0` | `NaN` |
| `[5]` | `5` | `5` |
| `{}` | `NaN` | `NaN` |
| `true` | `1` | `NaN` |

`Number` is strict about the whole string and lenient about empty input. `parseInt` reads digits until it cannot, converts its argument to a string first (so `parseInt(0.0000005)` is `5`, because the string is `"5e-7"`), and takes a radix as its second argument. Always pass the radix.

### Truthiness

Every value converts to a boolean in `if`, `&&`, `||`, `!` and the ternary operator. The **falsy** values are a short, fixed list:

`false`, `0`, `-0`, `0n`, `""`, `null`, `undefined`, `NaN`

Everything else is truthy, including `"0"`, `"false"`, `[]`, `{}` and `new Boolean(false)`.

`&&` and `||` do not return booleans: they return one of their operands. `a || b` returns `a` if it is truthy, otherwise `b`. `a && b` returns `a` if it is falsy, otherwise `b`. `??` returns the right side only when the left is `null` or `undefined`, which is the operator you want for defaults where `0` or `""` are valid values.

In React Native this matters more than on the web. A conditional like `{count && <Badge />}` returns `0` when `count` is `0`, and React renders that number as text. In React Native, raw text is only allowed inside `<Text>`: on the New Architecture, development builds log the error "Text strings must be rendered within a `<Text>` component" and the zero is not drawn, while the old renderer and React Native Testing Library throw. (An empty string is different: React renders nothing for it.)

### Numbers: IEEE 754 doubles

Every `number` is a 64-bit double: 1 sign bit, 11 exponent bits, 52 fraction bits. Consequences you must know:

- **Decimal fractions are approximations.** `0.1 + 0.2` is `0.30000000000000004`. Never compare computed fractions with `===`; compare with a tolerance (`Math.abs(a - b) < Number.EPSILON * scale`) or avoid fractions entirely.
- **Integers are exact only up to 2^53 - 1** (`Number.MAX_SAFE_INTEGER`, 9007199254740991). Above that, not every integer is representable: `9007199254740993` silently becomes `9007199254740992`. `Number.isSafeInteger` tells you whether you are inside the safe range.
- **`NaN`** ("not a number") is the result of failed numeric operations. It is the only value not equal to itself. Use `Number.isNaN(x)`, not the global `isNaN(x)`, which converts its argument first (`isNaN("abc")` is `true`).
- **Two zeros.** `-0` exists: `Math.round(-0.4)` returns `-0`, `1 / -0` is `-Infinity`, and of the equality checks only `Object.is` tells them apart. It rarely matters, except in animation maths and when React compares state with `Object.is`.
- **Division by zero** returns `Infinity` or `NaN`, never throws.
- **Bitwise operators** convert to 32-bit signed integers, so `x | 0` truncates but gives wrong results from 2^31 up.

> [!NOTE]
> **Coming from Dart or Swift:** Dart on mobile has a real 64-bit `int` and a separate `double`; Swift has `Int`, `Int64`, `Double` and `Decimal`. JavaScript has one numeric type for both, so an ID that is a perfectly safe `Int64` in your Swift or Kotlin code can lose precision the moment `JSON.parse` turns it into a JavaScript number. Dart compiled to the web has exactly the same problem, for the same reason.

### BigInt

`BigInt` represents integers of any size: `2n ** 64n` is exact. Rules:

- You cannot mix `BigInt` and `number` in arithmetic: `1n + 1` throws a `TypeError`. Convert explicitly with `BigInt(x)` or `Number(x)`.
- `JSON.stringify` throws on a `BigInt` ("Do not know how to serialize a BigInt"), and `JSON.parse` never produces one.
- Division truncates: `7n / 2n` is `3n`.
- It is slower than `number`, so use it for correctness (IDs, cryptography, exact large counters), not for everyday maths.

The practical consequence for apps: **64-bit identifiers must travel as strings**. If the backend sends `{"id": 1234567890123456789}`, the value is already wrong after `JSON.parse` (it becomes `1234567890123456800`), and no later conversion can recover the lost digits.

### Strings are UTF-16

A JavaScript string is a sequence of 16-bit code units. Characters outside the Basic Multilingual Plane, including most emoji, take two code units (a surrogate pair):

- `"😀".length` is `2`.
- `[..."😀"].length` is `1`, because string iteration goes by code point.
- A family emoji or a flag is several code points joined into one visible **grapheme**. Counting what a user sees needs `Intl.Segmenter` where the engine provides it, or a library.

> [!NOTE]
> **Coming from Swift:** Swift's `String.count` counts grapheme clusters, so `"👨‍👩‍👧".count` is `1`. JavaScript's `length` counts UTF-16 code units, like `NSString.length` and Dart's `String.length`. When a product requirement says "max 280 characters", decide which unit you mean and make the client and server agree.

### Immutability and copying

`const` makes a **binding** constant, not a value: `const list = []; list.push(1)` is legal. To prevent mutation of the object itself, use `Object.freeze`, which is **shallow**: nested objects stay mutable. In strict mode (all ES modules), writing to a frozen property throws a `TypeError`; in sloppy mode it fails silently. An Expo app keeps its modules strict; the Babel preset of a bare React Native app leaves strict mode out, so there the write is silently ignored.

Copying options, from shallowest to deepest:

| Technique | Depth | Keeps `Date`, `Map`, `Set` | Keeps class prototype | Handles cycles | Notes |
| --- | --- | --- | --- | --- | --- |
| Spread `{ ...obj }`, `[...arr]` | One level | References are shared | No (own enumerable props only) | Not applicable | The everyday tool for immutable updates |
| `Object.assign({}, obj)` | One level | References shared | No | Not applicable | Invokes setters on the target |
| `JSON.parse(JSON.stringify(x))` | Deep | No: `Date` becomes a string, `Map` becomes `{}` | No | Throws | Drops `undefined` and functions; `NaN` and `Infinity` become `null`; throws on `BigInt` |
| `structuredClone(x)` | Deep | Yes | No: instances become plain objects | Yes | Global in React Native since 0.89; throws `DataCloneError` for functions |

`structuredClone` arrived as a global in React Native 0.89 together with `DOMException`, which is the type it throws (with the name `DataCloneError`) when it meets something it cannot clone, such as a function. It copies getters' current values as plain data, ignores symbol-keyed properties, and returns plain objects for class instances, so it is a data-copying tool, not an object-copying tool.

> [!SENIOR]
> In React code you rarely want a deep copy at all. Immutable updates copy only the path that changes ("structural sharing"): the new state shares every untouched subtree with the old one, which is both cheaper and what lets `memo` and selectors skip work for the parts that did not change. Deep-cloning the whole state on every update defeats memoisation, because every object becomes new. Reach for `structuredClone` when you need an independent snapshot (an undo stack, a draft that must not alias the original), not for state updates.

## Code examples

### References and immutable updates

```typescript
type Todo = { id: string; title: string; done: boolean };

const todos: Todo[] = [
  { id: 'a', title: 'Write spec', done: false },
  { id: 'b', title: 'Review PR', done: false },
];

// Wrong for React state: mutates the existing array and object in place.
// React compares with Object.is, sees the same array reference, and skips the re-render.
function toggleInPlace(list: Todo[], id: string): Todo[] {
  const todo = list.find((t) => t.id === id);
  if (todo) todo.done = !todo.done; // mutation is visible to every holder of this object
  return list; // same reference as before
}

// Right: copy the array, copy only the changed item, share the untouched ones.
function toggle(list: Todo[], id: string): Todo[] {
  return list.map((t) => (t.id === id ? { ...t, done: !t.done } : t));
}

const next = toggle(todos, 'a');
console.log(next === todos); // false: new array, React re-renders
console.log(next[1] === todos[1]); // true: unchanged item is shared, memo(Row) can skip it
```

### Safe defaults: `||` versus `??`

```typescript
type Settings = { volume?: number; nickname?: string };

function applyDefaults(s: Settings) {
  // Bug: a user who set volume to 0 gets 50, and an empty nickname becomes "Guest".
  const volumeWrong = s.volume || 50;

  // Correct: only null or undefined fall back to the default.
  const volume = s.volume ?? 50;
  const nickname = s.nickname ?? 'Guest';
  return { volume, nickname, volumeWrong };
}

console.log(applyDefaults({ volume: 0, nickname: '' }));
// { volume: 0, nickname: '', volumeWrong: 50 }
```

### Conditional rendering without stray numbers

```tsx
import { Text, View } from 'react-native';

type Props = { unreadCount: number };

export function InboxHeader({ unreadCount }: Props) {
  return (
    <View>
      {/* Bug when unreadCount is 0: React creates a raw text node inside View, which is an error. */}
      {/* {unreadCount && <Text>{unreadCount} unread</Text>} */}

      {/* Correct: the condition is a real boolean. */}
      {unreadCount > 0 && <Text>{unreadCount} unread</Text>}

      {/* Also fine: an explicit ternary with null. */}
      {unreadCount > 0 ? <Text>New messages</Text> : null}
    </View>
  );
}
```

### Keeping 64-bit IDs exact

```typescript
// The API contract: 64-bit IDs are strings in JSON. Enforce it at the boundary.
type OrderDto = { id: string; totalMinor: number; currency: string };

function parseOrder(json: string): OrderDto {
  const raw: unknown = JSON.parse(json);
  if (typeof raw !== 'object' || raw === null) throw new Error('Order must be an object');
  const { id, totalMinor, currency } = raw as Record<string, unknown>;

  // Reject numeric IDs: they may already have lost precision inside JSON.parse.
  if (typeof id !== 'string' || !/^\d+$/.test(id)) throw new Error('Order id must be a digit string');
  if (!Number.isSafeInteger(totalMinor)) throw new Error('totalMinor must be a safe integer');
  if (typeof currency !== 'string') throw new Error('currency must be a string');

  return { id, totalMinor: totalMinor as number, currency };
}

// When you need arithmetic on the ID (sharding, comparisons), convert explicitly.
const shard = Number(BigInt('1234567890123456789') % 16n); // exact: 5
```

### Money without floating-point errors

```typescript
// Store amounts as integers in minor units (cents, paisa). Never as 12.99.
type Money = { amountMinor: number; currency: 'USD' | 'PKR' | 'EUR' };

function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new Error('Currency mismatch');
  const amountMinor = a.amountMinor + b.amountMinor;
  if (!Number.isSafeInteger(amountMinor)) throw new Error('Amount overflow');
  return { amountMinor, currency: a.currency };
}

// Split a bill fairly: integer division plus distributing the remainder.
function split(total: Money, parts: number): Money[] {
  const base = Math.floor(total.amountMinor / parts);
  const remainder = total.amountMinor - base * parts; // 0 to parts - 1, also for a negative total (a refund)
  return Array.from({ length: parts }, (_, i) => ({
    amountMinor: base + (i < remainder ? 1 : 0), // first `remainder` people pay one extra unit
    currency: total.currency,
  }));
}

console.log(split({ amountMinor: 1000, currency: 'USD' }, 3).map((m) => m.amountMinor)); // [334, 333, 333]
```

### Copying with `structuredClone` (React Native 0.89+)

```typescript
type Draft = { title: string; tags: Set<string>; updatedAt: Date; meta: Map<string, number> };

const original: Draft = {
  title: 'Trip notes',
  tags: new Set(['travel']),
  updatedAt: new Date(),
  meta: new Map([['views', 3]]),
};

// Deep, cycle-safe copy that keeps Set, Map and Date intact.
const copy = structuredClone(original);
copy.tags.add('draft');
console.log(original.tags.has('draft')); // false: independent copy
console.log(copy.updatedAt instanceof Date); // true

// JSON round trip loses types: Date becomes a string, Set and Map become {}.
const lossy = JSON.parse(JSON.stringify(original));
console.log(typeof lossy.updatedAt); // "string"

// Functions cannot be cloned.
try {
  structuredClone({ onSave: () => {} });
} catch (e) {
  console.log((e as DOMException).name); // "DataCloneError"
}
```

### A precise type check helper

```typescript
// typeof is not enough: null is "object", arrays are "object".
function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t !== 'object') return t; // primitives and "function"
  // Object.prototype.toString gives "[object Date]", "[object Map]" and so on.
  return Object.prototype.toString.call(value).slice(8, -1).toLowerCase();
}

console.log(kindOf(null), kindOf([]), kindOf(new Date()), kindOf(new Map()), kindOf(1n));
// null array date map bigint
```

## Pitfalls and interview traps

> [!TRAP]
> "`typeof null` is `"null"`." It is `"object"`, a historical bug that can never be fixed. Check for null with `value === null`. Also, `typeof` on an undeclared identifier returns `"undefined"` instead of throwing, but `typeof` on a `let` variable in its temporal dead zone throws a `ReferenceError`.

> [!TRAP]
> "`const` makes an object immutable." It only stops reassignment of the variable. The object can still be mutated. `Object.freeze` prevents mutation, but only one level deep.

> [!TRAP]
> `{items.length && <List />}` in React Native. When the array is empty this renders `0` as raw text, which is an error because text must be inside `<Text>` (logged on the New Architecture, thrown by the old renderer and in component tests). Use `items.length > 0 &&` or a ternary with `null`.

> [!TRAP]
> `value || defaultValue` when `0`, `""` or `false` are valid values. A user who sets volume to `0` gets the default instead. Use `??`.

> [!TRAP]
> `[NaN].indexOf(NaN)` is `-1` but `[NaN].includes(NaN)` is `true`. They use different equality algorithms (strict versus SameValueZero). The same split explains why a `Set` deduplicates `NaN` and why `Map` treats `+0` and `-0` as the same key.

> [!TRAP]
> `["1", "2", "3"].map(parseInt)` returns `[1, NaN, NaN]`. `map` passes `(value, index)`, so `parseInt` receives the index as its radix: radix `0` means "guess" (base 10), radix `1` is invalid, and `"3"` is not a digit in base 2. Write `.map((s) => parseInt(s, 10))` or `.map(Number)`.

> [!WARNING]
> `[10, 9, 1].sort()` returns `[1, 10, 9]`. The default comparator converts elements to strings. Always pass a comparator for numbers, `(a, b) => a - b`, and prefer the non-mutating `toSorted` (covered in the modules and modern syntax topic) when sorting state.

> [!WARNING]
> Numeric IDs above 2^53 - 1 change value inside `JSON.parse` with no error. The bug shows up later as "order not found" or two items sharing an ID. Make string IDs part of the API contract and validate at the boundary.

> [!TRAP]
> `1.005.toFixed(2)` returns `"1.00"`, not `"1.01"`, because `1.005` is stored as slightly less than `1.005`. Rounding money in floating point is always wrong eventually; use integer minor units and format at the edge with `Intl.NumberFormat` or a money library.

## Interview questions

### Q1. What are the JavaScript types, and how is a primitive different from an object?

There are seven primitive types, `undefined`, `null`, `boolean`, `number`, `bigint`, `string` and `symbol`, and one object type that covers everything else: plain objects, arrays, functions, dates, maps and class instances.

Primitives are immutable values without identity. Two strings with the same characters are the same value, and string methods always return new strings. When you call a method on a primitive, the engine boxes it into a temporary wrapper object, which is why `"abc".length` works.

Objects are mutable and have identity. A variable never contains an object, only a reference to it, so assignment and argument passing share the object. That is the foundation of React's rendering model: React decides whether something changed by comparing references with `Object.is`, so if you mutate an object in place, the reference is the same and React treats it as unchanged.

### Q2. Is JavaScript pass by value or pass by reference?

Pass by value, always, but for objects the value being copied is a reference. People call this "call by sharing". Inside a function you can mutate the object the caller passed, and the caller sees the change, because both references point at one object. You cannot rebind the caller's variable: if you assign a new object to the parameter, only the local parameter changes.

The Swift comparison helps: it behaves like passing a class instance, never like passing a struct, and there is no `inout`. In a code review I look for functions that mutate their arguments, because in a React codebase that usually means a state object is being mutated behind React's back.

### Q3. What is the difference between `==`, `===` and `Object.is`?

`===` is strict equality: no type conversion, objects compared by identity. Its two oddities are that `NaN === NaN` is `false` and `+0 === -0` is `true`.

`==` is loose equality: if the types differ it converts them using a defined algorithm. `null` and `undefined` equal each other and nothing else, strings and booleans are converted to numbers, and objects are converted to primitives with `ToPrimitive`. The rules are learnable but surprising, so most teams ban `==` with the `eqeqeq` lint rule, sometimes allowing `x == null` as a shorthand for "null or undefined".

`Object.is` is SameValue: like `===` but `NaN` equals `NaN` and `+0` differs from `-0`. It matters because React uses it for state bail-outs, `memo` prop comparison and hook dependency arrays. For completeness, `includes`, `Map` and `Set` use SameValueZero, which treats `NaN` as equal to itself but `+0` and `-0` as the same.

### Q4. Why is `[] == ![]` true?

Evaluate the right side first: `![]` converts an object to a boolean, every object is truthy, so it is `false`. Now we have `[] == false`. When one side is a boolean, it becomes a number: `false` becomes `0`. Now `[] == 0`: an object compared with a primitive goes through `ToPrimitive`. An array's `valueOf` returns the array itself, which is not primitive, so `toString` runs and returns `""`. Now `"" == 0`: the string becomes a number, `""` becomes `0`, and `0 == 0` is `true`.

The point is not the trivia. It shows that `==` is a mechanical algorithm (boolean to number, object to primitive, string to number), and that is why I would never let it into a production codebase.

### Q5. What does this print?

```javascript
console.log(1 + '2', '3' - 1, '1' + 2 - 1, true + true, [] + {}, [1, 2] + [3]);
```

It prints `12 2 11 2 [object Object] 1,23`.

`+` concatenates if either operand is a string after conversion to a primitive, otherwise it adds numbers. `1 + "2"` is `"12"`. `-` is numeric only, so `"3" - 1` is `2`. Evaluation is left to right, so `"1" + 2` is `"12"` and then `"12" - 1` is `11`. `true + true` converts both to `1`, giving `2`. Arrays and plain objects become strings through `toString`: the empty array is `""` and the object is `"[object Object]"`, so the concatenation is `"[object Object]"`. `[1, 2]` becomes `"1,2"` and `[3]` becomes `"3"`, giving `"1,23"`.

### Q6. Explain `ToPrimitive` and how you can control it.

When an operator needs a primitive and gets an object, the engine calls `ToPrimitive` with a hint. With the `"number"` hint (arithmetic and comparisons) it tries `valueOf` and then `toString`; with the `"string"` hint (template literals, `String()`, property keys) it tries `toString` first. The `"default"` hint, used by `+` and `==`, behaves like `"number"` except for `Date`, which prefers strings.

You can take control with `[Symbol.toPrimitive](hint)`. For example, a `Money` class could return its minor units for `"number"` and a formatted string for `"string"`. In practice I avoid relying on implicit conversion of domain objects: explicit methods such as `toMinorUnits()` and `format()` are clearer and TypeScript can check them. The place it does show up is `Date`: `date2 - date1` works because `valueOf` returns milliseconds, which is a legitimate, common idiom.

### Q7. Which values are falsy? How do `&&`, `||` and `??` actually behave?

The falsy values are `false`, `0`, `-0`, `0n`, `""`, `null`, `undefined` and `NaN`. Everything else is truthy, including `"0"`, `"false"`, empty arrays and empty objects.

`&&` and `||` return one of their operands, not a boolean. `a || b` returns `a` if truthy, else `b`; `a && b` returns `a` if falsy, else `b`. `??` returns the right side only when the left is `null` or `undefined`.

That has two production consequences in React Native. First, `x || default` silently replaces valid zeros and empty strings, so for defaults I use `??`. Second, `{count && <Badge />}` returns `0` when the count is zero, and React Native reports an error because a raw string or number cannot be rendered outside `<Text>`: the old renderer threw, the New Architecture logs it in development and draws nothing, and component tests throw. So conditions in JSX should be real booleans: `count > 0 &&` or a ternary that returns `null`.

### Q8. Why does `0.1 + 0.2 !== 0.3`, and how do you handle money in a React Native app?

Every JavaScript number is an IEEE 754 64-bit double. `0.1`, `0.2` and `0.3` have no exact binary representation, so each is stored as the nearest representable double, and the rounding errors do not cancel: the sum is `0.30000000000000004`. This is not a JavaScript bug; Swift's `Double` and Dart's `double` do exactly the same thing. The difference is that JavaScript has no decimal type and no integer type apart from `BigInt` to fall back on.

For money I use integers in minor units (cents, paisa) end to end: the API sends `totalMinor: 1299` and a currency code, arithmetic is integer arithmetic, and formatting happens only at the edge with `Intl.NumberFormat` or a money library. For splitting bills I use integer division and distribute the remainder explicitly. If the domain needs real decimals, such as exchange rates or tax calculations with many decimal places, I either do the calculation on the server or use a decimal library, never raw floats. For comparisons of computed fractions elsewhere, such as animation progress, compare with a tolerance.

### Q9. What is `Number.MAX_SAFE_INTEGER` and why does it matter for mobile apps?

It is 2^53 - 1, or 9007199254740991, the largest integer `n` such that `n` and `n + 1` are both exactly representable as doubles. Above it, integers are spaced more than one apart, so values round to the nearest representable one.

It matters because backends commonly use 64-bit IDs: Snowflake-style IDs, database bigints, payment references. If the API sends them as JSON numbers, `JSON.parse` turns them into doubles and the last digits change, silently. The symptoms are horrible to debug: "order not found", two messages with the same ID, a deep link that opens the wrong item.

The fix is an API contract: 64-bit IDs are strings in JSON. I enforce it with validation at the API boundary (a zod schema or a hand-written parser that rejects numeric IDs), and when arithmetic is needed, such as hashing to a shard, I convert to `BigInt` explicitly. A Swift or Kotlin client would decode the same payload correctly into `Int64`, which is why this bug often appears only on the React Native client after a rewrite.

### Q10. What is `BigInt` and what are its limits?

`BigInt` is a primitive for arbitrary-precision integers, written with an `n` suffix (`10n`) or created with `BigInt("123")`. Arithmetic is exact at any size, and Hermes supports it.

Its limits are deliberate. You cannot mix it with `number` in arithmetic: `1n + 1` throws a `TypeError`, so conversions are explicit. Division truncates toward zero. `Math` functions do not accept it. `JSON.stringify` throws on it and `JSON.parse` never produces it, so for network payloads you still move the value as a string and convert at the edges. It is also slower than `number`, so I use it where correctness requires it (IDs, cryptographic values, exact counters past 2^53) rather than everywhere.

### Q11. `NaN`: what is it, and how do you test for it?

`NaN` is a special `number` value that represents the result of an invalid numeric operation, such as `Number("abc")`, `0 / 0` or `Math.sqrt(-1)`. Its `typeof` is `"number"`. It is the only value that is not equal to itself under `==` and `===`, which is actually the IEEE 754 rule, so Swift's `Double.nan == .nan` is `false` too.

Test with `Number.isNaN(x)`, which is true only for the actual `NaN` value. The global `isNaN(x)` converts its argument to a number first, so `isNaN("abc")` is `true`, which is rarely what you want. `Object.is(x, NaN)` also works. `NaN` propagates through arithmetic, so one bad input can turn a whole layout calculation into `NaN`; in React Native a `NaN` width or height is invalid in styles. Validating numbers at the boundary (`Number.isFinite`) is cheaper than debugging that.

### Q12. What is wrong with this code?

```typescript
function addTag(state: { tags: string[] }, tag: string) {
  state.tags.push(tag);
  return state;
}

// in a component
const [form, setForm] = useState({ tags: [] as string[] });
const onAdd = (tag: string) => setForm(addTag(form, tag));
```

`addTag` mutates the existing state object and returns the same reference. React compares the new state to the old with `Object.is`, sees the same object and bails out, so the screen may not update. Even when something else causes a re-render and the tag appears, the mutation has already corrupted the previous state snapshot: anything holding it, such as a memoised child, an undo history or a concurrent render, sees the change too.

The fix is an immutable update that creates new objects along the changed path: `setForm((f) => ({ ...f, tags: [...f.tags, tag] }))`. Using the updater function also avoids reading a stale `form` from the closure, which is the subject of the closures topic.

### Q13. How do you copy objects in JavaScript, and what does each technique lose?

Spread and `Object.assign` are shallow: they copy own enumerable properties one level deep, so nested objects are still shared. That is exactly what you want for immutable updates, because you copy only the path you change.

`JSON.parse(JSON.stringify(x))` is a deep copy that loses a lot: `Date` becomes a string, `Map` and `Set` become empty objects, `undefined` and functions disappear, `NaN` and `Infinity` become `null`, `BigInt` throws, cycles throw, and class instances become plain objects.

`structuredClone`, a global in React Native since 0.89, is the correct deep copy for data: it keeps `Date`, `Map`, `Set`, `RegExp`, typed arrays and cycles. It still returns plain objects for class instances, drops symbol keys, and throws a `DataCloneError` `DOMException` for functions. So I use spread for state updates and `structuredClone` when I need an independent snapshot, for example an undo stack or a form draft.

### Q14. Does `Object.freeze` make state safe?

It helps, but only partly. `Object.freeze` makes an object's existing properties read-only and prevents adding or removing properties, and in strict mode (which includes every ES module) a write throws a `TypeError`. But it is shallow: `Object.freeze({ user: { name: "A" } }).user.name = "B"` succeeds. A deep freeze has to recurse.

In practice the state library does it. Immer, which Redux Toolkit uses, deep-freezes the state it produces, in production too since version 8 unless you call `setAutoFreeze(false)`, so accidental mutations never take effect, and throw early in strict mode. Freezing large objects has a cost, and TypeScript's `readonly` and `ReadonlyArray` give compile-time protection for free, so my default is `readonly` types everywhere in state plus the freezing from the state library, not manual `Object.freeze` calls.

### Q15. Why is `"😀".length` 2? How does this affect a text input limit?

JavaScript strings are sequences of UTF-16 code units. Characters outside the Basic Multilingual Plane, including most emoji, are encoded as two code units, a surrogate pair, and `length` counts code units. Iterating with `for...of` or spreading goes by code point, so `[..."😀"].length` is `1`. What a user sees as one character can be several code points, such as a family emoji, a flag or a letter with combining accents; that unit is a grapheme cluster.

For a text limit this matters: `TextInput`'s `maxLength` and naive `slice` work on code units, so a limit can cut an emoji in half and leave a broken surrogate. The fix is to agree with the backend on the unit (bytes, code units, code points or graphemes), count graphemes with `Intl.Segmenter` where the engine supports it or a small library otherwise, and validate on the server too. Swift counts graphemes by default with `String.count`, so a Swift engineer's intuition is wrong here, while a Dart engineer's is right: Dart's `length` is code units too.

### Q16. What does `typeof` return for these values, and how do you check types reliably?

`typeof` returns `"undefined"`, `"boolean"`, `"number"`, `"bigint"`, `"string"`, `"symbol"`, `"function"` or `"object"`. The surprises: `typeof null` is `"object"`, `typeof []` is `"object"`, `typeof NaN` is `"number"`, and `typeof` of a class is `"function"` because classes are functions.

For reliable checks: `value === null` for null, `Array.isArray` for arrays, `Number.isFinite` for "a real number", `instanceof` for class instances created in the same JavaScript realm, and `Object.prototype.toString.call(value)` when you need the built-in tag (`"[object Date]"`). In TypeScript, these runtime checks are exactly what type guards are built from, which is the subject of the narrowing section in the TypeScript topics. For untrusted data, such as API responses, I validate with a schema library rather than scattered `typeof` checks, because a TypeScript type on `fetch().json()` is just a promise the compiler cannot verify.

### Q17. What is `Symbol` used for?

A symbol is a unique primitive: `Symbol("id") !== Symbol("id")`. It has two main uses. First, as property keys that cannot collide with string keys, which is how libraries attach metadata to objects without clashing with user properties; symbol-keyed properties are skipped by `Object.keys`, `JSON.stringify` and `for...in`. Second, the language's own protocols are defined with well-known symbols: `Symbol.iterator` makes an object iterable, `Symbol.asyncIterator` makes it work with `for await`, `Symbol.toPrimitive` controls conversion, and `Symbol.hasInstance` customises `instanceof`. `Symbol.for("key")` returns a shared symbol from a global registry when you need the same symbol across modules.

In app code I rarely create symbols; I meet them when implementing iterables (covered in the prototypes and objects topic) or reading library code.

### Q18. Senior: the Android team says a list of orders shows duplicates only on the React Native client. How do you investigate?

My first hypothesis, before reading any code, is precision loss on IDs. Duplicates that appear only on the JavaScript client, while the Kotlin and Swift clients are fine, are the classic signature of 64-bit numeric IDs being parsed into doubles: two IDs that differ only in their last digits round to the same double, so keyed lists and caches merge or duplicate them.

I would confirm by logging the raw response text next to the parsed value for an affected order and checking `Number.isSafeInteger(id)`. If confirmed, the fix has three parts. Short term, if the backend cannot change fast, parse that endpoint's IDs from the raw text into strings with a targeted parser. Medium term, change the API contract so all 64-bit IDs are strings, versioned so old clients keep working. Long term, add a schema validation layer at the API boundary that rejects numeric IDs, and a contract test in CI. I would also check the other side effects: list keys, cache keys in TanStack Query or Redux normalisation, and deep link routes built from those IDs.

### Q19. Senior: how do you keep data types correct across the network, storage and native module boundaries when TypeScript types are erased?

TypeScript only describes what the code believes; at runtime the data is whatever arrived. So I treat every boundary as untrusted: HTTP responses, WebSocket messages, MMKV or AsyncStorage reads, deep link parameters, push notification payloads and values returned from native modules.

At each boundary I parse rather than cast: a schema (zod, valibot, or validators produced from an OpenAPI document) turns `unknown` into a typed value or a typed error. That is where coercion decisions are made once and explicitly: string IDs stay strings, dates are parsed from ISO strings into `Date` or kept as strings by convention, numbers are checked with `Number.isFinite`. Storage needs versioned schemas and migrations, because an app update may read data written by an older version. For native modules, the TurboModule Codegen spec gives typed signatures, but I still validate anything that comes from the platform with optional fields, such as notification payloads.

The team-level payoff is that coercion bugs become impossible inside the app, because nothing untyped crosses the boundary, and validation errors are logged with context so we find contract drift before users do. The cost is a little bundle size and CPU for validation, which I measure on large payloads and sometimes skip for hot paths that are covered by contract tests instead.

### Q20. What does this print?

```javascript
const a = { n: 1 };
const b = a;
b.n = 2;
let c = b;
c = { n: 3 };
const list = [a, b, c];
console.log(a.n, b.n, c.n, list[0] === list[1], new Set(list).size);
```

It prints `2 2 3 true 2`.

`b` holds the same reference as `a`, so `b.n = 2` mutates the one shared object, and both read `2`. `c` first points at that object, but `c = { n: 3 }` rebinds only `c` to a new object; the shared object is untouched. The list contains the shared object twice and the new object once, so `list[0] === list[1]` is `true` and a `Set`, which compares objects by identity, has two entries.

## Problem solving

### Problem 1: Write `deepEqual`

Write `deepEqual(a, b)` for JSON-like data plus `Date`, `Map` and `Set`. It should treat `NaN` as equal to `NaN`, compare arrays by order, compare plain objects by keys regardless of order, and handle cycles without overflowing the stack.

#### Solution

```typescript
export function deepEqual(a: unknown, b: unknown, seen = new WeakMap<object, WeakSet<object>>()): boolean {
  // Same value or both NaN. Object.is also distinguishes +0 and -0; use === for numbers if that is unwanted.
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') return a === b; // treats +0 and -0 as equal
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;

  // Cycle guard: a pair we already started comparing counts as equal here. Keep every partner of `a`,
  // not just the last one: two cycles of different lengths would otherwise recurse forever.
  let partners = seen.get(a);
  if (partners?.has(b)) return true;
  if (!partners) seen.set(a, (partners = new WeakSet()));
  partners.add(b);

  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;

  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime()); // two invalid dates are equal

  if (Array.isArray(a)) {
    const arrB = b as unknown[];
    if (a.length !== arrB.length) return false;
    return a.every((item, i) => deepEqual(item, arrB[i], seen));
  }

  if (a instanceof Map) {
    const mapB = b as Map<unknown, unknown>;
    if (a.size !== mapB.size) return false;
    for (const [key, value] of a) {
      // Keys compared with SameValueZero (Map semantics); values compared deeply.
      if (!mapB.has(key) || !deepEqual(value, mapB.get(key), seen)) return false;
    }
    return true;
  }

  if (a instanceof Set) {
    const setB = b as Set<unknown>;
    if (a.size !== setB.size) return false;
    for (const value of a) if (!setB.has(value)) return false; // primitive members; deep sets are rare
    return true;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], seen),
  );
}

console.log(deepEqual({ x: [1, NaN], d: new Date(0) }, { d: new Date(0), x: [1, NaN] })); // true
```

What interviewers look for: the `Object.is` fast path, explicit handling of `null` (because `typeof null` is `"object"`), checking prototypes so an array never equals an object with the same keys, the cycle guard, and saying out loud which equality you chose for `NaN`, `-0`, `Map` keys and `Set` members. A follow-up is "why does React not do this for props?": because deep comparison costs time proportional to the data on every render, while reference comparison is constant time, so React relies on immutable updates instead.

### Problem 2: Predict the coercions

Predict each result, then explain the rule.

```javascript
console.log('b' + 'a' + +'a' + 'a');
console.log(null >= 0, null == 0, undefined == 0);
console.log('10' < '9', 10 < '9');
console.log([1, 2, 3] == '1,2,3', [0] == false, [] == '');
console.log(Number(''), Number('  '), parseInt(''), Number([1, 2]));
```

#### Solution

```text
baNaNa
true false false
true false
true true true
0 0 NaN NaN
```

- Unary `+'a'` converts `"a"` to a number, which is `NaN`, and then concatenation turns it into the text `"NaN"`: `"ba" + "NaN" + "a"`.
- Relational operators convert `null` to `0`, so `null >= 0` is `true`; loose equality has a special rule where `null` only equals `undefined`, so `null == 0` is `false`; `undefined == 0` is `false` for the same reason.
- Two strings compare lexicographically by UTF-16 code unit, and `"1"` sorts before `"9"`. With one number, both become numbers: `10 < 9` is `false`.
- Arrays convert to their comma-joined string: `"1,2,3"`, `"0"` and `""`. Then `"0" == false` becomes `0 == 0`, and `"" == ""` is direct.
- `Number` treats empty or whitespace-only strings as `0`, `parseInt` finds no digits and returns `NaN`, and `[1, 2]` becomes `"1,2"`, which is not a number.

### Problem 3: Parse an API payload safely

The backend returns `{"items":[{"id":9007199254740993,"price":"12.99","qty":"2"}]}`. You cannot change the API this sprint. Write a parser that keeps the ID exact and returns typed items with integer minor units.

#### Solution

```typescript
type Item = { id: string; priceMinor: number; qty: number };

// Quote every integer value of an "id" key in the raw text before JSON.parse sees it.
// Targeted on purpose: a general "quote every big number" regex could corrupt other fields.
function quoteIds(raw: string): string {
  return raw.replace(/"id"\s*:\s*(-?\d+)/g, '"id":"$1"');
}

function toMinorUnits(decimal: string): number {
  // Parse "12.99" as integers to avoid floating-point rounding: 12 * 100 + 99.
  // Assumes a currency with two decimals; JPY has none and KWD has three.
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(decimal.trim());
  if (!match) throw new Error(`Invalid price: ${decimal}`);
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const minor = whole * 100 + fraction;
  if (!Number.isSafeInteger(minor)) throw new Error('Price out of range');
  return minor;
}

export function parseItems(raw: string): Item[] {
  const data = JSON.parse(quoteIds(raw)) as { items?: unknown };
  if (!Array.isArray(data.items)) throw new Error('items must be an array');
  return data.items.map((entry, index) => {
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string') throw new Error(`items[${index}].id missing`);
    // Number('') and Number(null) are 0, so check the text before converting.
    const qty = /^\d+$/.test(String(e.qty)) ? Number(e.qty) : NaN;
    if (!Number.isSafeInteger(qty)) throw new Error(`items[${index}].qty invalid`);
    return { id: e.id, priceMinor: toMinorUnits(String(e.price)), qty };
  });
}

console.log(parseItems('{"items":[{"id":9007199254740993,"price":"12.99","qty":"2"}]}'));
// [{ id: "9007199254740993", priceMinor: 1299, qty: 2 }]
```

Say clearly that the regex is a stopgap with known limits (it touches every `"id"` key at any depth, not only the one you meant) and that the real fix is the API contract. A senior answer also adds a contract test so the stopgap is removed when the backend ships string IDs.

## Recap

- Seven primitives (`undefined`, `null`, `boolean`, `number`, `bigint`, `string`, `symbol`) and objects. Primitives are immutable values; objects have identity and are shared by reference.
- JavaScript passes everything by value, but an object's value is a reference. There are no Swift-style value types for collections.
- `===` compares objects by identity; React uses `Object.is` for state, `memo` and dependencies, so mutate-in-place updates are invisible to it.
- `==` is a conversion algorithm (null only equals undefined, booleans and strings to numbers, objects through `ToPrimitive`). Ban it with `eqeqeq`.
- `+` concatenates if either side is a string; every other arithmetic operator converts to numbers.
- Falsy: `false`, `0`, `-0`, `0n`, `""`, `null`, `undefined`, `NaN`. Use `??` for defaults and real booleans in JSX conditions, or React Native reports a text error on a stray `0`.
- Numbers are IEEE 754 doubles: fractions are approximate, integers are exact only up to 2^53 - 1. Money in integer minor units; 64-bit IDs as strings.
- `BigInt` is exact but cannot mix with `number` and cannot go through JSON.
- Strings are UTF-16 code units: emoji have length 2, graphemes need segmentation.
- Spread for immutable updates, `structuredClone` (global since React Native 0.89) for deep snapshots, never `JSON` round trips for data with dates or maps.
