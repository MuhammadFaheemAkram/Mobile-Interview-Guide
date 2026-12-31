---
title: Output Prediction Puzzles
summary: Over thirty "what does this print" and "does it compile" Dart puzzles on the event loop, closures, const, equality, null safety, mixins, generics, records, streams and numbers.
level: advanced
tags: [dart, puzzles, event-loop, async, const, generics, records]
checked: 2026-12-23
---

## Overview

Output prediction is a favourite screening tool because it is fast and hard to bluff. The interviewer shows ten lines of Dart and asks what prints, in what order, or whether it compiles at all. A correct answer needs the actual rules of the language and the event loop, not intuition from JavaScript, Kotlin or Swift.

Each puzzle below has the code and a collapsed answer with the reason. Cover the answer, say your prediction out loud with the reason, then check. The reason matters more than the output: interviewers follow up with "why?" and "how would you fix it?".

Unless stated otherwise, the puzzles assume the Dart VM (Flutter on iOS and Android, or `dart run`). A few call out differences on the web.

## How it works under the hood

Five rules explain most of the puzzles. Learn them before you start.

**1. The event loop.** A Dart isolate runs one piece of code at a time. When the current synchronous code finishes, the loop drains the whole **microtask queue**, then takes one item from the **event queue** (timers, I/O, `Future(...)` callbacks), then drains microtasks again, and so on.

```mermaid
flowchart TD
  A["Run current synchronous code to completion"] --> B{"Microtask queue empty?"}
  B -- "No" --> C["Run next microtask"]
  C --> B
  B -- "Yes" --> D{"Event queue empty?"}
  D -- "No" --> E["Run next event: timer, I/O, Future callback"]
  E --> B
  D -- "Yes" --> F["Isolate idles or exits"]
```

| Construct | Where the callback goes |
| --- | --- |
| `print`, ordinary code | Runs now, synchronously |
| `Future.sync(f)` | `f` runs now, synchronously |
| `scheduleMicrotask(f)`, `Future.microtask(f)` | Microtask queue |
| `.then` on an already completed future | Microtask queue |
| Code after `await` | Microtask if the future is already complete (or the value is not a future); otherwise it runs when the future completes |
| `Future(f)`, `Future.delayed(d, f)`, `Timer` | Event queue, after the delay |

**2. An `async` function runs synchronously until its first `await`.** Calling it does not defer the body. Only the part after the first `await` is deferred.

**3. Equality.** `==` is identity unless the class overrides it. Lists, maps and sets do not override it. Records, strings, numbers and enums do have value equality. `const` expressions with the same value are **canonicalised**: they are the same object.

**4. Null-shorting.** In `a?.b.c`, if `a` is null the whole rest of the chain is skipped and the result is null. You do not need `?.` on every link after the first nullable one.

**5. Static dispatch for extensions, dynamic dispatch for methods.** Instance methods resolve on the runtime type. Extension methods resolve on the static type at compile time.

## Pitfalls and interview traps

> [!TRAP]
> **"`Future(() => ...)` with no delay runs immediately."** It does not. It schedules an event. Every microtask that is already queued, or queued before that event is reached, runs first.

> [!TRAP]
> **"Awaiting an already completed future continues synchronously."** It does not. `await` always suspends and resumes in a microtask, so microtasks queued earlier run before the code after `await`.

> [!TRAP]
> **"`const` and `final` both make a list unmodifiable."** `final` only stops reassigning the variable. The list itself is still growable. A `const` list is deeply immutable, and changing it throws at runtime, not at compile time.

> [!TRAP]
> **"Dart closures in a `for` loop all capture the last value, like old JavaScript."** A C-style `for` loop in Dart creates a fresh variable for each iteration, so each closure sees its own value.

> [!WARNING]
> Several puzzles show code that compiles but throws at runtime: adding to a `const` list, adding a `double` to a `List<num>` that is really a `List<int>`, listening twice to a single-subscription stream. These are exactly the bugs that reach production, so explain the fix every time.

> [!SENIOR]
> After giving the output, connect the puzzle to a real failure. "This is why a `FutureBuilder` that creates its future in `build` refires", "this is why our analytics IDs broke on the web build", "this is why we enable `unawaited_futures`". Interviewers use puzzles to test whether you can turn a language rule into a production lesson, and naming the lint or test that prevents it is the strongest answer.

## Interview questions

### Q1. In what order do synchronous code, microtasks and events run?

Synchronous code runs to completion first. Then the loop drains the entire microtask queue. Then it processes one event from the event queue, drains microtasks again, and repeats. So `print` beats `scheduleMicrotask`, which beats `Future(...)` and `Timer`. The practical consequence is that a long chain of microtasks can starve the event queue, which delays input handling and frames.

### Q2. Why does the code after `await` run later even when the future is already complete?

Because the language specifies that `await` always suspends the function and resumes it asynchronously, in a microtask. This keeps the ordering predictable: code after an `await` never runs in the same synchronous slice as the code before it. A function that sometimes resumes synchronously and sometimes not would be a source of ordering bugs.

### Q3. How do you explain "Dart passes objects by reference" correctly?

Dart passes references by value. The function receives a copy of the reference, so it can mutate the object the reference points to, but reassigning the parameter only changes the local copy. The caller's variable still points to the original object.

## Problem solving

### Puzzle 1: Sync, microtask and event

What does this print?

```dart
import 'dart:async';

void main() {
  print('A');
  Future(() => print('B'));
  scheduleMicrotask(() => print('C'));
  Future.microtask(() => print('D'));
  Future.value(1).then((_) => print('E'));
  print('F');
}
```

#### Answer

`A F C D E B`.

`A` and `F` are synchronous. `C` and `D` are microtasks in the order they were scheduled. `Future.value(1)` is already complete, so its `then` callback is scheduled as a microtask when `then` is called, which is after `C` and `D`. `B` is an event, so it runs only after the microtask queue is empty.

### Puzzle 2: An async function before its first await

What does this print?

```dart
Future<void> work() async {
  print('2');
  await null;
  print('4');
}

void main() {
  print('1');
  work();
  print('3');
}
```

#### Answer

`1 2 3 4`.

Calling an `async` function runs its body synchronously until the first `await`, so `2` prints before `work()` returns. `await null` suspends the function. `main` continues with `3`, and `4` prints in a later microtask.

### Puzzle 3: Future.sync, Future.delayed and Future

What does this print?

```dart
void main() {
  Future.delayed(Duration.zero, () => print('delayed'));
  Future(() => print('future'));
  Future.sync(() => print('sync'));
  print('main');
}
```

#### Answer

`sync main delayed future`.

`Future.sync` runs its callback immediately, so `sync` prints first. `Future.delayed(Duration.zero, ...)` and `Future(...)` both create zero-duration timers, which run in the order they were created, after the synchronous code.

### Puzzle 4: Awaiting a completed future

What does this print?

```dart
import 'dart:async';

Future<void> main() async {
  scheduleMicrotask(() => print('micro'));
  await Future.value(0);
  print('after await');
}
```

#### Answer

`micro` then `after await`.

The future is already complete, but `await` still suspends and resumes in a microtask. That microtask is queued after the one scheduled on the first line, so `micro` runs first.

### Puzzle 5: Microtasks scheduled from an event

What does this print?

```dart
import 'dart:async';

void main() {
  Future(() {
    print('event 1');
    scheduleMicrotask(() => print('micro from event 1'));
  });
  Future(() => print('event 2'));
  scheduleMicrotask(() => print('micro'));
}
```

#### Answer

`micro`, `event 1`, `micro from event 1`, `event 2`.

The microtask queue drains before the first event. Inside `event 1`, a new microtask is scheduled. After each event the loop drains microtasks again, so `micro from event 1` runs before `event 2`.

### Puzzle 6: Forgetting to await inside try

What does this print?

```dart
Future<void> fails() async => throw Exception('boom');

Future<void> main() async {
  try {
    fails(); // No await.
  } catch (e) {
    print('caught');
  }
  print('end');
}
```

#### Answer

`end`, then the program reports an uncaught `Exception: boom`. `caught` is never printed.

Without `await`, `fails()` returns a future that completes with an error later. The `try` block has already finished, so the `catch` cannot see it. The error is unhandled. The fix is `await fails();`. The `unawaited_futures` lint catches this class of bug.

### Puzzle 7: Future.wait and errors

What does this print?

```dart
Future<int> ok(int v, int ms) => Future.delayed(Duration(milliseconds: ms), () {
      print('done $v');
      return v;
    });

Future<int> fail() =>
    Future.delayed(const Duration(milliseconds: 10), () => throw StateError('boom'));

Future<void> main() async {
  try {
    final results = await Future.wait([ok(1, 50), fail(), ok(2, 5)]);
    print(results);
  } catch (e) {
    print('caught $e');
  }
}
```

#### Answer

`done 2`, `done 1`, `caught Bad state: boom`.

By default `Future.wait` uses `eagerError: false`: it waits for every future to finish, then completes with the first error. The other futures are never cancelled; Dart futures cannot be cancelled. With `eagerError: true`, the output becomes `done 2`, `caught Bad state: boom`, `done 1`, because the returned future fails as soon as the error arrives while `ok(1, 50)` keeps running. For records of futures, `(f1, f2).wait` throws a `ParallelWaitError` that carries both the values and the errors.

### Puzzle 8: Closures in a for loop

What does this print?

```dart
void main() {
  final fns = <void Function()>[];
  for (var i = 0; i < 3; i++) {
    fns.add(() => print(i));
  }
  var j = 0;
  for (; j < 3; j++) {
    fns.add(() => print(j));
  }
  for (final f in fns) {
    f();
  }
}
```

#### Answer

`0 1 2 3 3 3`.

A variable declared in the `for` initialiser is fresh for each iteration, so each closure captures its own `i`. `j` is declared outside the loop, so every closure captures the same variable, which is `3` by the time they run.

### Puzzle 9: const canonicalisation

What does this print?

```dart
void main() {
  const a = [1, 2];
  const b = [1, 2];
  final c = [1, 2];
  print(identical(a, b));
  print(identical(a, c));
  print(a == c);
}
```

#### Answer

`true false false`.

Equal `const` values are canonicalised into one object, so `a` and `b` are identical. `c` is a new list at runtime. List `==` is identity, so `a == c` is false even though the contents match. Use `listEquals` from Flutter's foundation library or `ListEquality` from `package:collection` to compare contents.

### Puzzle 10: const constructors without const

What does this print?

```dart
class Point {
  const Point(this.x, this.y);
  final int x;
  final int y;
}

void main() {
  print(identical(const Point(1, 2), const Point(1, 2)));
  print(identical(Point(1, 2), Point(1, 2)));
  print(Point(1, 2) == Point(1, 2));
}
```

#### Answer

`true false false`.

A `const` constructor only produces a canonical constant when it is invoked in a const context. Without `const`, each call creates a new object. `Point` does not override `==`, so equality is identity. This is also why `const` matters for widgets: a const widget instance is the same object on every build, so Flutter can skip rebuilding it.

### Puzzle 11: final vs const list mutation

Which lines fail, and how?

```dart
void main() {
  final a = [1, 2];
  a.add(3); // Line 1
  // a = [4]; // Line 2
  const b = [1, 2];
  b.add(3); // Line 3
  print(a);
}
```

#### Answer

Line 1 is fine: `final` stops reassignment, not mutation. Line 2, if uncommented, is a compile-time error because a `final` variable cannot be reassigned. Line 3 compiles, because the static type of `b` is `List<int>`, but it throws `UnsupportedError` at runtime because a const list is unmodifiable. As written, the program throws at line 3 before printing. For a runtime unmodifiable copy, use `List.unmodifiable(a)`.

### Puzzle 12: const with a runtime value

Does this compile?

```dart
void main() {
  final now = DateTime.now();
  const start = DateTime.now();
  const dates = [now];
  print('$start $dates');
}
```

#### Answer

No, it has two compile-time errors. A `const` variable must be initialised with a constant expression. `DateTime.now()` is a runtime call, and `now` is a runtime value, so neither can appear in a const context. Use `final` for both.

### Puzzle 13: late final not initialised

What happens?

```dart
class Config {
  late final String baseUrl;
}

void main() {
  final config = Config();
  print(config.baseUrl);
}
```

#### Answer

It compiles, then throws `LateInitializationError` saying the field `baseUrl` has not been initialised. If you assign it twice, the second assignment also throws `LateInitializationError`, because a `late final` field without an initialiser can be set only once. `late` moves the null-safety check from compile time to runtime, which is why it should be used sparingly.

### Puzzle 14: Lazy late locals and statics

What does this print?

```dart
class Settings {
  static final value = _load();
  static int _load() {
    print('loading');
    return 42;
  }
}

int compute() {
  print('computing');
  return 7;
}

void main() {
  late final local = compute();
  print('start');
  print(Settings.value);
  print(Settings.value);
  print(local);
}
```

#### Answer

`start`, `loading`, `42`, `42`, `computing`, `7`.

Static fields and top-level variables are initialised lazily on first access, and only once. A `late` local with an initialiser is also lazy: `compute()` runs only when `local` is first read, not where it is declared.

### Puzzle 15: Null-shorting

What does this print?

```dart
class Address {
  Address(this.city);
  final String city;
}

class User {
  User(this.address);
  final Address address;
}

void main() {
  User? user;
  print(user?.address.city);
  print(user?.address.city.length ?? -1);
  user = User(Address('Lahore'));
  print(user.address.city);
}
```

#### Answer

`null`, `-1`, `Lahore`.

When `user` is null, `?.` short-circuits the entire chain, so `.address.city` is never evaluated and no error occurs, even though those links are not null-aware. After the assignment, flow analysis promotes the local `user` to `User`, so plain `.` access compiles.

### Puzzle 16: Cascades

What does this print, and which line does not compile?

```dart
void main() {
  final list = [3, 1, 2]..sort();
  print(list);
  final word = 'dart'..toUpperCase();
  print(word);
  // print([3, 1, 2].sort());
}
```

#### Answer

`[1, 2, 3]` and `dart`.

A cascade evaluates the method for its side effect and returns the original receiver. `sort()` mutates the list, so the cascade is useful there. `toUpperCase()` returns a new string, which the cascade discards, so `word` is still `dart`. The commented line does not compile: `sort()` returns `void`, and a `void` value cannot be passed to `print`.

### Puzzle 17: Mixin order

What does this print?

```dart
class Base {
  String hi() => 'Base';
}

mixin A on Base {
  @override
  String hi() => 'A>${super.hi()}';
}

mixin B on Base {
  @override
  String hi() => 'B>${super.hi()}';
}

class C extends Base with A, B {}

void main() {
  print(C().hi());
}
```

#### Answer

`B>A>Base`.

Mixins are applied left to right, each creating a new superclass layer: `Base`, then `Base with A`, then `Base with A, B`, then `C`. The last mixin is the closest to `C`, so `B.hi` runs first, and its `super` is `A`, whose `super` is `Base`. This is **mixin linearisation**, and it is how Flutter composes binding mixins such as `WidgetsFlutterBinding`.

### Puzzle 18: Generic covariance

What does this print, and what happens on the last line?

```dart
void main() {
  print(<int>[1, 2] is List<num>);
  var untyped = [];
  print(untyped is List<int>);
  List<num> nums = <int>[1, 2];
  print(nums is List<int>);
  nums.add(1.5);
}
```

#### Answer

`true`, `false`, `true`, then a runtime `TypeError` on `nums.add(1.5)`.

Dart generics are covariant, so a `List<int>` is a `List<num>`. An empty literal with no type context is a `List<dynamic>`, which is not a `List<int>`. Generics are reified, so `nums` still knows it is a `List<int>` at runtime. The `add` compiles because the static type is `List<num>`, but the runtime check rejects a `double`. This is the price of covariant generics: some type errors move to runtime.

### Puzzle 19: Records equality

What does this print?

```dart
void main() {
  final a = (1, name: 'x');
  final b = (1, name: 'x');
  print(a == b);
  print((x: 1, y: 2) == (y: 2, x: 1));
  print((1, 2) == (2, 1));
  print(([1], 2) == ([1], 2));
}
```

#### Answer

`true true false false`.

Records have structural equality: same shape and equal fields. Named fields are matched by name, so their written order does not matter. Positional fields are matched by position. The last record contains two different list objects, and list `==` is identity, so the records are not equal.

### Puzzle 20: Switch exhaustiveness

Does this compile?

```dart
sealed class Shape {}

class Circle extends Shape {
  Circle(this.radius);
  final double radius;
}

class Square extends Shape {
  Square(this.side);
  final double side;
}

class Triangle extends Shape {}

double area(Shape shape) => switch (shape) {
      Circle(:final radius) => 3.14159 * radius * radius,
      Square(:final side) => side * side,
    };
```

#### Answer

No. It is a compile-time error: the switch expression is not exhaustive because `Triangle` is not handled. Because `Shape` is `sealed`, the compiler knows every direct subtype in the library and checks coverage. This is the main benefit of sealed classes for state: adding a new state breaks the build in every switch that forgets it. If `Shape` were a plain `abstract class`, the compiler could not know all subtypes, and you would need a wildcard `_` case. Switch statements over sealed types and enums must also be exhaustive in Dart 3.

### Puzzle 21: Single-subscription streams

What happens?

```dart
import 'dart:async';

void main() {
  final controller = StreamController<int>();
  controller.stream.listen((v) => print('first $v'));
  controller.stream.listen((v) => print('second $v'));
  controller.add(1);
}
```

#### Answer

The second `listen` throws `StateError: Bad state: Stream has already been listened to.` A default `StreamController` creates a single-subscription stream, which allows exactly one listener for its lifetime. Use `StreamController.broadcast()` for multiple listeners, or expose one stream and share it through a state holder.

### Puzzle 22: Buffered vs dropped events

What does this print?

```dart
import 'dart:async';

Future<void> main() async {
  final single = StreamController<int>();
  single.add(1);
  single.stream.listen((v) => print('single $v'));

  final broadcast = StreamController<int>.broadcast();
  broadcast.add(1);
  broadcast.stream.listen((v) => print('broadcast $v'));
  broadcast.add(2);

  await Future<void>.delayed(Duration.zero);
}
```

#### Answer

`single 1` and `broadcast 2`. `broadcast 1` is never printed.

A single-subscription controller buffers events until it has a listener, so the early `1` is delivered. A broadcast controller does not buffer: events added with no listeners are dropped. This is why a late subscriber to a broadcast stream misses the current state, and why state holders usually expose a current value as well as a stream.

### Puzzle 23: References passed by value

What does this print?

```dart
void mutate(List<int> list) => list.add(4);

void reassign(List<int> list) {
  list = [9];
}

void increment(int n) {
  n++;
}

void main() {
  final nums = [1, 2, 3];
  var count = 0;
  mutate(nums);
  reassign(nums);
  increment(count);
  print(nums);
  print(count);
}
```

#### Answer

`[1, 2, 3, 4]` and `0`.

The function gets a copy of the reference. Mutating the object through it is visible to the caller. Reassigning the parameter only changes the local copy. `int` values are immutable, so `n++` only changes the local parameter.

### Puzzle 24: Static vs instance members

What does this print, and which line does not compile?

```dart
class Counter {
  static int total = 0;
  int count = 0;

  void tap() {
    count++;
    total++;
  }
}

void main() {
  final a = Counter()
    ..tap()
    ..tap();
  final b = Counter()..tap();
  print('${a.count} ${b.count} ${Counter.total}');
  // print(a.total);
}
```

#### Answer

`2 1 3`.

`count` belongs to each instance; `total` is shared by the class. The commented line does not compile: Dart does not allow access to a static member through an instance. It must be `Counter.total`.

### Puzzle 25: String interpolation of objects

What does this print?

```dart
class User {
  User(this.name);
  final String name;
}

class Admin {
  Admin(this.name);
  final String name;

  @override
  String toString() => 'Admin($name)';
}

void main() {
  final user = User('Ann');
  print('Hi $user');
  print('Hi $user.name');
  print('Hi ${user.name}');
  print('Hi ${Admin('Bo')}');
}
```

#### Answer

`Hi Instance of 'User'`, `Hi Instance of 'User'.name`, `Hi Ann`, `Hi Admin(Bo)`.

Interpolation calls `toString()`. The default is `Instance of 'TypeName'`. `$user.name` interpolates only the identifier `user`; `.name` is literal text. Use `${...}` for any expression. In an obfuscated release build, type names in the default `toString` are obfuscated too, so never rely on `runtimeType.toString()` or the default `toString` for logic or analytics.

### Puzzle 26: Integer division and modulo

What does this print?

```dart
void main() {
  print(7 / 2);
  print(7 ~/ 2);
  print(-7 ~/ 2);
  print(-7 % 2);
  print((-7).remainder(2));
  print(-7.abs());
  print(7 / 0);
}
```

#### Answer

`3.5`, `3`, `-3`, `1`, `-1`, `-7`, `Infinity`.

`/` always returns a `double`. `~/` is integer division that truncates toward zero. `%` returns a non-negative result for a positive divisor, while `remainder` keeps the sign of the dividend. `-7.abs()` parses as `-(7.abs())` because member access binds tighter than unary minus, so it prints `-7`. `/` converts both operands to `double`, so `7 / 0` gives `Infinity`; `7 ~/ 0` would throw at runtime instead.

### Puzzle 27: int overflow and precision on native vs web

What does this print on the Dart VM, and on the web when compiled to JavaScript?

```dart
void main() {
  var n = 9007199254740992; // 2^53
  print(n + 1);
}
```

#### Answer

On the VM, `9007199254740993`. On the web compiled to JavaScript, `9007199254740992`.

Native Dart `int` is a 64-bit two's complement integer, so it is exact up to 2^63 - 1 and then wraps around on overflow: the maximum value plus one becomes the minimum value. When compiled to JavaScript, `int` is a JavaScript number, a 64-bit double, so integers are exact only up to 2^53 and `n + 1` is rounded back. Bitwise operators there work on 32-bit values. Integer literals that cannot be represented exactly in JavaScript are compile errors on that target. Compiling to WebAssembly keeps 64-bit integer semantics. In practice, IDs from a backend that exceed 2^53 should be strings.

### Puzzle 28: List.filled with a mutable value

What does this print?

```dart
void main() {
  final grid = List.filled(3, <int>[]);
  grid[0].add(1);
  print(grid);

  final fixed = List.generate(3, (_) => <int>[]);
  fixed[0].add(1);
  print(fixed);
}
```

#### Answer

`[[1], [1], [1]]` then `[[1], [], []]`.

`List.filled` puts the same object in every slot. All three rows are one list. `List.generate` calls the function for each index, creating separate lists.

### Puzzle 29: Lazy iterables run again

What does this print?

```dart
void main() {
  final doubled = [1, 2, 3].map((x) {
    print('map $x');
    return x * 2;
  });
  print('before');
  print(doubled.first);
  print(doubled.toList());
}
```

#### Answer

`before`, `map 1`, `2`, `map 1`, `map 2`, `map 3`, `[2, 4, 6]`.

`map` returns a lazy `Iterable`. Nothing runs until it is consumed. `first` evaluates only the first element. `toList()` iterates again from the start, so the mapping function runs again for element 1. If the function is expensive or has side effects, call `toList()` once and reuse the list. In Flutter, a lazy iterable stored in state and iterated in `build` re-runs on every rebuild.

### Puzzle 30: Extension methods use the static type

What does this print?

```dart
extension on Object {
  String describe() => 'object';
}

extension on String {
  String describe() => 'string';
}

void main() {
  Object value = 'hi';
  print(value.describe());
  print('hi'.describe());
}
```

#### Answer

`object` then `string`.

Extension methods are resolved at compile time from the static type. `value` is declared as `Object`, so the `Object` extension applies even though the runtime value is a `String`. When several extensions apply, the most specific one wins, so a `String` expression uses the `String` extension. If the receiver were `dynamic`, no extension would apply at all and the call would fail at runtime with `NoSuchMethodError`.

### Puzzle 31: Custom == without hashCode

What does this print?

```dart
class Tag {
  Tag(this.name);
  final String name;

  @override
  bool operator ==(Object other) => other is Tag && other.name == name;
}

void main() {
  print(Tag('a') == Tag('a'));
  print({Tag('a'), Tag('a')}.length);
}
```

#### Answer

`true`, then in practice `2`.

`==` is overridden, but `hashCode` is not, so two equal tags have different identity-based hash codes. A hash set looks up by hash first and never compares them, so both are stored. The rule is: if you override `==`, override `hashCode` with the same fields, for example `name.hashCode` for one field or `Object.hash(a, b)` for several (`Object.hash` needs at least two arguments). Records, `Equatable`, or code generation such as `freezed` do this for you.

## Recap

- Order of execution: synchronous code, then all microtasks, then one event, then all microtasks again.
- An `async` function runs synchronously until its first `await`; `await` never continues synchronously, even on a completed future.
- `Future.wait` waits for all futures by default and reports the first error; nothing is cancelled.
- `for (var i ...)` gives each closure its own `i`; a variable declared outside the loop is shared.
- Equal `const` values are one canonical object; list and map `==` is identity; records compare structurally.
- `final` blocks reassignment, `const` makes the value deeply immutable, and mutating a const list throws at runtime.
- `?.` short-circuits the whole chain; cascades return the receiver, not the method result.
- Mixins linearise left to right, so the last mixin's method runs first.
- Generics are covariant and reified, so some type errors appear only at runtime.
- Native `int` is 64-bit and wraps; JavaScript-compiled `int` is exact only to 2^53; Wasm keeps 64-bit semantics.
