---
title: Dart Fundamentals
summary: Compilation modes, the sound type system, var/final/const/late, numbers and strings across platforms, operators, libraries, privacy and equality.
level: core
tags: [dart, compilation, jit, aot, type-system, const, operators, libraries]
checked: 2026-12-23
---

## Overview

The same tap on the same order, from the same Dart code, reaches the server like this:

```text
phone  GET /orders/1789345678901234567  200
web    GET /orders/1789345678901234700  404
```

The API sends the id as a JSON number and the model stores it as an `int`. On the phone, an `int` has 64 bits. In a web build compiled to JavaScript, it is a JavaScript number, which is exact only up to 2^53, so the last digits were lost while the JSON was being read. The analyzer has nothing to report, and small test ids such as 42 work everywhere. Even a word as simple as `int` depends on what Dart was compiled to.

Dart is a client-optimized, object-oriented, garbage-collected language with a **sound static type system**. It has several compilers because it was designed around three goals:

- **Fast development cycles**: a JIT compiler and VM that support stateful hot reload.
- **Fast production apps**: an AOT compiler that produces native machine code with predictable startup and no warm-up.
- **One language for UI**: collection `if`/`for`, cascades and named parameters keep widget trees compact.

A junior answer lists keywords. A senior answer explains *why* `const` widgets skip rebuild work, why `identical(1, 1.0)` is `false` on a phone but `true` in a JavaScript web build, and why `_private` is a library boundary.

## How it works under the hood

### Compilation pipeline

Dart source first goes through the **common front end (CFE)**, which parses, resolves types and produces **kernel** (`.dill`), a platform-neutral intermediate representation. From kernel the toolchain takes one of several back ends.

```mermaid
flowchart LR
  A["Dart source"] --> B["Common front end"]
  B --> C["Kernel IR .dill"]
  C --> D["Dart VM JIT - debug, hot reload"]
  C --> E["AOT compiler - release, profile"]
  C --> F["dart2js - JavaScript"]
  C --> G["dart2wasm - WasmGC"]
  E --> H["Native machine code ARM64 x64"]
```

| Mode | Used for | Output | Key property |
| --- | --- | --- | --- |
| JIT | `flutter run` in debug, `dart run` | Kernel loaded by the VM, compiled to machine code lazily at runtime | Hot reload, rich debugging, slower startup, assertions on in a Flutter debug build (`dart run` needs `--enable-asserts`) |
| AOT | Flutter profile and release, `dart compile exe` | Native machine code snapshot (on Android a shared library, on iOS a framework) | Fast startup, no warm-up, tree shaking, no JIT allowed on iOS anyway |
| dart2js | Flutter web (default JS build) | Optimized JavaScript | Numbers follow JS semantics |
| dart2wasm | Flutter web with `--wasm` | WebAssembly using the WasmGC proposal | 64-bit integers, faster execution, needs a WasmGC-capable browser |

**Hot reload** works because the debug build runs on the JIT VM. When you save, the frontend server incrementally recompiles only changed libraries to kernel, ships the delta to the running VM, and the VM swaps in the new code while keeping the heap. Flutter then calls `reassemble` and rebuilds the tree. State survives because objects on the heap are untouched; that is also why changes to `main()`, `initState`, or the initializer of a global that has already been read do not show up until a **hot restart**.

**AOT** compiles the whole program ahead of time with type flow analysis, tree shaking of unused code, and inlining. iOS forbids writable executable memory for third-party apps, so release Flutter on iOS *must* be AOT; this is one reason Dart has both modes.

### The type system

Dart's type system is **sound**: if the static type of an expression is `String`, the runtime value is guaranteed to be a `String` (or the program throws before the wrong value can be observed). Soundness lets the AOT compiler drop type checks and null checks that it can prove are unnecessary.

- **Static typing with inference**: `var name = 'Faheem';` infers `String`. Local inference, generic argument inference and closure parameter inference all exist.
- **`Object?`** is the top type. Every value, including `null`, is an `Object?`. You must check or cast before calling members other than `toString`, `hashCode`, `==` and `runtimeType`.
- **`dynamic`** is also a top type, but it **turns off static checking**. Any member call compiles and is checked at runtime, which can throw `NoSuchMethodError`. It also blocks optimizations.
- **`var`** is not a type. It tells the compiler to infer the type from the initializer. `var x;` with no initializer infers `dynamic`.

### Variables: `var`, `final`, `const`, `late`

| Keyword | Assignable later | When value is known | Immutability |
| --- | --- | --- | --- |
| `var` / explicit type | Yes | Runtime | None |
| `final` | No, assigned once | Runtime | The **reference** is fixed; the object may still mutate |
| `const` | No | Compile time | **Deep**: the object and everything it references are immutable and canonicalized |
| `late` | Depends (`late final` once) | First assignment or first read | Defers initialization; lazy when it has an initializer |

**Const canonicalization**: two `const` expressions with the same value are the *same object*. `identical(const [1, 2], const [1, 2])` is `true`. The compiler builds const objects once and stores them in the snapshot, so creating them at runtime costs nothing. This is why `const` widgets matter: when a parent rebuilds, Flutter sees `identical(oldWidget, newWidget)` and short-circuits the update of that subtree.

A **const constructor** requires all instance fields to be `final` and the super constructor to be const. Calling a const constructor *without* `const` creates a normal, non-canonical instance.

### Built-in types and number semantics

Dart's built-ins are `int`, `double` (both subtypes of `num`), `String`, `bool`, `List`, `Set`, `Map`, `Record`, `Runes`, `Symbol`, `Null`, `Never`, `Function`, `Future`, `Stream`, `Iterable`, `Object`, and `dynamic`. Everything is an object, including numbers, functions and `null`.

| Behaviour | Native (VM / AOT) and dart2wasm | Web with dart2js |
| --- | --- | --- |
| `int` size | 64-bit two's complement, wraps on overflow | A JS number: exact only up to 2^53 |
| `int` vs `double` | Distinct runtime types | Both are JS numbers; `1` and `1.0` are the same value |
| `identical(1, 1.0)` | `false` | `true` |
| `1 is double` | `false` | `true` |
| Bitwise operators | 64-bit | 32-bit unsigned results |

`1 == 1.0` is `true` everywhere because `num.==` compares numeric value. Use digit separators for readability since Dart 3.6: `const timeoutMs = 30_000;`.

### Strings

`String` is an immutable sequence of **UTF-16 code units**. `length` counts code units, not characters, so `'😀'.length == 2`. Use `runes` for Unicode code points and the `characters` package (re-exported by Flutter) for user-perceived characters (grapheme clusters), which matters for text field limits and truncation.

Interpolation (`'Hello $name, ${user.age + 1}'`) calls `toString()` on each value. Adjacent literals are concatenated at compile time (`'a' 'b'`). Building large strings in loops should use `StringBuffer`, because each `+` allocates a new string.

### Libraries, `part`, `export` and privacy

Every Dart file is a **library**, except `part` files, which belong to the library that includes them. `import` brings in another library's public names, with `show`, `hide`, `as` (prefix) and `deferred as` (lazy loading, used on web).

- `export 'src/foo.dart';` re-exports names so a package can offer one public entry file while keeping implementation in `lib/src/`.
- `part` / `part of` splits **one** library across several files. Parts share the same namespace and privacy. Today `part` is mostly used for generated code (`user.g.dart`, `user.freezed.dart`).

**Privacy is library-level**. Any identifier starting with `_` is visible to the whole library (the file and its parts), not just to the class that declares it. Dart has no `public`, `protected` or `private` keywords. `package:meta` adds `@protected`, `@visibleForTesting` and `@internal` annotations that the analyzer enforces as warnings, not language rules.

### Equality

- `==` is an operator you can override. The default implementation in `Object` is identity.
- `identical(a, b)` checks whether two references point to the same object. It cannot be overridden.
- `a == b` in Dart first handles null: if either side is `null`, the result is `identical(a, b)`; otherwise it calls `a.==(b)`. So your `operator ==` never receives `null`.

## Code examples

### var, final, const and late in practice

```dart
void main() {
  var count = 0; // inferred int, reassignable
  count++;

  final names = <String>['a']; // reference fixed, list is mutable
  names.add('b'); // fine
  // names = []; // compile error: final

  const primes = [2, 3, 5]; // deeply immutable, canonicalized
  // primes.add(7); // compiles, throws UnsupportedError at runtime

  print(identical(const [2, 3, 5], primes)); // true: same canonical instance

  late final String token; // assigned exactly once, later
  token = loadToken();
  print(token);
}

String loadToken() => 'abc';
```

### Const constructors and canonicalization

```dart
class Spacing {
  const Spacing(this.value); // const constructor: all fields final
  final double value;
}

void main() {
  const a = Spacing(8);
  const b = Spacing(8);
  final c = Spacing(8); // no const: a fresh instance

  print(identical(a, b)); // true
  print(identical(a, c)); // false
}
```

### Operators interviewers love

```dart
class Request {
  String? method;
  final headers = <String, String>{};
  void send() => print('$method $headers');
}

void main() {
  String? name;
  print(name ?? 'guest'); // ?? : value if left is null
  print(name?.length); // ?. : null-aware member access, prints null here
  name ??= 'admin'; // ??= : assign only if null
  print(name.length); // 5 : name was promoted to String by ??=

  // .. cascade: call several members on the same object, expression returns the object
  Request()
    ..method = 'GET'
    ..headers['Accept'] = 'application/json'
    ..send();

  Request? maybe;
  maybe
    ?..method = 'POST' // ?.. : whole cascade skipped if maybe is null
    ..send();

  const base = [1, 2];
  List<int>? extra;
  final all = [0, ...base, ...?extra]; // spread and null-aware spread
  print(all); // [0, 1, 2]

  print(7 ~/ 2); // 3 : integer division
  print(-7 % 3); // 2 : Dart's modulo result is never negative
  print((-7).remainder(3)); // -1 : remainder keeps the sign of the dividend

  Object value = 'hi';
  if (value is String) print(value.toUpperCase()); // is promotes value
  final n = value as String; // as : cast, throws TypeError if wrong
  print(n);
}
```

### Library-private, not class-private

```dart
// file: account.dart
class Account {
  int _balance = 0; // private to account.dart, not to Account
}

class Auditor {
  int peek(Account a) => a._balance; // legal: same library
}
```

### Top-level and static members

```dart
// Top-level: no class needed, lazily initialized on first read.
final appStart = DateTime.now();

class ApiConfig {
  static const baseUrl = 'https://api.example.com'; // compile-time constant
  static final client = createClient(); // lazy: runs on first access, once per isolate
  static String endpoint(String path) => '$baseUrl/$path';
}

Object createClient() => Object();
```

## Pitfalls and interview traps

> [!TRAP]
> "`final` makes an object immutable." It does not. `final` fixes the variable binding. `final list = [1]; list.add(2);` is legal. Only `const` (or an object designed with only final fields of immutable types) is deeply immutable.

> [!TRAP]
> "`_` makes a member private to its class." In Dart, privacy is per **library**. Two classes in the same file can read each other's `_fields`. This is why tests in a separate file cannot touch `_` members and why `@visibleForTesting` exists.

> [!TRAP]
> `var x;` with no initializer is `dynamic`, not "inferred later". The analyzer will not catch `x.foo()` on it. Prefer an explicit type or `Object?`.

> [!WARNING]
> Integer math that is correct on mobile can be wrong on the web build with dart2js: IDs above 2^53 lose precision, and bitwise operations are 32-bit. Treat large server IDs as `String`, or use `BigInt` or the Wasm build where 64-bit integers are real.

> [!TRAP]
> `const` collection literals compile fine when you call `add`, then throw `UnsupportedError` at runtime. The type is still `List<int>`; immutability is a runtime property of that instance.

> [!SENIOR]
> Fundamentals become team policy at scale. A strong lead answer mentions the `analysis_options.yaml` that enforces them: `strict-casts`, `strict-inference` and `strict-raw-types` so `dynamic` cannot leak in (Dart 3.13 added the lints `no_dynamic_casts` and `no_raw_types` to replace the first and the last), `prefer_const_constructors` and `prefer_final_locals` so immutability is the default, and a rule that server IDs are `String` so the web build cannot corrupt them. Lints turn interview knowledge into something every pull request gets for free.

## Interview questions

### Q1. Why does Flutter use Dart, and what do JIT and AOT each give you?

Dart gives Flutter both modes from one language. In **debug** the JIT VM loads kernel and compiles code as it runs, which enables stateful hot reload: changed libraries are recompiled incrementally and swapped into the live VM while the heap, and so the app state, survives. In **profile and release** the AOT compiler turns the whole program into native ARM or x64 machine code with tree shaking and type-flow optimizations, so startup is fast and there is no warm-up. AOT is also mandatory on iOS, which does not allow JIT for App Store apps. Add to that a sound type system that lets the compiler remove checks, a generational GC tuned for many short-lived objects, and a syntax that reads well as UI trees, and you have the reasons the Flutter team picked Dart.

### Q2. What is the difference between `var`, `dynamic` and `Object?`?

`var` is not a type; it asks the compiler to infer one from the initializer. `Object?` is the top type with full static checking: you can hold anything, but you must check or cast before using it. `dynamic` also holds anything but **disables** static checking, so any call compiles and may fail at runtime with `NoSuchMethodError`. Prefer `Object?` for "could be anything" values such as decoded JSON and only use `dynamic` at interop edges. `dynamic` also prevents the AOT compiler from specializing calls.

### Q3. What is the difference between `const` and `final`?

Both are assign-once. `final` is set at runtime and fixes only the reference; the object can still change. `const` must be a compile-time constant, is deeply immutable, and is **canonicalized**: equal const expressions share one instance, built at compile time and stored in the snapshot. In Flutter, a `const` widget is the same instance across rebuilds, so the framework skips updating it. A class can only be instantiated as const if it has a const constructor, meaning all fields are final and the superclass constructor is const. Instance fields cannot be `const`; use `static const` for class-level constants.

### Q4. What is the difference between `??` and `..`?

They are unrelated operators. `??` is the **if-null** operator: `a ?? b` returns `a` unless it is null, otherwise evaluates and returns `b` (short-circuit). `??=` assigns only when the variable is null. `..` is the **cascade**: it lets you perform several operations on the same object and the whole expression evaluates to that object, not to the result of the last call. `?..` is the null-shorting cascade: if the receiver is null, the whole cascade chain is skipped. Cascades are common for builders, `Paint()..color = c..strokeWidth = 2`, and for configuring controllers.

### Q5. Are there access modifiers in Dart?

There are no `public`, `private` or `protected` keywords. An identifier starting with `_` is **library-private**: visible inside the file that declares it and its `part` files, invisible outside. Everything else is public. For finer intent, `package:meta` provides `@protected` (only subclasses should use it), `@visibleForTesting`, `@visibleForOverriding` and `@internal`, which the analyzer reports as warnings. Package authors also hide implementation by placing it under `lib/src/` and exporting only the public API from a top-level file. Since Dart 3, class modifiers (`final`, `base`, `interface`, `sealed`) control *how* types can be extended or implemented outside the library, which is the other half of encapsulation.

### Q6. What is the difference between `==` and `identical`?

`identical` checks reference identity and cannot be overridden. `==` is an overridable operator that defaults to identity in `Object`. Value types such as `String`, `int`, records, and well-written model classes override it to compare content. If you override `==` you must override `hashCode` consistently, or `Set` and `Map` break. Two quirks to mention: constants are canonicalized, so `identical(const A(), const A())` is true, and in a dart2js web build `identical(1, 1.0)` is true because both are JS numbers.

### Q7. Which types are mutable and which are immutable in Dart?

`int`, `double`, `bool`, `String`, `Null`, records whose fields are immutable, and `Type` are immutable: every "change" creates a new value. `List`, `Set`, `Map` and most user classes are mutable unless you design them otherwise. You get immutability by making all fields `final` with immutable types, using `const` instances, wrapping collections with `List.unmodifiable` or `UnmodifiableListView`, and annotating with `@immutable` so the analyzer warns on non-final fields. Packages like `freezed` generate immutable models with `copyWith`. Immutability matters for state management because change detection is often reference-based: emitting the same mutated list instance in a Bloc state or `ValueNotifier` produces no rebuild.

### Q8. Is Dart pass-by-value or pass-by-reference? What does this print?

```dart
class PrimitiveWrapper {
  PrimitiveWrapper(this.value);
  int value;
}

void alterObject(PrimitiveWrapper data) => data.value++;
void alterInt(int value) => value++;

void main() {
  final data = PrimitiveWrapper(5);
  print(data.value); // ?
  alterObject(data);
  print(data.value); // ?

  var value = 5;
  print(value); // ?
  alterInt(value);
  print(value); // ?
}
```

Output: `5`, `6`, `5`, `5`. Dart is **pass-by-value where the value is a reference** (often called pass-by-sharing). The function receives a copy of the reference, so it can mutate the object the caller sees, which is why `data.value` becomes 6. The `int` case prints 5 twice because `value++` inside `alterInt` rebinds the *local parameter* to a new `int`; integers are immutable, so nothing the caller holds changes. Reassigning a parameter (`data = PrimitiveWrapper(9)`) would never affect the caller either. There is no C++-style `&` reference parameter.

### Q9. Explain `late`. When does it help and when does it hurt?

`late` says "this non-nullable variable will be initialized before it is read, trust me". Without an initializer, reading it first throws `LateInitializationError`; `late final` can be assigned once, a second assignment throws. With an initializer, `late` makes the field **lazy**: the initializer runs on first access, which also lets it reference `this`. It helps for values set in `initState`, for dependency injection, and for expensive fields that may never be used. It hurts because it moves a compile-time guarantee to runtime, and there is no way to ask "is this late field initialized?". If you need that question, use a nullable type instead.

### Q10. How do numbers behave differently on the web?

With dart2js, both `int` and `double` are JavaScript numbers. Integers are only exact up to 2^53, `1 is double` is true, `identical(1, 1.0)` is true, and bitwise operators produce 32-bit unsigned results. On native and with dart2wasm, `int` is a real 64-bit integer that wraps on overflow. In practice: keep large IDs as strings, avoid relying on overflow wrapping, and test number-heavy logic (hashing, money in minor units, bit flags) on the web target.

### Q11. What is the difference between top-level, static and instance members, and when are they initialized?

Top-level functions and variables live in the library, not a class; Dart does not need a class to hold utilities. Static members belong to the class and are accessed as `ApiConfig.baseUrl`. Both top-level and static variables are **lazily initialized** on first access, and their initialization is per isolate. Instance fields are initialized when the object is constructed. A senior nuance: because globals are per isolate, a "global" cache or singleton is not shared with a background isolate spawned via `Isolate.run`; that isolate gets its own fresh copy.

### Q12. What do `part`, `export` and `import ... show/hide/as` do, and how do you structure a package?

`import` brings another library's public names into scope; `show` and `hide` filter them, `as` adds a prefix to avoid conflicts. `export` re-exposes another library's names from yours. `part`/`part of` stitch several files into **one** library that shares privacy. The standard package layout puts implementation in `lib/src/` and exposes a curated surface from `lib/my_package.dart` using `export ... show`. That keeps the public API small and lets you refactor internals without breaking users. `part` is mainly for generated code, since parts cannot have their own imports.

### Q13. Strings are UTF-16. Why does that matter in a Flutter app?

`length`, `substring` and indexing operate on UTF-16 code units. An emoji or a combined character can be two or more units, so truncating a username at 20 code units can split a surrogate pair and render garbage. Use `string.characters` (grapheme clusters) for user-visible limits and truncation, and `runes` for code points. `TextField`'s `maxLength` already counts grapheme clusters. Also, strings are immutable, so building long strings in a loop with `+` creates garbage; use `StringBuffer`.

### Q14. Why is `const` important for Flutter performance, and what are its limits?

A `const` widget instance is created once at compile time and reused. When its parent rebuilds, `Element.updateChild` sees the new widget is `identical` to the old one and skips rebuilding that subtree entirely. It also reduces allocation and GC pressure. Limits: it only helps for subtrees whose inputs are compile-time constants, it does not stop rebuilds triggered by an `InheritedWidget` the subtree depends on, and it is a micro-optimization compared with correctly scoping state and rebuilds. Enable the `prefer_const_constructors` lints so the team gets it for free.

## Problem solving

### Problem 1: Round up to the next hundred

Write a function that takes an `int` and returns the smallest multiple of 100 that is greater than or equal to the number, with `1 -> 100`, `1090 -> 1100`, `18290 -> 18300`, `1100 -> 1100`.

#### Solution

```dart
int roundUpToHundred(int n) {
  if (n < 0) return (n ~/ 100) * 100; // ~/ truncates toward zero, so this already rounds up
  return ((n + 99) ~/ 100) * 100; // integer division avoids double rounding
}

void main() {
  for (final n in [1, 1090, 18290, 1100]) {
    print('$n -> ${roundUpToHundred(n)}');
  }
}
```

Using `~/` keeps everything in integer arithmetic. `(n / 100).ceil() * 100` also works but goes through `double`, which is fine here but loses precision for very large values.

### Problem 2: Predict the output

```dart
void main() {
  final a = [1, 2];
  final b = a;
  b.add(3);
  print(a); // ?

  const c = [1, 2];
  const d = [1, 2];
  print(identical(c, d)); // ?
  print(c == [1, 2]); // ?
}
```

#### Solution

`[1, 2, 3]`, `true`, `false`. `b` is a second reference to the same list. `c` and `d` are canonicalized consts. `List.==` is identity, not element-wise, so comparing to a new list literal is false; use `listEquals` from Flutter foundation or `ListEquality` from `package:collection` for content equality.

## Recap

- Dart compiles through kernel to JIT (debug, hot reload), AOT (release, native code), dart2js or dart2wasm.
- The type system is sound; `Object?` is the checked top type, `dynamic` turns checking off, `var` only infers.
- `final` fixes the reference; `const` is compile-time, deep and canonicalized, which is why `const` widgets skip rebuilds.
- `int` is 64-bit natively but a JS number with 2^53 precision under dart2js.
- Strings are immutable UTF-16; use `characters` for user-visible text.
- Know `??`, `??=`, `?.`, `..`, `?..`, `...`, `...?`, `~/`, `is`, `as`.
- `_` is library-private; there are no access-modifier keywords.
- `==` is overridable and defaults to identity; `identical` is not.
- Dart passes references by value: you can mutate the caller's object but not rebind the caller's variable.
- Top-level and static variables are lazy and per isolate.
