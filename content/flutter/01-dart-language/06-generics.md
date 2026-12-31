---
title: Generics
summary: Generic classes and methods, bounds and F-bounds, reified type arguments, covariance and its runtime checks, inference, and practical generic building blocks like Result, Repository and caches.
level: advanced
tags: [dart, generics, variance, reified, type-inference, result-type]
checked: 2026-12-23
---

## Overview

Generics let you write one class or function that works with many types while keeping static type safety: `List<Order>`, `Future<User>`, `ValueNotifier<int>`, `Result<Trip>`. Dart's generics differ from Java's in two ways that interviewers like to probe:

- They are **reified**: type arguments exist at runtime, so `x is List<int>` really checks the element type.
- Generic classes are **covariant** by default: `List<int>` is a subtype of `List<num>`, which is convenient but requires runtime checks on writes.

At senior level, the question is less "what is `<T>`" and more "design me a typed repository, a `Result` type, or a cache, and explain the variance trade-offs."

## How it works under the hood

### Generic classes and generic methods

- A **generic class** binds its type parameter once per instance: `Box<int>` holds ints for its whole life.
- A **generic method** binds a type parameter per call: `T firstOr<T>(List<T> items, T fallback)`. The class itself does not need to be generic.

Use a generic class when the type is part of the object's identity (a cache of `User`). Use a generic method when only one operation needs to be polymorphic (`decode<T>(json, fromJson)`).

### Bounds

`class Stats<T extends num>` restricts `T` to `num` or its subtypes and lets you call `num` members on `T` values. An **F-bounded** type parameter refers to itself in its bound: `T extends Comparable<T>` means "T can be compared with other T", which is how you write a type-safe `max` or a sorted collection.

If you omit type arguments, Dart **instantiates to bounds**: a raw `List` becomes `List<dynamic>`, and a raw `Stats` becomes `Stats<num>`. The analyzer option `strict-raw-types` flags raw types so they do not silently become `dynamic`.

### Reified generics

Dart keeps type arguments at runtime. Each `List<int>` object knows its element type is `int`. Consequences:

| Capability | Dart (reified) | Java (erased) |
| --- | --- | --- |
| `x is List<int>` | Checks the type argument | Not allowed; only `List` can be checked |
| `<T>[]` inside a generic function | Creates a real `List<T>` | Needs a class token |
| Reading `T` at runtime | `print(T)`, `T == int` | Not possible |
| Catching wrong writes into a collection | `TypeError` at the write | Heap pollution, fails later on read |

What you still cannot do with `T`: call a constructor (`T()`), call static members (`T.fromJson`), or use `T` as a const. Pass a factory function instead, for example `T Function(Map<String, Object?>) fromJson`.

### Variance and covariance checks

Dart treats generic classes as **covariant** in their type parameters: if `int` is a subtype of `num`, then `List<int>` is a subtype of `List<num>`. That is convenient for reading, but writing is unsafe in theory:

```mermaid
flowchart LR
  A["List of int created"] --> B["Assigned to List of num variable"]
  B --> C["add 3.5 called"]
  C --> D["Runtime check on covariant parameter"]
  D --> E["TypeError thrown"]
```

To stay sound, the compiler inserts a **runtime type check** on method parameters whose type uses a class type parameter covariantly (such as `List.add(E value)`). This is why `List<num> nums = <int>[]; nums.add(3.5);` compiles but throws.

Function types follow the classic rules: **covariant in the return type, contravariant in parameter types**. A `void Function(Object)` can be used where a `void Function(int)` is expected, but not the other way round.

Dart does not have stable declaration-site variance modifiers (like Kotlin's `in` and `out`), so the runtime check is the price of the covariant default. For method overrides, the `covariant` keyword is the explicit, opt-in version of the same trade-off for parameters.

### Type inference with generics

- **Downward inference** from the context: `List<double> prices = [];` infers `<double>[]`.
- **Upward inference** from elements: `[1, 2.5]` infers `List<num>`; `[1, 'a']` infers `List<Object>`.
- **Generic method inference** from arguments: `max(3, 7)` infers `T = int`.
- Empty literals without context infer `dynamic`: `var m = {};` is `Map<dynamic, dynamic>`. Always give a type argument to empty literals.

### `Type` objects

`T`, `int` or `runtimeType` evaluate to `Type` objects. They support `==` and printing but nothing else: you cannot instantiate from them or use them for subtype checks (`a.runtimeType == B` fails for subclasses of `B`; use `a is B`). Generic type arguments are the right way to carry types; `Type` objects are mostly useful as map keys in registries, and even there `runtimeType` should be avoided in hot paths, and its printed name must not be relied on in release web builds, where it is minified.

## Code examples

### Generic method with an F-bound

```dart
T maxOf<T extends Comparable<T>>(Iterable<T> items) {
  final it = items.iterator;
  if (!it.moveNext()) throw StateError('Empty input');
  var best = it.current;
  while (it.moveNext()) {
    if (it.current.compareTo(best) > 0) best = it.current;
  }
  return best;
}

void main() {
  print(maxOf([3, 9, 4])); // 9, T inferred as num: int implements Comparable<num>, not Comparable<int>
  print(maxOf(['kiwi', 'apple'])); // kiwi
  print(maxOf([DateTime(2025), DateTime(2026)]).year); // 2026
}
```

### Reified checks and the covariance trap

```dart
void main() {
  final ints = <int>[1, 2];
  print(ints is List<int>); // true
  print(ints is List<num>); // true: covariant
  print(ints is List<String>); // false: the type argument is real at runtime

  List<num> nums = ints; // allowed by covariance
  try {
    nums.add(3.5); // static type allows it; runtime check rejects it
  } on TypeError catch (e) {
    print('TypeError: $e');
  }
}
```

### Using T at runtime

```dart
List<T> onlyOf<T>(Iterable<Object?> mixed) => [
  for (final item in mixed)
    if (item is T) item, // reified T: a real runtime check
];

void main() {
  print(onlyOf<int>([1, 'a', 2, null])); // [1, 2]
  print(onlyOf<String>([1, 'a', 2, null])); // [a]
  // Built-in equivalent: mixed.whereType<int>()
}
```

### Result type with sealed classes

```dart
sealed class Result<T> {
  const Result();

  R fold<R>(R Function(T value) onOk, R Function(Object error, StackTrace st) onErr) =>
      switch (this) {
        Ok(:final value) => onOk(value),
        Err(:final error, :final stackTrace) => onErr(error, stackTrace),
      };

  Result<R> map<R>(R Function(T value) transform) => switch (this) {
    Ok(:final value) => Ok(transform(value)),
    Err(:final error, :final stackTrace) => Err(error, stackTrace),
  };
}

final class Ok<T> extends Result<T> {
  const Ok(this.value);
  final T value;
}

final class Err<T> extends Result<T> {
  const Err(this.error, [this.stackTrace = StackTrace.empty]);
  final Object error;
  final StackTrace stackTrace;
}

Future<Result<T>> guard<T>(Future<T> Function() body) async {
  try {
    return Ok(await body());
  } catch (e, st) {
    return Err(e, st);
  }
}
```

### Typed repository with a fromJson factory

```dart
abstract interface class Identifiable {
  String get id;
}

abstract interface class JsonApi {
  Future<List<Map<String, Object?>>> getList(String path);
}

class Repository<T extends Identifiable> {
  Repository({required this.api, required this.path, required this.fromJson});

  final JsonApi api;
  final String path;
  final T Function(Map<String, Object?> json) fromJson; // T() is impossible, so inject a factory
  final _cache = <String, T>{};

  Future<List<T>> fetchAll() async {
    final rows = await api.getList(path);
    final items = rows.map(fromJson).toList();
    _cache.clear(); // drop rows the server no longer returns
    for (final item in items) {
      _cache[item.id] = item;
    }
    return items;
  }

  T? cached(String id) => _cache[id];
}

class Driver implements Identifiable {
  const Driver({required this.id, required this.name});
  factory Driver.fromJson(Map<String, Object?> json) =>
      Driver(id: json['id']! as String, name: json['name']! as String);

  @override
  final String id;
  final String name;
}

// Usage: Repository<Driver>(api: api, path: '/drivers', fromJson: Driver.fromJson);
```

### Typed ValueNotifier in a widget

```dart
class CounterView extends StatefulWidget {
  const CounterView({super.key});

  @override
  State<CounterView> createState() => _CounterViewState();
}

class _CounterViewState extends State<CounterView> {
  final _count = ValueNotifier<int>(0); // the type argument flows to the builder

  @override
  void dispose() {
    _count.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        ValueListenableBuilder<int>(
          valueListenable: _count,
          builder: (context, value, child) => Text('$value'), // value is int
        ),
        TextButton(onPressed: () => _count.value++, child: const Text('Add')),
      ],
    );
  }
}
```

### Either with two type parameters

```dart
sealed class Either<L, R> {
  const Either();
}

final class Left<L, R> extends Either<L, R> {
  const Left(this.value);
  final L value;
}

final class Right<L, R> extends Either<L, R> {
  const Right(this.value);
  final R value;
}

enum LoginFailure { wrongPassword, locked, network }

String message(Either<LoginFailure, String> result) => switch (result) {
  Left(value: LoginFailure.locked) => 'Account locked',
  Left(:final value) => 'Login failed: ${value.name}',
  Right(:final value) => 'Welcome, $value',
};
```

## Pitfalls and interview traps

> [!TRAP]
> "Dart generics are erased like Java's." They are not. Type arguments are reified, so `is List<int>` works, `<T>[]` creates a properly typed list, and you can print `T`. What you cannot do is construct `T` or call its static members.

> [!TRAP]
> Covariance makes `List<num> nums = <int>[]` legal, and `nums.add(1.5)` compiles. It throws a `TypeError` at runtime. This often appears when a `List<Subtype>` is passed to an API typed with the supertype that then writes into it.

> [!TRAP]
> `var cache = {};` is `Map<dynamic, dynamic>`, and every lookup returns `dynamic`, turning off type checking downstream. Write `final cache = <String, User>{};`.

> [!WARNING]
> Comparing `runtimeType` (`if (a.runtimeType == Driver)`) ignores subtypes, and logic based on `runtimeType.toString()` breaks on minified web and obfuscated builds. Use `is` checks or sealed types with `switch`.

> [!SENIOR]
> Generic abstractions pay off at boundaries and hurt in the middle. A typed `Result<T>`, `Repository<T>` or `Paginated<T>` reused across fifty features saves real code. A five-parameter generic base Bloc that every feature must extend usually does not: it couples features, produces unreadable errors, and makes onboarding slower. Prefer small generic building blocks composed per feature over deep generic hierarchies.

## Interview questions

### Q1. What are generics and why use them?

Generics parameterize classes, interfaces and functions over types so one implementation serves many types while the compiler still checks them. Without generics you would use `Object?` or `dynamic` and cast everywhere, moving errors to runtime. In Flutter they appear constantly: `Future<T>`, `Stream<T>`, `List<Widget>`, `ValueNotifier<T>`, `StatefulWidget`'s `State<T>`, `Provider<T>`, `BlocBuilder<B, S>`.

### Q2. What is the difference between a generic class and a generic method?

A generic class binds its type parameter when an instance is created, so the type is fixed for that object's lifetime, for example `Cache<User>`. A generic method binds its type parameter at each call, for example `decode<Trip>(json)`, and can live in a non-generic class or be top-level. Prefer a generic method when only one operation needs to vary, because it avoids forcing a type parameter onto every user of the class.

### Q3. What does "reified generics" mean, and how is that different from Java?

Type arguments are kept at runtime, so a `List<int>` knows it is a list of `int`. You can test `x is List<int>`, create `<T>[]`, check `item is T`, and the runtime rejects inserting a `String` into a `List<int>` at the point of the write. Java erases type arguments, so it cannot test `List<Integer>` at runtime and wrong writes cause failures later on read. Dart's choice costs a little memory per generic instance but gives soundness and better debugging.

### Q4. What are bounded and F-bounded type parameters?

A bound restricts what `T` can be and unlocks members of the bound on `T` values: `T extends num` lets you add `T`s. An F-bound mentions `T` in its own bound: `T extends Comparable<T>` lets `maxOf<T>` call `a.compareTo(b)` with both sides of type `T`. You see F-bounds in sorted collections, priority queues and fluent builder patterns.

### Q5. Are Dart generics covariant? What does that cost?

Yes, class type parameters are covariant: `List<int>` is a subtype of `List<num>`. Reading a `T` value is safe; writing is not, so the compiler inserts runtime checks on parameters that use the class type parameter, such as `add(E)`. (A field of type `void Function(T)` is the reverse case: reading it through the supertype can throw.) The cost is a small runtime check and the possibility of a `TypeError` instead of a compile error. Kotlin and C# solve this with declaration-site variance (`in` and `out`); Dart trades that precision for simpler code and does not have stable variance modifiers.

### Q6. How does Dart infer generic type arguments?

From context (downward), from arguments and elements (upward), or both. `List<double> prices = []` infers `<double>`. `[1, 2.5]` infers `List<num>`, the least upper bound. A call `max(1, 2)` from `dart:math` infers `T = int`. An empty literal with no context infers `dynamic`, which is the most common source of accidental `dynamic` in a codebase, so teams enable `strict-raw-types` and `strict-inference` in `analysis_options.yaml`.

### Q7. Can you create an instance of `T` inside a generic class?

No. `T()` and `T.fromJson()` are not allowed, because Dart has no way to guarantee that every possible `T` has such a constructor, and static members are not part of a type's interface. The idiomatic solution is to inject a factory: `T Function(Map<String, Object?>) fromJson`, passed as a constructor tear-off like `Driver.fromJson`. Code generators such as `json_serializable` with `genericArgumentFactories` follow the same idea.

### Q8. How would you model API results with generics?

A sealed `Result<T>` with `Ok<T>` and `Err<T>` subclasses, plus `map`, `fold` and maybe `flatMap`. Repositories return `Future<Result<Trip>>`, view models `switch` over it exhaustively, and errors become data instead of exceptions crossing layers. This matches the official Flutter architecture guide, which documents a sealed `Result` pattern for services and repositories, unwrapped with a `switch` in the view model. For multiple typed failures, `Either<Failure, T>` with a sealed or enum `Failure` makes error handling explicit.

### Q9. What is the difference between `Type` and a type parameter?

A type parameter like `T` is part of the static type system and can appear in signatures, bounds and `is` checks. A `Type` object is a runtime value representing a type; it supports equality and `toString` but cannot be used to construct objects or perform subtype checks. `a.runtimeType == Foo` is an exact match and misses subclasses, so `a is Foo` is almost always what you want.

### Q10. Design a generic in-memory cache with expiry. What are the design decisions?

Key and value type parameters (`Cache<K, V>`), a TTL per entry, a clock injected for testing, optional max size with LRU eviction using the default insertion-ordered `LinkedHashMap`, and a `getOrLoad(K key, Future<V> Function() loader)` that de-duplicates concurrent loads by caching the in-flight `Future`. Decisions to discuss: whether stale values are returned while refreshing, whether errors are cached, memory limits, and that the cache is per isolate. See Problem 1.

### Q11. Why does `ValueListenableBuilder<int>` need its type argument, and what happens without it?

The type argument flows to the builder, so `value` is typed `int`. If you omit it, inference usually picks it up from `valueListenable`, but if the notifier is declared loosely (`ValueNotifier` with no argument becomes `ValueNotifier<dynamic>`), the builder's `value` is `dynamic` and all checks vanish. Explicit type arguments on builders and providers make errors show up at compile time and document intent.

## Problem solving

### Problem 1: TTL cache with single-flight loading

Write `TtlCache<K, V>` with `getOrLoad(key, loader)` that returns a cached value if fresh, otherwise calls the loader, and makes concurrent callers for the same key share one load.

#### Solution

```dart
class _Entry<V> {
  _Entry(this.value, this.storedAt);
  final V value;
  final DateTime storedAt;
}

class TtlCache<K, V> {
  TtlCache({required this.ttl, this.maxEntries = 100, DateTime Function()? now})
      : _now = now ?? DateTime.now;

  final Duration ttl;
  final int maxEntries;
  final DateTime Function() _now; // injectable clock for tests
  final _entries = <K, _Entry<V>>{}; // insertion-ordered: oldest first
  final _inFlight = <K, Future<V>>{};

  Future<V> getOrLoad(K key, Future<V> Function() loader) {
    final entry = _entries.remove(key);
    if (entry != null && _isFresh(entry)) {
      _entries[key] = entry; // re-insert: marks as most recently used
      return Future.value(entry.value);
    }

    // Share one in-flight load between concurrent callers.
    final running = _inFlight[key];
    if (running != null) return running;

    late final Future<V> load;
    load = loader().then((value) {
      // Not stored if invalidate() was called while this load was running.
      if (identical(_inFlight[key], load)) _store(key, value);
      return value;
    }).whenComplete(() {
      // Keep the braces: `=> _inFlight.remove(key)` would return this same future,
      // whenComplete would wait for it, and the load would never complete.
      if (identical(_inFlight[key], load)) _inFlight.remove(key);
    });
    return _inFlight[key] = load; // errors are not cached
  }

  bool _isFresh(_Entry<V> entry) {
    final age = _now().difference(entry.storedAt);
    return !age.isNegative && age < ttl; // clock moved back: treat as stale
  }

  void _store(K key, V value) {
    _entries[key] = _Entry(value, _now());
    if (_entries.length > maxEntries) {
      _entries.remove(_entries.keys.first); // evict least recently used
    }
  }

  void invalidate(K key) {
    _entries.remove(key);
    _inFlight.remove(key); // the next call starts a new load
  }
}
```

Single-threaded isolates mean no locks are needed; the map of in-flight futures is enough. Errors propagate to all waiting callers and are not cached, so the next call retries. The classic bug here is `whenComplete(() => _inFlight.remove(key))`: `remove` returns the in-flight future, `whenComplete` waits for any future its callback returns, and the load waits for itself forever.

### Problem 2: Predict the output

```dart
void addAll<T>(List<T> target, List<T> source) => target.addAll(source);

void main() {
  final List<Object> objects = <String>['a'];
  addAll<Object>(objects, [1]);
  print(objects);
}
```

#### Solution

It throws a `TypeError` at runtime. `objects` is statically `List<Object>` but is really a `List<String>` because of covariance. The `addAll` call type-checks statically with `T = Object`, and the runtime covariance check on the parameter of `List<String>.addAll`, which needs an `Iterable<String>`, rejects the whole `List<Object>` argument. It would throw even if that list held only strings or was empty. The fix is to create the list with the type you intend to write: `<Object>['a']`.

## Recap

- Generic classes bind `T` per instance, generic methods per call.
- Bounds (`T extends num`) unlock members; F-bounds (`T extends Comparable<T>`) enable typed comparison.
- Dart generics are reified: `is List<int>`, `<T>[]`, `item is T` all work at runtime.
- You cannot call `T()` or static members on `T`; inject a factory.
- Classes are covariant in their type parameters; writes are checked at runtime and can throw `TypeError`.
- Function types: covariant returns, contravariant parameters.
- Avoid raw types and empty untyped literals; enable `strict-raw-types` and `strict-inference`.
- Practical generic types: `Result<T>`, `Either<L, R>`, `Repository<T>`, `Cache<K, V>`, typed notifiers.
