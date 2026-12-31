---
title: Sound Null Safety
summary: Nullable and non-nullable types, Null and Never in the type hierarchy, flow analysis and promotion, late, the bang operator, and what soundness buys the compiler.
level: core
tags: [dart, null-safety, type-promotion, late, flow-analysis]
checked: 2026-12-23
---

## Overview

Since Dart 2.12 (2021) types are **non-nullable by default**, and since Dart 3.0 every program runs with **sound null safety**: there is no unsound or mixed mode anymore. A variable of type `String` can never hold `null`; to allow it you write `String?`.

Interviewers ask about null safety for three reasons. It is the daily mechanics of writing Dart (promotion, `!`, `late`). It exposes whether you understand the type hierarchy (`Null`, `Never`, `Object?`). And it is a good lead into compiler behaviour: why private final fields promote but public ones do not, and why soundness makes AOT code smaller and faster.

## How it works under the hood

### The type hierarchy

```mermaid
flowchart TD
  A["Object? - top type"] --> B["Object"]
  A --> C["Null"]
  B --> D["num"]
  B --> E["String"]
  D --> F["int"]
  D --> G["double"]
  F --> H["Never - bottom type"]
  G --> H
  E --> H
  C --> H
```

- `T?` is shorthand for the union of `T` and `Null`. So `int` is a subtype of `int?`, and `Null` is a subtype of every nullable type.
- `Object` is the root of all **non-nullable** types. `Object?` is the top of everything.
- `Never` is the **bottom type**: no value has it. An expression of type `Never` never completes normally (it throws or loops forever). `throw` expressions have type `Never`, and a function returning `Never` tells flow analysis that code after the call is unreachable.
- `null` is the single instance of the class `Null`.

### Soundness

Sound means the static type is a guarantee at runtime. If a parameter is declared `String`, the compiled code does not need to check for null when you call `.length`. Before null safety, every member access on any reference carried an implicit null check (or relied on a trap). With soundness, the AOT compiler removes those checks, drops dead null-handling branches, and can unbox values more aggressively. The Dart team reported smaller and faster AOT output after migration; the important point for an interview is the mechanism: guaranteed non-null types let the compiler emit fewer instructions.

Soundness is preserved at boundaries with runtime checks: a cast `as String`, a `!`, a read of an uninitialized `late` field, and JSON decoding into typed models all check and throw at the point of violation, instead of letting a null leak deep into the program.

### Flow analysis and type promotion

The compiler runs **definite assignment and flow analysis** over each function body. When it can prove that a nullable variable is non-null at a point, it **promotes** the variable's type to the non-nullable type for that region.

Promotion triggers include `if (x != null)`, `if (x == null) return;`, `x is T`, `x ??= value`, early `throw`, and calls to functions returning `Never`.

Promotion only applies to things the compiler can trust not to change between the check and the use:

| What | Promotes? | Why |
| --- | --- | --- |
| Local variables and parameters | Yes, unless captured and reassigned in a closure | The compiler sees every write |
| Private `final` fields (Dart 3.2+) | Yes, within the same library | No one outside the library can override them with a getter |
| Public fields | No | A subclass in another library could override the field with a getter that returns different values per call |
| Getters | No | A getter can return a new value every time |
| `this` in an extension on a nullable type | No | `this` is never promoted |

Since **Dart 3.2**, a private `final` field promotes, as long as nothing else in the library declares a getter or non-final field with the same name, and no other class in the library gets an implicit `noSuchMethod` forwarder for that name (a hand-written fake in the same file can do this).

### `!`, `late`, and `required`

- `expr!` is the **null assertion operator**. It casts away nullability and throws a `TypeError` ("Null check operator used on a null value") if the value is null.
- `late` defers initialization of a non-nullable variable. Without an initializer, a read before the first write throws `LateInitializationError`. With an initializer, it becomes **lazy**: the initializer runs on first read. `late final` without an initializer may be written at most once.
- `required` marks a named parameter as mandatory. A non-nullable named parameter must be either `required` or have a default value.

### Null-aware operators and elements

`?.`, `??`, `??=`, `?..`, `...?` and `?[]` short-circuit on null. Dart 3.8 added **null-aware collection elements**: `[?maybeItem]` inserts the element only if it is not null, and in maps `{?key: value}` or `{key: ?value}` skips the entry when the marked part is null. Null-aware chains short-circuit as a whole: in `a?.b.c`, if `a` is null the entire expression is null, and `.c` is not evaluated on a null `b`.

## Code examples

### Promotion of locals and private fields

```dart
class Profile {
  Profile(this._avatarUrl, this.bio);

  final String? _avatarUrl; // private final: promotes (Dart 3.2+)
  final String? bio; // public: never promotes

  int avatarLength() {
    if (_avatarUrl != null) {
      return _avatarUrl.length; // promoted to String
    }
    return 0;
  }

  int bioLength() {
    // if (bio != null) return bio.length; // compile error: public field
    final b = bio; // copy into a local, which does promote
    return b == null ? 0 : b.length;
  }
}
```

### Never and flow analysis

```dart
Never fail(String message) => throw StateError(message);

String requireToken(String? token) {
  if (token == null) fail('Not authenticated'); // returns Never
  return token; // promoted: compiler knows fail() did not return
}
```

### late: lazy fields and deferred initialization

```dart
class ReportScreenState {
  // Lazy: computed on first access, and it may reference `this`.
  late final String title = _buildTitle();

  // Deferred: assigned in init(), read later.
  late final Stopwatch _watch;

  void init() => _watch = Stopwatch()..start();

  String _buildTitle() => 'Report ${DateTime.now().year}';

  int elapsed() => _watch.elapsedMilliseconds; // throws if init() never ran
}
```

### required, defaults, and nullable parameters

```dart
class ButtonStyleSpec {
  const ButtonStyleSpec({
    required this.label, // must be passed
    this.dense = false, // default value
    this.icon, // nullable, defaults to null
  });

  final String label;
  final bool dense;
  final String? icon;
}
```

### Null-aware elements (Dart 3.8)

```dart
Map<String, Object?> buildQuery({String? search, int? page, String? sort}) {
  return {
    'limit': 20,
    'q': ?search, // entry skipped when search is null
    'page': ?page,
    'sort': ?sort,
  };
}

List<String> chips(String? category, String? brand) => [
  'All',
  ?category, // element skipped when null
  ?brand,
];
```

## Pitfalls and interview traps

> [!TRAP]
> "Why does `if (user.name != null) print(user.name.length);` not compile?" Because `name` is a public field (or getter). Another library could override it with a getter returning `null` on the second read. Copy it into a local, use `?.`/`??`, use pattern matching (`if (user.name case final name?)`), or make the field private final.

> [!TRAP]
> Using `!` to silence the analyzer. `!` is a runtime cast that crashes on null. In code reviews, each `!` should be justified by an invariant the compiler cannot see. Prefer promotion, a pattern, `??` with a sensible default, or an early return.

> [!WARNING]
> `late` without an initializer turns a compile-time guarantee into a runtime crash. A common production bug: a `late` controller in a `State` that is initialized inside an async callback, then read in `build` before the callback finishes. Initialize synchronously in `initState`, or make it nullable and handle the loading state.

> [!TRAP]
> "`late` fields are always lazy." Only when they have an initializer. `late int x;` is just "assigned later", and reading it early throws.

> [!TRAP]
> Null-aware chains short-circuit the **whole chain**. `user?.address.city` does not need `?.` before `city` when `address` is non-nullable; adding it hides intent and triggers an analyzer warning.

> [!SENIOR]
> Treat nullability as part of API design. At layer boundaries (JSON, platform channels, deep links) values are untrusted, so parse once into non-nullable domain types and fail loudly there. Inside the domain, `null` should mean exactly one thing ("absent"), never "loading" or "error". Track `!` usage in code review the way you would track `catch (e) {}`: each one is a claim about an invariant.

## Interview questions

### Q1. What is sound null safety?

Types are non-nullable by default, and the compiler guarantees that a non-nullable variable never holds `null` at runtime. To allow null you opt in with `?`. "Sound" means the guarantee holds across the whole program, not just in annotated code, so the compiler and runtime can rely on it. Dart 2.12 introduced it with a mixed mode for unmigrated packages; Dart 3.0 removed the unsound mode, so every Dart 3 program is fully sound.

### Q2. Where do `Null` and `Never` sit in the type hierarchy?

`Object?` is the top type, with `Object` (all non-null values) and `Null` beneath it. `T?` is effectively `T | Null`. `Never` is the bottom type, a subtype of every type, and has no values. `throw` has type `Never`, and a function returning `Never` tells flow analysis that execution stops there, so variables checked before the call get promoted after it.

### Q3. What is type promotion and what are its limits?

Flow analysis tracks checks such as `!= null`, `is T` and early returns, and narrows a variable's static type in the region where the check is guaranteed to hold. It works for local variables and parameters, and since Dart 3.2 for private final fields in the same library. It does not work for public fields or getters, because another library could override them with a getter that returns different values on each call, and soundness would break. It also does not promote locals that are captured and written in a closure, because the closure might run between the check and the use.

### Q4. Why did Dart 3.2 allow private final fields to promote?

Because the compiler can see the whole library. A private name cannot be overridden from another library, so if the field is final and no other declaration in the library uses the same name as a getter or mutable field, every read returns the same value. That makes the check-then-use pattern safe. Public fields remain unpromotable because a subclass anywhere could replace them with a getter.

### Q5. What does `!` do and when is it acceptable?

It is a runtime cast from `T?` to `T` that throws `TypeError` if the value is null. It is acceptable when you hold an invariant the compiler cannot express, for example reading a `GlobalKey`'s `currentState!` after the widget is known to be mounted, or a map lookup of a key you just inserted. It is not acceptable as a way to silence warnings. A useful team rule: every `!` should have a comment or an assertion nearby explaining why it cannot be null.

### Q6. Explain `late`, `LateInitializationError`, and lazy initialization.

`late` lets you declare a non-nullable variable without initializing it immediately. Reading it before writing throws `LateInitializationError`. `late final` can be assigned once; assigning twice throws. If you give `late` an initializer, it becomes lazy: the initializer runs on first access, and it can use `this`, which a normal field initializer cannot. Top-level and static variables with an initializer are already lazy, so `late` adds nothing there; it matters on instance fields, locals, and variables you assign later. The risk is that you trade a compile-time check for a runtime crash, and there is no API to ask whether a `late` variable has been set.

### Q7. When do you use `required` versus a default value versus a nullable parameter?

Use `required` when the caller must provide a meaningful value and no default makes sense, like `label` on a button. Use a default when there is a sensible fallback, like `dense = false`. Use a nullable type when "absent" is itself a meaningful state that the implementation handles, like an optional icon. In widget APIs, a default plus `required` for the essentials keeps call sites short and self-documenting.

### Q8. What are null-aware elements and why were they added?

Dart 3.8 added `?` inside collection literals: `[?a]` adds `a` only if it is not null, and `{'key': ?value}` skips the entry when `value` is null. Before, you wrote `if (a != null) a` inside the literal. They make query parameter maps, JSON payloads with optional fields, and widget child lists cleaner, and the element is correctly typed as non-nullable in the resulting collection.

### Q9. How does null safety improve performance?

With sound non-nullable types, the compiler knows a `String` reference is never null, so it can drop the implicit null checks on member access, remove dead branches that handled null, and inline more confidently. AOT output gets smaller and faster. Soundness is what makes this possible: in the old mixed mode the compiler could not trust the types, because unmigrated code could still pass null in, so the optimizations only became fully safe once all code was sound.

### Q10. A teammate writes `if (widget.user != null) Text(widget.user.name)`. It fails to compile. Explain and fix it.

`widget.user` is a public field accessed through a getter on `widget`, so it cannot be promoted. Fixes, in order of preference: a pattern, `if (widget.user case final user?) Text(user.name)`, which binds a non-null local; copying to a local variable at the top of `build`; or the null-aware form `Text(widget.user?.name ?? 'Guest')`. Using `widget.user!.name` compiles but hides the intent and can crash if someone later changes the condition.

### Q11. How was the ecosystem migrated, and why does that history matter?

Dart 2.12 shipped null safety with **mixed-mode** execution: migrated code could depend on unmigrated packages, but the program ran unsound, so the runtime still had to check. Packages migrated bottom-up from leaves, and a migration tool helped add `?`, `!` and `late`. Dart 3.0 removed mixed mode entirely, so every package on a Dart 3 SDK constraint is null safe. It matters in interviews about large codebases: migrations of this kind succeed by moving leaf dependencies first, keeping a compatibility window, and only then flipping the guarantee. The same playbook applies to class modifiers or a state-management migration in a big app.

### Q12. How do you model "not loaded yet" versus "loaded but empty" without `null` ambiguity?

`null` collapses several states into one. A `List<Order>?` cannot distinguish "not fetched", "fetch failed" and "fetched, empty". Senior answer: use a sealed state hierarchy (`Loading`, `Loaded(orders)`, `Failed(error)`) or Riverpod's `AsyncValue`, and keep `null` only for genuinely optional values such as a middle name. This makes UI states exhaustive in a `switch` and stops `null` from becoming an implicit, undocumented state machine.

## Problem solving

### Problem 1: Safe deep read from JSON

Given `Map<String, Object?> json`, return the city at `json['user']['address']['city']` as `String?` without using `!` or `dynamic`.

#### Solution

```dart
String? cityOf(Map<String, Object?> json) {
  // Map patterns check types and keys; non-matching shapes fall through.
  if (json case {'user': {'address': {'city': String city}}}) {
    return city;
  }
  return null;
}

void main() {
  print(cityOf({'user': {'address': {'city': 'Lahore'}}})); // Lahore
  print(cityOf({'user': null})); // null
}
```

Patterns are covered in depth in the records and patterns topic; here they replace a chain of `is` checks and casts while staying fully null safe.

## Recap

- Non-nullable by default; Dart 3 is always sound, no mixed mode.
- `Object?` is top, `Never` is bottom, `T?` means `T` or `Null`.
- Flow analysis promotes locals, parameters and (since 3.2) private final fields, never public fields or getters.
- `!` is a runtime cast that throws on null; justify every use.
- `late` defers initialization; with an initializer it is lazy; early reads throw `LateInitializationError`.
- Named parameters are `required`, defaulted, or nullable.
- Null-aware elements (3.8): `[?x]`, `{'k': ?v}`.
- Soundness lets AOT drop null checks: smaller, faster code.
- Model loading and error states explicitly instead of overloading `null`.
