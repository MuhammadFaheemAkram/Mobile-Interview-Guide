---
title: TypeScript Essentials
summary: What TypeScript checks and what it erases, structural typing versus Swift and Dart nominal types, inference and literal widening, unions and narrowing, interfaces versus type aliases, generics basics, strict mode, unknown versus any, never and exhaustiveness, and where the type system is deliberately unsound.
level: core
tags: [typescript, types, structural-typing, narrowing, generics, strict-mode, unknown, never]
---

## Overview

TypeScript is JavaScript plus a static type checker. You write type annotations, the checker verifies them, and then the types are **erased**: the code that runs on Hermes is plain JavaScript with no trace of them. Every serious React Native codebase is TypeScript; the React Native and Expo templates create TypeScript projects with `strict` enabled, and React Native's own public API is typed from source (the Strict TypeScript API, the default since 0.87).

For someone fluent in Swift or Dart, the syntax is quick to learn. The interview questions are about the **model**, which is different in three ways:

1. **Structural, not nominal.** A type is compatible with another if it has the right shape, whatever it is called or whether it declared a relationship.
2. **Types do not exist at runtime.** There is no `is` check against an interface, no reflection, no generic specialisation. Anything that comes from the network is unchecked until you validate it.
3. **Deliberately unsound in places.** The checker accepts some programs that can fail at runtime, for convenience and compatibility with JavaScript. Knowing where is a senior signal.

Interviewers ask about structural typing, `unknown` versus `any`, narrowing, `interface` versus `type`, what `never` is for, generics and strict flags, often through "why does this compile?" or "why is this an error?" snippets.

The TypeScript toolchain itself changed in 2026: **TypeScript 6.0** (March 2026) was the last compiler written in JavaScript and made `strict` the default; **TypeScript 7.0** (July 2026) is the native port written in Go, around ten times faster, with the same type-checking behaviour as 6.0. The examples here are valid TypeScript 5.x and later.

> [!NOTE]
> **Coming from Flutter or iOS:** Dart has sound null safety and Swift's type system is sound and nominal: if it compiles, a `String` is a `String` at runtime, and a type conforms to a protocol only if it says so. TypeScript is closer to a very good linter over JavaScript: types describe shapes, any object with the right shape fits, and the guarantees end where `any`, `as` casts or unvalidated JSON begin. A Swift `enum` with associated values becomes a **discriminated union** in TypeScript, Swift `Optional<T>` becomes `T | undefined` (or `T | null`), and Swift's `Never` is TypeScript's `never`.

## How it works under the hood

### Checking and erasing are separate jobs

```mermaid
flowchart LR
  A["Source .ts and .tsx"] --> B["tsc --noEmit: type check only"]
  A --> C["Babel in Metro: strip types, no checking"]
  C --> D["JavaScript bundle"]
  D --> E["Hermes bytecode on device"]
  B --> F["Errors in editor and CI"]
```

In a React Native app, **Metro never type-checks**. It runs Babel, which removes type annotations file by file and compiles JSX. A file with type errors still bundles and runs. Type checking happens in the editor (the TypeScript language service) and in CI with `tsc --noEmit`. A project without a type-check step in CI is relying on developers to notice red squiggles.

Babel compiling one file at a time also restricts which TypeScript features you can use. Features that need type information to emit code (re-exporting a type without `export type`, using a `const enum` that exists only in a `.d.ts` file) do not work reliably. The `isolatedModules` setting makes the checker reject them; TypeScript 5.8 added `erasableSyntaxOnly`, which goes further and rejects any syntax that is not pure annotation (enums, namespaces with values, constructor parameter properties), so code can be "type-stripped" by any tool.

Because types are erased:

- You cannot check `if (x instanceof User)` when `User` is an interface or type alias. There is nothing at runtime to check against.
- Generics have no runtime presence. `parse<User>(json)` does not validate anything; the generic argument is a promise you make to the compiler.
- Data from the network, storage or native modules is typed by assertion. To make it safe you validate it at runtime, usually with a schema library such as zod, and derive the static type from the schema.

### Structural typing

```typescript
interface Point { x: number; y: number }
class Vector { constructor(public x: number, public y: number, public z = 0) {} }

function length(p: Point) { return Math.hypot(p.x, p.y); }

length({ x: 3, y: 4 });        // OK: an object literal of the right shape
length(new Vector(3, 4));      // OK: Vector never mentions Point, but has x and y
```

Compatibility is decided by **members**, not names or declarations. A type `S` is assignable to `T` if `S` has at least all the members `T` requires, with compatible types. Extra members are fine. This matches how JavaScript actually works ("duck typing") and makes mocking and adapters easy: any object with the right methods is a valid fake.

| | TypeScript | Swift | Dart |
| --- | --- | --- | --- |
| Compatibility rule | Structural: same shape is compatible | Nominal: must declare conformance | Nominal: must `implements` or `extends` |
| Runtime type check of an interface | Impossible (erased) | `as?`, `is` work | `is` works |
| Two types with the same shape but different names | Interchangeable | Distinct | Distinct |
| Making identical shapes distinct | Branded types (a phantom property) | Automatic | Automatic, or extension types |

The flip side: two IDs that are both `string` (`UserId` and `OrderId` as aliases) are interchangeable, so passing an order ID where a user ID is expected compiles. The fix is a **branded type**, covered in the TypeScript Advanced Types for React topic.

### Excess property checks: a non-structural rule

```typescript
interface Options { timeoutMs?: number; retries?: number }
function request(url: string, options: Options) {}

request('/a', { timeoutMs: 100, retires: 3 });  // Error: 'retires' does not exist in type 'Options'

const opts = { timeoutMs: 100, retires: 3 };
request('/a', opts);                            // OK: not a fresh literal, so no excess check
```

When an **object literal** is passed directly where a type is expected, TypeScript reports properties the target does not know about, because they are almost always typos. The check applies only to fresh literals; once the object is in a variable, normal structural rules apply and the extra property is allowed. This catches the common bug of misspelled optional props.

### Inference and literal widening

TypeScript infers most types. Annotate function parameters, exported function return types and public APIs; let the rest be inferred.

```typescript
let mode = 'dark';          // string: a `let` can be reassigned, so it widens
const fixed = 'dark';       // 'dark': a const cannot change, so it keeps the literal type
const config = { mode: 'dark' };          // { mode: string }: object properties are mutable
const frozen = { mode: 'dark' } as const; // { readonly mode: 'dark' }
const sizes = ['s', 'm', 'l'] as const;   // readonly ['s', 'm', 'l']
type Size = (typeof sizes)[number];       // 's' | 'm' | 'l'
```

**Contextual typing** flows types from the expected position into an expression: in `items.map((item) => item.id)`, `item` gets its type from the array. In `onPress={(event) => ...}`, `event` is typed from the prop's declared type. That is why inline callbacks rarely need annotations.

### Unions, intersections and narrowing

A **union** `A | B` is a value that is one or the other. You can only use members common to both until you **narrow**. An **intersection** `A & B` has all members of both.

TypeScript tracks narrowing through control flow:

| Check | Narrows by |
| --- | --- |
| `typeof x === 'string'` | Primitive type |
| `x instanceof Date` | Class (needs a runtime class) |
| `'radius' in shape` | Property presence |
| `x === null`, `x !== undefined`, `if (x)` | Equality and truthiness |
| `shape.kind === 'circle'` | A literal discriminant property |
| `isUser(x)` where `isUser(x: unknown): x is User` | A user-defined **type predicate** |
| `assertIsUser(x)` where it is `asserts x is User` | An **assertion function**: narrows for the rest of the scope |
| `arr.filter((x) => x !== undefined)` | An **inferred type predicate** (TypeScript 5.5+) |

Narrowing is reset when you **assign** to the variable or property. It is not reset by a function call, even one that mutates the object, so a narrowed property can be out of date (one more deliberate hole). Inside a callback, a narrowed object property is wide again, while a `const`, or a parameter or `let` that is not reassigned later (TypeScript 5.4+), stays narrowed.

### `any`, `unknown`, `never` and `void`

```mermaid
flowchart TD
  U["unknown: top type, safe"] --> S["string, number, objects, unions ..."]
  S --> N["never: bottom type, no values"]
  A["any: opts out of checking in both directions"]
```

- **`unknown`** is the safe top type. Any value can be assigned to it, but you can do nothing with it until you narrow. It is the right type for JSON, `catch` variables and anything from outside.
- **`any`** turns checking off: it is assignable to and from everything (except to `never`), and any property access is allowed. It spreads: the result of operations on `any` is `any`. Use it only at carefully contained boundaries.
- **`never`** is the bottom type: no value has it. A function that always throws or loops returns `never`, an impossible branch has type `never`, and assigning a value to `never` is how you check exhaustiveness.
- **`void`** is the return type of a function whose result should be ignored. A function type returning `void` accepts functions that return something (so `arr.forEach(x => list.push(x))` is fine); a declared `function f(): void` cannot return a value.

### `interface` versus `type`

Both describe object shapes; most of the time either works.

| | `interface` | `type` alias |
| --- | --- | --- |
| Object shapes | Yes | Yes |
| Unions, tuples, primitives, mapped and conditional types | No | Yes |
| Extending | `extends`, checked for conflicts | `&` intersection, conflicts become `never` silently |
| Declaration merging | Yes: two declarations with the same name merge | No: duplicate name is an error |
| Module augmentation of a library type | Yes | No |
| Error messages and checker performance | Names shown; `extends` relationships are cached | Large intersections are recomputed and can show expanded |

Practical guidance: use `type` for unions, function types, mapped types and props when that is the team convention; use `interface` for object contracts that others extend, and wherever you must augment a declaration (for example React Navigation's global `RootParamList`). Consistency matters more than the choice.

### Generics basics

```typescript
// T is inferred from the argument; the return type follows it.
function first<T>(items: readonly T[]): T | undefined {
  return items[0];
}
const n = first([1, 2, 3]);          // number | undefined

// A constraint: T must have an `id`.
function indexById<T extends { id: string }>(items: readonly T[]): Record<string, T> {
  return Object.fromEntries(items.map((item) => [item.id, item]));
}

// keyof and indexed access: the key must exist, and the result has the right type.
function pluck<T, K extends keyof T>(items: readonly T[], key: K): T[K][] {
  return items.map((item) => item[key]);
}
```

Generics in TypeScript are checked and then erased: one JavaScript function serves every `T`. There is no specialisation as in Swift, and no reified type arguments as in Dart, so you cannot write `if (T is string)` inside a generic function. Advanced generics (conditional and mapped types, `infer`, generic React components) are in the TypeScript Advanced Types for React topic.

### Strict mode and the flags that matter

`"strict": true` turns on a family of checks (and is the default from TypeScript 6.0):

| Flag (part of `strict`) | Catches |
| --- | --- |
| `strictNullChecks` | `null` and `undefined` are separate types; you must handle them |
| `noImplicitAny` | Parameters and values whose type would silently be `any` |
| `strictFunctionTypes` | Unsafe callback parameter types (contravariance for function-typed properties) |
| `strictBindCallApply` | Wrong arguments to `bind`, `call`, `apply` |
| `strictPropertyInitialization` | Class fields not initialised in the constructor |
| `useUnknownInCatchVariables` | `catch (e)` gives `e: unknown`, not `any` |
| `noImplicitThis`, `alwaysStrict` | Untyped `this`; emits `"use strict"` |

Not part of `strict` but worth enabling in a mature codebase: `noUncheckedIndexedAccess` (indexing an array or record gives `T | undefined`), `exactOptionalPropertyTypes` (an optional property cannot be explicitly set to `undefined` unless allowed), `noImplicitOverride` and `noFallthroughCasesInSwitch`.

### Where TypeScript is unsound on purpose

- **`any`** and **type assertions** (`as`, `!`) override the checker.
- **Index access** without `noUncheckedIndexedAccess`: `arr[10]` is typed `T` even when it is `undefined`.
- **Method parameter bivariance**: parameters of methods declared with method syntax (`handle(x: T): void`) are checked bivariantly even under `strictFunctionTypes`, which only applies to properties declared with function type syntax (`handle: (x: T) => void`).
- **Array covariance**: a `Dog[]` is assignable to `Animal[]`, and then you can push a `Cat` into it.
- **Unvalidated external data**: `await res.json() as User` is a promise, not a check.

The design goal is productivity with JavaScript idioms, not proof. A senior engineer knows these holes and closes the ones that matter with flags, lint rules and runtime validation at boundaries.

## Code examples

### A typed component and its props

```tsx
import { Pressable, StyleSheet, Text, type PressableProps } from 'react-native';

type ButtonVariant = 'primary' | 'secondary' | 'danger';

// Props: an explicit type, extending the platform props we forward.
type ButtonProps = Omit<PressableProps, 'children' | 'style'> & {
  title: string;
  variant?: ButtonVariant;          // optional: defaults below
  loading?: boolean;
};

export function Button({ title, variant = 'primary', loading = false, disabled, ...rest }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || loading}
      style={({ pressed }) => [styles.base, styles[variant], pressed && styles.pressed]}
      {...rest}                     // everything else is a valid PressableProps prop
    >
      <Text style={styles.label}>{loading ? 'Please wait' : title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { paddingVertical: 12, paddingHorizontal: 16, borderRadius: 8, alignItems: 'center' },
  primary: { backgroundColor: '#1f6feb' },
  secondary: { backgroundColor: '#e6e8eb' },
  danger: { backgroundColor: '#d1242f' },
  pressed: { opacity: 0.8 },
  label: { color: '#ffffff', fontWeight: '600' },
});

// <Button title="Pay" variant="primery" />
// Error: Type '"primery"' is not assignable to type 'ButtonVariant | undefined'.
```

The literal union catches typos at compile time with no runtime cost, which is the most common everyday win of TypeScript in React Native.

### Narrowing an API response safely

```typescript
type User = { id: string; name: string; email?: string };

// A type predicate: the checker trusts our runtime check.
function isUser(value: unknown): value is User {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    (v.email === undefined || typeof v.email === 'string')
  );
}

export async function fetchUser(id: string): Promise<User> {
  const res = await fetch(`https://api.example.com/users/${id}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: unknown = await res.json();     // unknown, not any: forces a check
  if (!isUser(data)) throw new Error('Unexpected user payload');
  return data;                                // narrowed to User
}
```

Hand-written predicates are fine for small shapes. For real APIs, a schema library derives the type from the validator, so the two cannot drift:

```typescript
import { z } from 'zod';

const UserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.email().optional(),       // Zod 4 syntax
});
export type ApiUser = z.infer<typeof UserSchema>;   // the static type comes from the schema

export function parseUser(data: unknown): ApiUser {
  return UserSchema.parse(data);                    // throws with a precise message if invalid
}
```

### Handling errors with `unknown`

```typescript
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;     // narrowed to Error
  if (typeof error === 'string') return error;
  return 'Something went wrong';
}

async function save() {
  try {
    await api.save();
  } catch (error) {
    // Under strict (useUnknownInCatchVariables), `error` is unknown here.
    // JavaScript can throw anything: strings, objects, undefined.
    showToast(messageOf(error));
  }
}

declare const api: { save(): Promise<void> };
declare function showToast(message: string): void;
```

### Exhaustiveness with `never`

```typescript
type RideStatus = 'requested' | 'accepted' | 'arrived' | 'inProgress' | 'completed' | 'cancelled';

function assertNever(value: never): never {
  throw new Error(`Unhandled value: ${JSON.stringify(value)}`);
}

export function statusLabel(status: RideStatus): string {
  switch (status) {
    case 'requested': return 'Finding a driver';
    case 'accepted': return 'Driver on the way';
    case 'arrived': return 'Driver has arrived';
    case 'inProgress': return 'On trip';
    case 'completed': return 'Trip complete';
    case 'cancelled': return 'Cancelled';
    default:
      // If someone adds 'scheduled' to RideStatus, `status` here is 'scheduled',
      // which is not assignable to never: a compile error points at this switch.
      return assertNever(status);
  }
}
```

This is the TypeScript equivalent of Swift's exhaustive `switch` over an enum, except you opt in with the `never` check. The runtime throw also protects against values that bypass the types, such as a new status sent by a newer backend.

### Enums versus literal unions

```typescript
// A numeric enum generates a runtime object with reverse mapping.
enum Direction { Up, Down }          // Direction[0] === 'Up'
// A const enum is inlined by tsc, but Babel compiles it like a normal enum, so the
// benefit is lost, and one that exists only in a .d.ts file has no runtime object.

// Preferred in React Native codebases: a union, or an `as const` object when you
// also need the values at runtime (to iterate, or to show in a picker).
export const PaymentMethod = {
  Card: 'card',
  Wallet: 'wallet',
  Cash: 'cash',
} as const;
export type PaymentMethod = (typeof PaymentMethod)[keyof typeof PaymentMethod]; // 'card' | 'wallet' | 'cash'

function fee(method: PaymentMethod) {
  return method === PaymentMethod.Cash ? 0 : 30;
}
fee('wallet');               // OK: plain strings work, unlike string enums
```

String literal unions are erased completely, work with JSON directly and need no import to use. The `as const` object gives named constants and a value list when needed. Enums are not wrong, but they are one of the few TypeScript features that emit code, which is why `erasableSyntaxOnly` rejects them.

### A minimal strict `tsconfig.json` for a React Native app

```json
{
  "extends": "@react-native/typescript-config",
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true
  },
  "include": ["src", "index.js", "App.tsx"]
}
```

Expo projects extend `expo/tsconfig.base` instead. Path aliases, project references and monorepo configuration are covered in the Project Setup, Monorepos & Tooling topic.

## Pitfalls and interview traps

> [!TRAP]
> "TypeScript validates my API responses." It does not. `const user = (await res.json()) as User` compiles and proves nothing. Types are erased; a missing field from the server becomes `undefined` at runtime, and the crash happens far away, in a component. Validate at the boundary and type the raw value as `unknown`.

> [!TRAP]
> "The app has type errors but it runs, so the build must be broken." Metro uses Babel, which strips types without checking. Type errors never block a bundle. Run `tsc --noEmit` (or the TypeScript 7 native `tsc`) in CI as a required check.

> [!TRAP]
> Using `any` to silence an error. `any` disables checking for that value and everything derived from it, so one `any` in a utility can quietly untype a whole feature. Use `unknown` and narrow, or a precise type assertion at one well-documented boundary. Lint with `@typescript-eslint/no-explicit-any` and the `no-unsafe-*` family.

> [!TRAP]
> "Two interfaces with different names are different types." Not in TypeScript. If `UserId` and `OrderId` are both `string`, or two interfaces have the same members, they are interchangeable. Make them distinct with branded types when mixing them up would be a real bug.

> [!TRAP]
> The non-null assertion `user!.name` is a cast, not a check. If `user` is undefined at runtime, it still throws. Prefer narrowing (`if (!user) return`) or optional chaining with a meaningful fallback.

> [!WARNING]
> `arr[i]` is typed as the element type even past the end of the array unless `noUncheckedIndexedAccess` is on. The same goes for `record[key]` on a `Record<string, T>`. In code that indexes by user or server data, turn the flag on: it forces you to handle `undefined`.

> [!TRAP]
> Method syntax is bivariant. With `interface Handler { handle(e: MouseEvent): void }`, a function that accepts only a narrower event type is accepted, even under `strict`. Declaring it as a property, `handle: (e: MouseEvent) => void`, gets the stricter contravariant check. Libraries choose this deliberately; in your own callback types, prefer the property form.

## Interview questions

### Q1. What does TypeScript actually do at build time and at runtime in a React Native app?

At build time there are two separate things. Metro uses Babel to strip type annotations from each file and compile JSX; Babel does no type checking, so a file with type errors still bundles. Type checking is done by the TypeScript compiler, in the editor through the language service and in CI with `tsc --noEmit`.

At runtime TypeScript does nothing: types are erased. The code on Hermes is plain JavaScript. So there is no runtime type information: no checking an object against an interface, no reified generics, and nothing validates JSON from the server.

The consequences I design around: CI must run the type checker, because the build will not; any value from outside the app (network, storage, native modules, deep links) is typed as `unknown` and validated at the boundary; and I avoid TypeScript features that need cross-file type information to emit code, like a `const enum` from a library's `.d.ts` file, because Babel compiles files in isolation. `isolatedModules`, `verbatimModuleSyntax` or `erasableSyntaxOnly` enforce that.

### Q2. What is structural typing? How does it differ from Swift and Dart?

In TypeScript, compatibility is decided by shape. A value is assignable to a type if it has all the members the type requires with compatible types; extra members are allowed. Names and declared relationships do not matter: a class that never mentions an interface still satisfies it if it has the right members.

Swift and Dart are nominal. A Swift type conforms to a protocol only if it declares the conformance, and a Dart class must `implements` or `extends`. Two Swift structs with identical fields are distinct types.

Structural typing suits JavaScript, where objects are created ad hoc as literals and passed around, and it makes test doubles trivial: any object with the right methods is a valid mock. The cost is that identically shaped concepts are interchangeable: a `UserId` string alias and an `OrderId` string alias are the same type. When that matters, I use branded types: intersect with a phantom property so the checker treats them as distinct, with zero runtime cost.

### Q3. Why does this object literal fail to compile, but the same object in a variable compiles?

```typescript
interface Options { timeoutMs?: number }
function request(options: Options) {}
request({ timeoutMs: 100, retries: 3 });   // error
const o = { timeoutMs: 100, retries: 3 };
request(o);                                // OK
```

That is the excess property check. When a fresh object literal is passed directly where a type is expected, TypeScript reports properties the target does not declare, because in practice they are almost always typos, like a misspelled optional prop that would otherwise be silently ignored.

Once the object is stored in a variable, it is no longer "fresh", and ordinary structural assignability applies: `o` has everything `Options` requires, so extra properties are allowed. It is a pragmatic, non-structural rule layered on top of a structural system. A practical consequence: spreading props through intermediate variables can hide typos, which is one reason to type component props precisely and pass literals directly.

### Q4. What is the difference between `any` and `unknown`?

Both accept any value. The difference is what you can do afterwards.

`any` switches the checker off for that value in both directions: you can call it, access any property, and assign it to any type. It is contagious, because operations on `any` produce `any`, so one `any` can untype a large part of the code without anyone noticing.

`unknown` is the type-safe top type. You can assign anything to it, but you cannot use it, not even read a property, until you narrow it with `typeof`, `instanceof`, `in`, a type predicate or a schema validator. It forces you to write the checks that the runtime situation actually requires.

So `unknown` is the right type for anything external: `res.json()`, `JSON.parse`, values from storage, `catch` variables (which strict mode already types as `unknown`) and native module results you do not fully trust. `any` is for a contained, documented escape hatch, ideally with a lint rule that flags each one.

### Q5. What is `never` and when do you use it?

`never` is the bottom type: the type with no values. It is assignable to every type, and nothing (except `never`) is assignable to it.

It appears in three places. As the return type of functions that never return normally, because they always throw or loop forever. As the type of impossible branches: after narrowing away every member of a union, the remaining type is `never`. And in type-level programming, where conditional types use `never` to remove members from a union (`Exclude` works that way).

The everyday use is **exhaustiveness checking**: in the `default` of a `switch` over a union, pass the value to `assertNever(value: never)`. If someone adds a new member to the union, the value in `default` is no longer `never`, and the compiler flags every switch that needs updating. It is the equivalent of Swift's exhaustive `switch`, made opt-in. I also throw at runtime there, because a newer backend may send a value the types do not know about.

### Q6. Explain narrowing. Which constructs narrow a union?

A union type like `string | number` or `Success | Failure` only lets you use members that every variant has. Narrowing is the checker following your control flow and refining the type in each branch.

The constructs: `typeof` for primitives; `instanceof` for classes (it needs a runtime class, so not interfaces); `in` for property presence; equality and truthiness checks, including against `null` and `undefined`; checks on a **discriminant** property with literal types, such as `if (state.status === 'error')`; user-defined type predicates (`function isUser(x: unknown): x is User`); and assertion functions (`asserts x is User`) that narrow for the rest of the scope. Since TypeScript 5.5, simple filter callbacks like `x => x !== undefined` infer a type predicate automatically, so `array.filter` narrows the result.

Narrowing has limits. A narrowed object property does not stay narrowed inside a callback, because the value might have changed by the time it runs; neither does a variable that is reassigned later. And a function call does not reset it, so if that call mutates the object, the narrowed type is wrong. When a narrowed value is used in a closure, I copy it into a `const` first.

### Q7. `interface` or `type`? What are the real differences?

Both can describe object shapes, and for props either is fine. The real differences:

`type` can express things `interface` cannot: unions, tuples, primitives, function types, mapped and conditional types. `interface` supports declaration merging and module augmentation: two declarations with the same name merge, which is how you extend a library's types, such as adding your param list to React Navigation's global `RootParamList`, or adding fields to a theme type.

Extension behaves differently: `interface B extends A` checks compatibility and reports conflicting members, while `type B = A & {...}` silently produces `never` for conflicting property types. And for large codebases, interfaces that extend are cached by the checker and show by name in errors, while big intersections can be slower and print expanded.

My rule: use `type` for unions and computed types, `interface` for extensible object contracts and anything that must be augmented, and keep one convention for props across the codebase so reviews do not argue about it.

### Q8. What does `strict` enable, and which additional flags do you turn on?

`strict` is a bundle: `strictNullChecks`, `noImplicitAny`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `useUnknownInCatchVariables`, `noImplicitThis` and `alwaysStrict`. From TypeScript 6.0 it is the default, and the React Native and Expo templates enable it.

The most important is `strictNullChecks`: without it, `null` and `undefined` are assignable to everything and the type system cannot catch the most common crash in a mobile app.

Beyond strict, I enable `noUncheckedIndexedAccess`, which types `arr[i]` and `record[key]` as possibly undefined, catching real bugs with server-driven data; `noImplicitOverride`; `noFallthroughCasesInSwitch`; and `verbatimModuleSyntax` to keep type imports explicit for Babel. `exactOptionalPropertyTypes` is valuable but noisy with third-party types, so I adopt it only in new packages. On an existing codebase I turn flags on per package or with a baseline of suppressed errors, then burn down the list, rather than one giant pull request.

### Q9. Why does this compile, and what happens at runtime?

```typescript
const scores: number[] = [10, 20, 30];
const fourth = scores[3];
console.log(fourth.toFixed(1));
```

It compiles because, without `noUncheckedIndexedAccess`, indexing a `number[]` is typed as `number`, whatever the index. At runtime `scores[3]` is `undefined`, so `fourth.toFixed` throws `TypeError: Cannot read property 'toFixed' of undefined`.

This is one of TypeScript's deliberate unsound spots: checking every index access would be noisy in loops where the index is known to be valid. Turning on `noUncheckedIndexedAccess` makes `fourth` `number | undefined`, which forces a check. Alternatively, use `scores.at(3)`, which is typed as possibly undefined. The same applies to `Record<string, T>` lookups by keys from the server.

### Q10. How do generics in TypeScript differ from generics in Swift?

Conceptually they are the same: parameterise a function or type over types, with constraints (`T extends { id: string }` in TypeScript, `T: Identifiable` in Swift) and inference from arguments.

The implementation differs completely. Swift keeps generic type information at runtime: the compiler specialises generic code for concrete types when it can, and otherwise passes type metadata and witness tables, so inside a generic function you can ask about `T`, and `as?` works. TypeScript erases generics: one JavaScript function serves all `T`, and inside it there is no `T` to inspect. `parse<User>(json)` is purely an annotation; it validates nothing.

Constraints are structural in TypeScript: `T extends { id: string }` accepts anything with a string `id`, without a declared conformance. And TypeScript's type-level features go further than Swift's in some directions (conditional types, mapped types, template literal types), because the type system is a compile-time language of its own, covered in the TypeScript Advanced Types for React topic.

### Q11. What is literal type widening? What does `as const` do?

When TypeScript infers the type of a value that could change, it widens literal types to their general type. `let mode = 'dark'` is `string`, because you could assign another string. `const mode = 'dark'` keeps the literal type `'dark'`. Object properties are mutable, so `{ mode: 'dark' }` infers `{ mode: string }`.

`as const` tells the checker the value is fixed: every literal keeps its literal type, objects become `readonly`, and arrays become `readonly` tuples. So `['s', 'm', 'l'] as const` is `readonly ['s', 'm', 'l']`, and `(typeof sizes)[number]` derives the union `'s' | 'm' | 'l'` from the runtime array, one source of truth for values and type.

A common symptom of widening is an error like "Type 'string' is not assignable to type '"primary" | "secondary"'" when passing a config object to a component. The fixes are `as const`, annotating the object with its type, or `satisfies` to check the shape while keeping literal types, covered in the TypeScript Advanced Types for React topic.

### Q12. Should you use enums in a React Native TypeScript codebase?

They work, but I default to string literal unions, plus an `as const` object when I need the values at runtime.

The reasons: enums are one of the few TypeScript features that generate JavaScript, so they are not pure type annotations (TypeScript 5.8's `erasableSyntaxOnly` rejects them, which matters if you want any tool to be able to strip types). Numeric enums are not type-safe in older TypeScript versions and generate reverse mappings that surprise people. `const enum` is inlined by `tsc`, but Babel compiles it like a normal enum, so in a Metro project it brings no benefit, and one that exists only in a `.d.ts` file does not work at all. String enums are nominal, so a plain `'card'` from JSON is not assignable to `PaymentMethod.Card`, which adds conversions at every API boundary.

Literal unions are erased completely, work directly with JSON and switch statements, and give exhaustiveness checks with `never`. The `as const` object pattern gives named constants and an iterable list of values with one source of truth.

### Q13. What is wrong with this code, and how do you fix it?

```typescript
type Product = { id: string; price: number };

async function loadProducts(): Promise<Product[]> {
  const res = await fetch('https://api.example.com/products');
  return res.json();
}

async function cartTotal() {
  return (await loadProducts()).reduce((sum, p) => sum + p.price, 0);
}
```

It compiles, but nothing checks the data. `res.json()` returns `Promise<any>`, and returning `any` from a function declared to return `Promise<Product[]>` satisfies the checker silently. If the backend sends `price` as a string ("12.50"), `sum + p.price` concatenates strings and the total becomes "012.50...", with no error anywhere. It also ignores HTTP errors, because `fetch` does not reject on 4xx and 5xx.

The fix is to treat the body as `unknown` and validate it at the boundary, checking the status first:

```typescript
import { z } from 'zod';

const ProductSchema = z.object({ id: z.string(), price: z.number() });
type Product = z.infer<typeof ProductSchema>;

async function loadProducts(): Promise<Product[]> {
  const res = await fetch('https://api.example.com/products');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body: unknown = await res.json();
  return z.array(ProductSchema).parse(body);   // throws with a precise path on bad data
}
```

At scale I generate these schemas or types from the OpenAPI contract, and I decide per endpoint whether invalid data fails the request or is dropped item by item with a logged event.

### Q14. What are type predicates and assertion functions? What is the risk?

A type predicate is a function returning `value is T`. When it returns true, the checker narrows the argument to `T` in that branch: `if (isUser(x)) { x.name }`. An assertion function is declared `asserts value is T`; it returns normally only if the value is a `T` and throws otherwise, and it narrows for the rest of the scope, like `assert` with types.

The risk is that the checker trusts you completely. If `isUser` checks only `id` but claims `x is User`, every caller now believes `name` exists. A wrong predicate is as unsafe as an `as` cast, but harder to spot, because it looks like a check. So I keep predicates small and tested, or derive them from a schema library so the runtime check and the type come from one definition. TypeScript 5.5's inferred predicates help for simple cases, such as `filter((x) => x != null)`, without writing the signature by hand.

### Q15. What is a type assertion, and how is it different from a type annotation?

An annotation, `const user: User = value`, asks the checker to verify that `value` is a `User`; it errors if not. An assertion, `value as User`, tells the checker to treat the value as a `User` without verifying it. The checker only refuses assertions between types that do not overlap at all, and even that can be forced with `as unknown as User`.

The non-null assertion `x!` is a narrower assertion: "this is not null or undefined". Both are erased and do nothing at runtime.

Legitimate uses exist: test fixtures, narrowing that the checker cannot follow, or interop with untyped code. But each assertion is a place where the program can be wrong without the compiler knowing. In code review I ask for a comment explaining why it is safe, and I prefer `satisfies` when the goal is checking a literal against a type while keeping its precise type.

### Q16. What is `void` and why does `forEach((x) => list.push(x))` compile when `push` returns a number?

`void` as a return type means "the caller will ignore the result". For function **types**, TypeScript allows a function that returns something to be used where a `void`-returning function is expected. `forEach` expects `(value: T) => void`, and `list.push(x)` returns a number, but since `forEach` ignores it, that is safe, and it keeps common callback idioms working.

For a function **declaration** with an explicit `void` return type, returning a value is an error, because there the annotation states intent. The subtle trap is the reverse direction: a `() => void` callback might actually return a promise, which the caller ignores. That is how un-awaited async functions slip into `onPress` handlers. `@typescript-eslint/no-misused-promises` catches exactly that.

### Q17. Show where TypeScript is unsound, and how you would protect a codebase from it.

The main holes: `any` and type assertions bypass checking; indexing returns the element type even out of bounds unless `noUncheckedIndexedAccess` is on; method parameters are bivariant even under `strictFunctionTypes`; arrays are covariant, so a `Dog[]` passed as `Animal[]` can have a `Cat` pushed into it; and external data typed by assertion is never verified.

```typescript
class Animal { name = 'animal'; }
class Dog extends Animal { bark() {} }
class Cat extends Animal { meow() {} }

const dogs: Dog[] = [new Dog()];
const animals: Animal[] = dogs;     // allowed: arrays are covariant
animals.push(new Cat());            // allowed
dogs[1].bark();                     // compiles, throws at runtime
```

Protection is layered. Compiler flags: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`. Lint: typescript-eslint's `no-explicit-any`, the `no-unsafe-*` rules and `no-non-null-assertion`. Design: `readonly` arrays in function parameters (a `readonly Animal[]` cannot be pushed to, which closes the covariance hole), callback types declared as properties rather than methods, and runtime validation at every boundary with schemas. And culture: assertions need a comment in review. The aim is not soundness, which TypeScript does not offer, but knowing where the trust boundaries are.

### Q18. How does TypeScript represent what Swift does with enums with associated values?

With a **discriminated union**: a union of object types that share a literal property, the discriminant.

```typescript
type PaymentResult =
  | { kind: 'success'; receiptId: string }
  | { kind: 'requiresAction'; url: string }
  | { kind: 'failure'; code: 'card_declined' | 'network'; message: string };

function handle(result: PaymentResult) {
  switch (result.kind) {
    case 'success': return showReceipt(result.receiptId);     // narrowed
    case 'requiresAction': return openWebView(result.url);
    case 'failure': return showError(result.message);
  }
}
declare function showReceipt(id: string): void;
declare function openWebView(url: string): void;
declare function showError(message: string): void;
```

Switching on `kind` narrows each branch to the right variant, like Swift's `case .success(let receiptId)`. Exhaustiveness is opt-in with a `never` check in `default`. The differences: there is no pattern-matching syntax, the variants are plain objects (so they serialise to JSON naturally), and nothing stops code from constructing an invalid object if it uses casts. Modelling screen state this way, rather than with independent `isLoading`, `error` and `data` fields, removes impossible states; that is covered in depth in the TypeScript Advanced Types for React topic.

### Q19. TypeScript 7 is a native compiler. What changes for a React Native team, and how would you adopt it?

TypeScript 6.0, released in March 2026, was the last compiler written in JavaScript. It changed defaults (`strict` on, `module` defaulting to `esnext`) and deprecated older options such as `baseUrl`, `moduleResolution: node10`, ES5 targets and turning off `esModuleInterop`. TypeScript 7.0, released in July 2026, is the native port in Go: the same type-checking behaviour as 6.0, roughly an order of magnitude faster builds, lower memory, and those deprecations become hard errors.

For a React Native app, the bundling side does not change at all, because Metro uses Babel to strip types. What changes is type checking in CI and editors: a full `tsc --noEmit` on a large monorepo goes from minutes to seconds, which makes it practical to type-check on every commit.

The catch is tooling that imports the `typescript` package as a library. TypeScript 7.0 shipped without a programmatic API. TypeScript 7.1 (December 2026) added one, but it is new, not the old one ported, so tools such as typescript-eslint, codegen and documentation generators must be rewritten for it. Until each tool supports 7.x, it needs TypeScript 6.0 installed alongside.

My adoption plan: first move to 6.0 and fix deprecations, because 7.0 has the same semantics, so that is where the real work is. Then run the 7.x `tsc` in CI next to 6.0 for a while and compare results, while keeping 6.0 for lint and other API consumers. Then switch editors and CI, and remove 6.0 when the tools that need the API support 7.x.

### Q20. Your team inherits a large React Native codebase with `strict` off and hundreds of `any`s. How do you raise type safety without stopping feature work?

I treat it as a migration with measurable progress, not a rewrite.

First, measure: count type errors with each strict flag enabled, count explicit `any`s, and find the hotspots (usually the API layer and shared utilities, where one `any` spreads everywhere).

Second, stop the bleeding: new code must be strict. Options are a separate strict `tsconfig` for new folders, or turning `strict` on globally and suppressing existing errors with a baseline (`// @ts-expect-error` with a ticket tag, generated by a script), so any new error fails CI. Add lint rules for `no-explicit-any` and `no-unsafe-*` as errors for changed files.

Third, fix from the boundaries inward: type and validate the API layer with schemas (ideally generated from the OpenAPI contract), which removes the most `any` with the least effort, then navigation params, stores and shared hooks. Feature screens get fixed when they are touched.

Fourth, make it visible: track suppressions and `any` counts per package in CI and make the trend part of the team's engineering health review.

The trade-off I make explicit to the team is short-term friction on touched files in exchange for fewer production crashes from undefined fields, which I would measure as JS error rate on the crash dashboard before and after.

## Problem solving

### Problem 1: Type a safe `get` for nested optional data

Write `getOr<T, K extends keyof T>(obj, key, fallback)` that returns `obj[key]` when it is not `null` or `undefined`, otherwise the fallback, with a result type that excludes `null` and `undefined`. Then show why `obj[key] || fallback` would be the wrong implementation.

#### Solution

```typescript
export function getOr<T extends object, K extends keyof T>(
  obj: T | null | undefined,
  key: K,
  fallback: NonNullable<T[K]>,
): NonNullable<T[K]> {
  const value = obj?.[key];                          // T[K] | undefined
  return (value ?? fallback) as NonNullable<T[K]>;   // ?? keeps 0, '' and false
}

type Profile = { name?: string | null; unreadCount?: number; marketingOptIn?: boolean };
declare const profile: Profile | undefined;

const name = getOr(profile, 'name', 'Guest');        // string
const unread = getOr(profile, 'unreadCount', 0);     // number
const optIn = getOr(profile, 'marketingOptIn', true);// boolean
// getOr(profile, 'nmae', 'x');  // Error: '"nmae"' is not assignable to keyof Profile
```

`NonNullable<T[K]>` removes `null` and `undefined` from the property's type. The assertion is needed because TypeScript cannot prove that `value ?? fallback` is non-nullable when `T[K]` is a generic indexed type; this is a contained, justified cast. Using `||` would be a bug: an unread count of `0` would return the fallback, and a user who opted out (`false`) would appear opted in (`true`), which in a consent flow is a compliance problem, not just a display bug.

### Problem 2: Exhaustive handling of server events

A WebSocket sends events as JSON. Define the types for `driverLocation` (lat, lng, heading), `rideStatus` (status from a fixed set) and `chatMessage` (id, text, sentAt), parse an unknown message safely, and write a handler that fails to compile if a new event type is added without handling it.

#### Solution

```typescript
type RideStatus = 'accepted' | 'arrived' | 'inProgress' | 'completed' | 'cancelled';

type ServerEvent =
  | { type: 'driverLocation'; lat: number; lng: number; heading: number }
  | { type: 'rideStatus'; status: RideStatus }
  | { type: 'chatMessage'; id: string; text: string; sentAt: number };

const RIDE_STATUSES: readonly RideStatus[] = ['accepted', 'arrived', 'inProgress', 'completed', 'cancelled'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseEvent(raw: string): ServerEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;                                     // malformed JSON
  }
  if (!isRecord(data)) return null;

  switch (data.type) {
    case 'driverLocation':
      return typeof data.lat === 'number' && typeof data.lng === 'number' && typeof data.heading === 'number'
        ? { type: 'driverLocation', lat: data.lat, lng: data.lng, heading: data.heading }
        : null;
    case 'rideStatus':
      return RIDE_STATUSES.includes(data.status as RideStatus)
        ? { type: 'rideStatus', status: data.status as RideStatus }
        : null;
    case 'chatMessage':
      return typeof data.id === 'string' && typeof data.text === 'string' && typeof data.sentAt === 'number'
        ? { type: 'chatMessage', id: data.id, text: data.text, sentAt: data.sentAt }
        : null;
    default:
      return null;                                   // unknown type from a newer server: ignore
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(value)}`);
}

export function handleEvent(event: ServerEvent) {
  switch (event.type) {
    case 'driverLocation': return moveDriverMarker(event.lat, event.lng, event.heading);
    case 'rideStatus': return updateRideStatus(event.status);
    case 'chatMessage': return appendMessage(event);
    default: return assertNever(event);              // compile error if a variant is missing
  }
}

declare function moveDriverMarker(lat: number, lng: number, heading: number): void;
declare function updateRideStatus(status: RideStatus): void;
declare function appendMessage(message: Extract<ServerEvent, { type: 'chatMessage' }>): void;
```

Two different policies for the unknown: the parser returns `null` for event types it does not know, because an older app must survive a newer server (forward compatibility); the handler uses `never` because inside the app, a known type without a handler is a programming error. The two `as RideStatus` casts are contained, checked by the `includes` test just before them. A schema library would remove the hand-written checks; the shape of the solution stays the same.

### Problem 3: Fix the strict-mode errors

Enabling `strict` on this file produces errors. Explain each and fix them without using `any` or `!`.

```typescript
class SessionStore {
  user: { id: string; name: string } | null;
  listeners = [];

  subscribe(fn) {
    this.listeners.push(fn);
  }

  greeting() {
    return 'Hello ' + this.user.name;
  }

  async refresh() {
    try {
      this.user = await api.me();
    } catch (e) {
      console.warn(e.message);
    }
  }
}
declare const api: { me(): Promise<{ id: string; name: string }> };
```

#### Solution

The errors: `user` is not definitely assigned in the constructor (`strictPropertyInitialization`); `listeners = []` is inferred as `never[]` under `strictNullChecks`, so nothing can be pushed into it, and `fn` is implicitly `any` (`noImplicitAny`); `this.user.name` may be null (`strictNullChecks`); and `e` is `unknown` in the catch (`useUnknownInCatchVariables`), so `e.message` is not allowed.

```typescript
type User = { id: string; name: string };
type Listener = (user: User | null) => void;

class SessionStore {
  user: User | null = null;                          // initialised: no longer undefined
  private listeners = new Set<Listener>();           // explicit element type

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };     // unsubscribe handle
  }

  greeting(): string {
    return this.user ? `Hello ${this.user.name}` : 'Hello there'; // handle null explicitly
  }

  async refresh(): Promise<void> {
    try {
      this.user = await api.me();
      this.listeners.forEach((listener) => listener(this.user));
    } catch (e: unknown) {
      console.warn(e instanceof Error ? e.message : String(e)); // narrow before use
    }
  }
}

declare const api: { me(): Promise<User> };
```

Each strict error pointed at a real bug: the original `greeting()` crashes before login, the catch block crashes when a non-`Error` is thrown, and the untyped listeners could be called with anything. Returning an unsubscribe function is not a strict-mode fix but the idiomatic contract for subscriptions in React (it plugs straight into `useSyncExternalStore`).

## Recap

- TypeScript checks then erases: Metro's Babel strips types without checking, so run `tsc --noEmit` in CI; nothing is validated at runtime.
- Typing is structural: same shape means compatible, unlike Swift and Dart's nominal types. Fresh object literals get excess property checks. Brand types to keep identically shaped IDs apart.
- Inference widens `let` and object properties to general types; `const` and `as const` keep literal types.
- Narrow unions with `typeof`, `instanceof`, `in`, equality, discriminants, type predicates and assertion functions; TypeScript 5.5 infers simple predicates in `filter`.
- `unknown` for anything external and in `catch`; `any` turns checking off and spreads; `never` powers exhaustive `switch` checks.
- `type` for unions and computed types, `interface` for extensible contracts and augmentation; be consistent.
- Generics are erased: no runtime `T`, and `parse<User>()` validates nothing. Validate with schemas and derive types from them.
- `strict` (default from TypeScript 6.0) plus `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `noImplicitOverride`. Prefer literal unions or `as const` objects over enums; avoid `const enum` with Babel.
- Know the unsound spots: `any`, `as`, `!`, unchecked indexing, method bivariance, array covariance, unvalidated JSON.
- TypeScript 6.0 (March 2026) changed defaults and deprecated old options; TypeScript 7.0 (July 2026) is the native Go compiler with the same semantics. Its new programmatic API arrived only in 7.1 (December 2026), so check whether API-based tools such as typescript-eslint support it, and keep 6.0 for those that do not.
