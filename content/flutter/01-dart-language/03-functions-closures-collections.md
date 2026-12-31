---
title: Functions, Closures & Collections
summary: First-class functions, parameters, tear-offs, closure capture, generators, lazy Iterables, collection literals, and the cost of each collection type.
level: core
tags: [dart, functions, closures, generators, iterable, collections, complexity]
checked: 2026-12-23
---

## Overview

Functions in Dart are objects, closures capture variables by reference, and most collection methods return **lazy** `Iterable`s. Those three facts explain a large share of real bugs: callbacks that see a later value than expected, `map` side effects that never run, a filtered list recomputed on every access, and `List.filled` sharing one object across all slots.

Interviewers use this topic to check whether you can write clean functional-style Dart and whether you know what it costs. At senior level, expect questions on complexity (`List.contains` versus `Set.contains`), ordering guarantees of `Map`, and when to reach for `typed_data` or a `Queue`.

## How it works under the hood

### Functions are objects

Every function, method and closure is an instance of a function type such as `int Function(String)`. You can store them in variables, pass them as arguments and return them. A **tear-off** is a reference to an existing function or method without calling it: `print`, `list.add`, `Uri.parse`, and, since Dart 2.15, constructors (`Text.new`, `User.fromJson`). A method tear-off binds the receiver, so `list.add` remembers which list.

Equality of tear-offs: tearing off the same static function or the same method on the same receiver yields equal objects, which matters when you add and later remove a listener. A new **closure literal** (`() => doThing()`) is a new object every time it is evaluated, so `removeListener(() => doThing())` removes nothing.

### Parameters

| Kind | Syntax | Notes |
| --- | --- | --- |
| Required positional | `f(int a)` | Order matters |
| Optional positional | `f(int a, [int b = 0])` | Must come after required positional |
| Named | `f({required int a, int b = 0, int? c})` | Order-free at call site; `required`, default, or nullable |

You cannot mix optional positional and named parameters in one function. Default values must be compile-time constants. Since Dart 2.17, named arguments can be placed anywhere in the argument list, even before positional ones, so `Text(style: heading, 'Hello')` is legal.

### Closures and captured variables

A **closure** is a function that refers to variables from its enclosing scope. Dart captures the **variable**, not a snapshot of its value. If the variable changes after the closure is created, the closure sees the new value.

Loops are the classic case. In Dart, a `for (var i = 0; ...)` loop and a `for (final x in items)` loop create a **fresh variable per iteration**, so closures created in the loop each see their own `i`. This is the opposite of JavaScript's `var`, which has one function-scoped variable shared by every iteration (JavaScript's `let` behaves like Dart).

### Generators

- `sync*` functions return a lazy `Iterable<T>`. Each `yield` produces the next element when the consumer asks for it.
- `async*` functions return a `Stream<T>`. `yield` emits an event; `await` can pause between events.
- `yield*` delegates to another iterable or stream.

Nothing in a `sync*` body runs until something iterates the result.

### Iterable laziness

`Iterable` is the abstraction for "something you can walk". `List`, `Set` and `Map.keys` are iterables. Methods like `map`, `where`, `expand`, `skip`, `take` and `followedBy` return **lazy views**: they store the source and the function, and do the work only when iterated. Iterate twice, pay twice. Call `toList()` or `toSet()` to materialize.

`length`, `last`, and `elementAt(i)` on a filtered or generated iterable (`where`, `expand`, `sync*`) walk it, so they are O(n). On a `List` they are O(1). `map` over a `List` is a special case: its `length` comes straight from the source list without calling your function, and `last` and `elementAt(i)` call it for one element only.

### Collection types

```mermaid
flowchart TD
  A["Iterable"] --> B["List - indexed, ordered"]
  A --> C["Set - unique elements"]
  A --> D["Queue - double ended"]
  E["Map - key to value"] --> F["LinkedHashMap - default, insertion order"]
  E --> G["HashMap - no order guarantee"]
  E --> H["SplayTreeMap - sorted keys"]
  C --> I["LinkedHashSet - default"]
  C --> J["HashSet"]
  C --> K["SplayTreeSet"]
```

- `{}` and `Map()` create a `LinkedHashMap`, which **preserves insertion order**. `{1, 2}` and `Set()` create a `LinkedHashSet`. The core library documents this order, so iterating a JSON-decoded map gives keys in document order (one exception: under dart2js, integer-like keys such as `"10"` come first, because the decoded JavaScript object orders them that way).
- `HashMap` and `HashSet` (from `dart:collection`) make no ordering promise. Do not expect them to be faster: the VM's default map is a compact hash table and often performs better, so measure before switching.
- `SplayTreeMap`/`SplayTreeSet` keep keys sorted by a comparator; operations are O(log n) amortized, and recently accessed keys are fast.
- `Queue` (default implementation `ListQueue`, a circular buffer) gives O(1) `addFirst`, `addLast`, `removeFirst`, `removeLast`.
- `dart:typed_data` provides `Uint8List`, `Int32List`, `Float64List`, `ByteData` and friends: fixed-length, contiguous, unboxed storage. Use them for image bytes, audio buffers and binary protocols. They also transfer efficiently between isolates.

### Complexity of common operations

| Operation | `List` | `Set` (hash) | `Map` (hash) | `SplayTreeMap` | `Queue` |
| --- | --- | --- | --- | --- | --- |
| Index / key lookup | O(1) | n/a | O(1) average | O(log n) | O(1) via `elementAt` (`ListQueue`) |
| `contains` / `containsKey` | O(n) | O(1) average | O(1) average | O(log n) | O(n) |
| Add at end | O(1) amortized | O(1) average | O(1) average | O(log n) | O(1) |
| Add or remove at front | O(n) | n/a | n/a | n/a | O(1) |
| Remove by value | O(n) | O(1) average | O(1) average by key | O(log n) | O(n) |
| `sort` | O(n log n) | n/a | n/a | always sorted | n/a |
| `length` | O(1) | O(1) | O(1) | O(1) | O(1) |

`Map.containsValue` is O(n) for every map type.

### Unmodifiable collections

| API | Copy or view | Reflects later changes to the source |
| --- | --- | --- |
| `List.unmodifiable(src)` | Copy | No |
| `UnmodifiableListView(src)` (`dart:collection`) | View | Yes |
| `const [...]` | Compile-time constant | n/a |
| `List.of(src)` / `[...src]` | Mutable copy | No |

Exposing `UnmodifiableListView(_items)` from a repository or notifier gives callers read access without letting them mutate your internal state.

## Code examples

### Parameters, defaults and tear-offs

```dart
String greet(String name, {String greeting = 'Hello', bool shout = false}) {
  final text = '$greeting, $name';
  return shout ? text.toUpperCase() : text;
}

String pad(String s, [int width = 10, String fill = ' ']) => s.padRight(width, fill);

class User {
  const User(this.name);
  User.fromJson(Map<String, Object?> json) : name = json['name'] as String;
  final String name;
}

void main() {
  print(greet('Ali', shout: true));
  print(pad('id', 6, '.'));

  final names = ['Sara', 'Omar'];
  names.forEach(print); // static function tear-off
  final users = names.map(User.new).toList(); // constructor tear-off
  final parsed = [
    {'name': 'Zara'},
  ].map(User.fromJson).toList(); // named constructor tear-off
  print('${users.length} ${parsed.first.name}');
}
```

### Closure capture and the loop question

```dart
void main() {
  final callbacks = <void Function()>[];

  for (var i = 0; i < 3; i++) {
    callbacks.add(() => print(i)); // fresh i per iteration
  }
  for (final cb in callbacks) {
    cb(); // prints 0, 1, 2
  }

  var shared = 0;
  final readers = <int Function()>[];
  for (var j = 0; j < 3; j++) {
    shared = j;
    readers.add(() => shared); // captures the single variable `shared`
  }
  print(readers.map((r) => r()).toList()); // [2, 2, 2]
}
```

### A counter factory: closures hold state

```dart
int Function() makeCounter() {
  var count = 0; // lives as long as the returned closure does
  return () => ++count;
}

void main() {
  final a = makeCounter();
  final b = makeCounter();
  print([a(), a(), b()]); // [1, 2, 1]: each closure has its own count
}
```

### Higher-order functions: debounce

```dart
import 'dart:async';

/// Returns a function that only runs [action] after [delay] of silence.
/// In a widget, keep the Timer in a field instead so dispose() can cancel it.
void Function(T) debounce<T>(Duration delay, void Function(T) action) {
  Timer? timer;
  return (T value) {
    timer?.cancel(); // closure captures and updates timer
    timer = Timer(delay, () => action(value));
  };
}

void main() {
  final search = debounce<String>(
    const Duration(milliseconds: 300),
    (q) => print('search $q'),
  );
  search('f');
  search('fl');
  search('flutter'); // only this one prints
}
```

### Generators

```dart
Iterable<int> naturals() sync* {
  var n = 0;
  while (true) {
    yield n++; // infinite but lazy: only computes what is consumed
  }
}

Stream<int> countdown(int from) async* {
  for (var i = from; i >= 0; i--) {
    await Future<void>.delayed(const Duration(seconds: 1));
    yield i;
  }
}

Iterable<String> paths(List<String> roots) sync* {
  for (final r in roots) {
    yield r;
    yield* ['$r/a', '$r/b']; // delegate to another iterable
  }
}

void main() {
  print(naturals().where((n) => n.isEven).take(3).toList()); // [0, 2, 4]
  print(paths(['x']).toList()); // [x, x/a, x/b]
}
```

### Lazy Iterable gotcha

```dart
void main() {
  var calls = 0;
  final source = [1, 2, 3];
  final big = source.where((n) {
    calls++;
    return n > 1;
  }); // nothing runs yet

  print(calls); // 0
  print(big.length); // 2: walks the iterable, calls is now 3
  print(big.toList()); // [2, 3]: walks again, calls is now 6
  print(calls); // 6

  final cached = source.where((n) => n > 1).toList(); // materialize once
  print(cached.length); // 2: O(1), the filter does not run again
}
```

### map, where, fold, reduce, expand

```dart
class LineItem {
  const LineItem(this.name, this.priceCents, this.qty, this.tags);
  final String name;
  final int priceCents;
  final int qty;
  final List<String> tags;
}

void main() {
  const items = [
    LineItem('Coffee', 450, 2, ['drink']),
    LineItem('Bagel', 300, 1, ['food', 'vegan']),
  ];

  final total = items.fold<int>(0, (sum, i) => sum + i.priceCents * i.qty);
  final names = items.where((i) => i.qty > 1).map((i) => i.name).toList();
  final allTags = items.expand((i) => i.tags).toSet(); // flatten + dedupe
  final maxPrice = items.map((i) => i.priceCents).reduce((a, b) => a > b ? a : b);

  print('$total $names $allTags $maxPrice'); // 1200 [Coffee] {drink, food, vegan} 450
}
```

### Collection if, for and spread in Flutter

```dart
Widget buildActions({required bool isAdmin, required List<String> tags, Widget? badge}) {
  return Row(
    children: [
      const Icon(Icons.person),
      if (isAdmin) const Icon(Icons.shield), // collection if
      for (final t in tags) Chip(label: Text(t)), // collection for
      ?badge, // null-aware element (Dart 3.8)
      ...tags.isEmpty ? [const Text('No tags')] : const <Widget>[], // spread
    ],
  );
}
```

### Choosing the right map

```dart
import 'dart:collection';

void main() {
  final ordered = {'b': 2, 'a': 1}; // LinkedHashMap
  print(ordered.keys); // (b, a): insertion order

  final sorted = SplayTreeMap<String, int>.from(ordered);
  print(sorted.keys); // (a, b): sorted

  final lru = LinkedHashMap<String, String>(); // ordering helps build an LRU
  lru['x'] = '1';

  final queue = Queue<int>()
    ..addLast(1)
    ..addFirst(0); // O(1) at both ends
  print(queue); // {0, 1}
}
```

## Pitfalls and interview traps

> [!TRAP]
> `List.filled(3, <int>[])` creates **one** list and puts the same reference in all three slots. Adding to `grid[0]` changes every row. Use `List.generate(3, (_) => <int>[])` to get distinct objects.

> [!TRAP]
> `reduce` throws `StateError` on an empty iterable. `fold` takes an initial value, works on empty input and can return a different type. Default to `fold` unless the collection is guaranteed non-empty.

> [!TRAP]
> "Closures capture values." They capture variables. Per-iteration loop variables make the `0, 1, 2` loop work in Dart, but a variable declared outside the loop is shared and every closure sees its final value.

> [!WARNING]
> Side effects inside `map` or `where` never run if the result is never iterated, and run again every time it is iterated. Use `for` loops for side effects, and `toList()` once when you need a stable result, especially inside `build`.

> [!TRAP]
> `removeListener(() => _onChange())` removes nothing, because each closure literal is a new object. Store the callback in a field or use a method tear-off (`_onChange`), which compares equal for the same receiver.

> [!SENIOR]
> In performance reviews of Flutter code, collection misuse shows up more than exotic issues: `list.contains` inside `itemBuilder`, `where(...).length` recomputed on every build, `toList()` copies of large lists in every state emission, and sorting in `build`. Precompute derived collections in the view model when the source changes, index by ID with a `Map`, and keep `build` to reads.

## Interview questions

### Q1. What does "functions are first-class" mean in Dart?

Functions are objects with a type like `bool Function(int)`. You can assign them to variables, store them in collections, pass them as arguments, and return them from other functions. That enables callbacks (`onPressed`), higher-order collection APIs (`map`, `where`), strategy objects without classes, and factories like debounce. Methods and constructors can be torn off and passed as values, for example `items.map(User.fromJson)`.

### Q2. Positional, optional positional and named parameters: when do you use each?

Required positional for one or two obvious arguments (`max(a, b)`). Optional positional in brackets for trailing arguments with sensible defaults, rarely used in modern APIs. Named parameters for anything with more than two arguments or any boolean flag, because `send(retry: true)` is readable and `send(true)` is not. Named parameters are `required`, have a constant default, or are nullable. You cannot have optional positional and named parameters in the same signature. Flutter's widget APIs are almost entirely named for readability and evolvability: adding a new named parameter with a default does not break callers.

### Q3. What is a closure, and how is loop capture different in Dart and JavaScript?

A closure is a function that references variables from the scope where it was created, keeping them alive as long as the closure lives. Dart captures the variable itself. In a Dart `for (var i ...)` loop each iteration gets a fresh `i`, so three closures print `0, 1, 2`. In JavaScript with `var`, there is one function-scoped `i` and all closures print `3`; JavaScript's `let` matches Dart. The general rule still applies in Dart: a variable declared outside the loop is shared.

### Q4. What is a tear-off, and why does it matter for listeners?

A tear-off is a reference to an existing function, method or constructor without calling it: `print`, `controller.dispose`, `Text.new`. Method tear-offs capture the receiver. Tear-offs of the same method on the same object are equal, so `addListener(_onTick)` followed by `removeListener(_onTick)` works. A lambda such as `() => _onTick()` creates a new object each time, so removing it with another lambda silently fails and leaks the listener. Tear-offs also avoid the extra wrapper call and are what the `unnecessary_lambdas` lint suggests.

### Q5. Explain `sync*` and `async*`.

They are generator functions. `sync*` returns a lazy `Iterable`; its body runs only as the consumer pulls elements, pausing at each `yield`. `async*` returns a `Stream`; it starts when someone listens, `yield` emits an event, and it can `await` between events. `yield*` delegates to another iterable or stream. Use `sync*` for lazy sequences such as paging through cached rows or tree traversal; use `async*` to turn polling or multi-step async work into a stream, for example a repository method that yields upload progress.

### Q6. Why are Iterables lazy and what are the consequences?

`map`, `where`, `expand`, `take` and similar return views that compute on iteration. That avoids building intermediate lists and allows infinite sequences. The consequences: work is repeated on every iteration, `length` and `last` become O(n) after a `where` or `expand`, and side effects run unpredictably (or not at all). Rule of thumb: chain lazily, then materialize once with `toList()` when the result is used more than once, especially in `build`.

### Q7. What is the difference between `fold` and `reduce`?

`reduce` combines elements pairwise starting with the first element, so the result type equals the element type, and it throws `StateError` on an empty collection. `fold` takes an initial value, can produce a different type (sum of prices from line items, a map from a list), and returns the initial value for empty input. `fold` is the safer default.

### Q8. What order does a Dart `Map` iterate in?

The default `Map` from a literal or `Map()` is a `LinkedHashMap`, which iterates in **insertion order**; re-assigning an existing key keeps its original position. `HashMap` makes no ordering promise. `SplayTreeMap` iterates in sorted key order. Insertion order is guaranteed by the core library, so relying on it is safe, and it is why `jsonDecode` keeps the document's key order (except integer-like keys under dart2js, which come first).

### Q9. How would you choose between `List`, `Set`, `Map` and `Queue`?

By access pattern. `List` for ordered, indexed data and anything rendered in a list view. `Set` when you need uniqueness or fast membership checks; replacing `list.contains` inside a loop with a `Set` turns O(n squared) into O(n). `Map` for keyed lookup such as an ID-indexed cache. `Queue` for FIFO or deque work with frequent removal at the front, such as a retry queue or BFS. `SplayTreeMap` when you need sorted iteration with frequent inserts, like a time-ordered event buffer.

### Q10. What is the difference between `List.unmodifiable` and `UnmodifiableListView`?

`List.unmodifiable(source)` makes a **copy** that throws on mutation; later changes to `source` do not appear. `UnmodifiableListView(source)` is a **view** over the original; it throws on mutation through the view but reflects changes made to the source. Use the view to expose internal state from a repository cheaply, and the copy when you need a frozen snapshot, for example when emitting a state object.

### Q11. When do you use `typed_data`?

For binary or numeric data at scale: image bytes, audio samples, sensor buffers, protobuf payloads, cryptography. A `Uint8List` stores raw bytes contiguously with no per-element object, so a 10 MB image takes about 10 MB. As a plain `List<int>` every byte would occupy a pointer-sized slot of 4 or 8 bytes, so 40 to 80 MB. `Image.memory`, file and socket APIs, and platform channels all use `Uint8List`. For moving big buffers to or from an isolate, `TransferableTypedData` copies the bytes once when you wrap them, then hands them over in constant time.

### Q12. Write a function that groups words by frequency. What is its complexity?

Count with a `Map<String, int>` in one pass, O(n) average. Use `update` with `ifAbsent` or `(map[w] ?? 0) + 1`. Then sort entries by count, O(k log k) for k distinct words. See Problem 1 below. Mention the trade-off of normalizing case and punctuation before counting, and that a `SplayTreeMap` would give sorted keys but not sorted counts.

## Problem solving

### Problem 1: Word frequency, most common first

Given a sentence, return each word with its count, sorted by count descending, then alphabetically.

#### Solution

```dart
List<MapEntry<String, int>> wordFrequency(String text) {
  final counts = <String, int>{};
  final words = text
      .toLowerCase()
      .split(RegExp(r'[^a-z0-9]+'))
      .where((w) => w.isNotEmpty);

  for (final w in words) {
    counts.update(w, (c) => c + 1, ifAbsent: () => 1); // O(1) average
  }

  final entries = counts.entries.toList()
    ..sort((a, b) {
      final byCount = b.value.compareTo(a.value);
      return byCount != 0 ? byCount : a.key.compareTo(b.key);
    });
  return entries;
}

void main() {
  print(wordFrequency('the cat and the hat and the bat'));
  // [MapEntry(the: 3), MapEntry(and: 2), MapEntry(bat: 1), MapEntry(cat: 1), MapEntry(hat: 1)]
}
```

### Problem 2: Top three students

Given `Map<List<double>, String>` where each key is a list of grades (1.0 to 5.0) and the value is the student name, return the three students with the highest average as `Student` objects, best first.

#### Solution

```dart
class Student {
  const Student(this.name, this.averageGrade);
  final String name;
  final double averageGrade;

  @override
  String toString() => '$name (${averageGrade.toStringAsFixed(2)})';
}

List<Student> topThree(Map<List<double>, String> data) {
  final students = [
    for (final MapEntry(key: grades, value: name) in data.entries)
      if (grades.isNotEmpty) // guard against division by zero
        Student(name, grades.fold<double>(0, (s, g) => s + g) / grades.length),
  ]..sort((a, b) => b.averageGrade.compareTo(a.averageGrade));

  return students.take(3).toList();
}

void main() {
  print(topThree({
    [1.5, 2.5, 2.0]: 'John',
    [4.5, 5.0]: 'Aisha',
    [3.0, 3.5]: 'Bilal',
    [5.0, 4.0, 4.5]: 'Sana',
  })); // [Aisha (4.75), Sana (4.50), Bilal (3.25)]
}
```

Sorting is O(n log n). For very large inputs and small k, a min-heap of size 3 gives O(n log k). Note that using a `List` as a map key relies on identity, because `List` does not override `==`; that is fine here since we only iterate entries.

### Problem 3: Predict the output

```dart
void main() {
  final grid = List.filled(2, <int>[]);
  grid[0].add(1);
  print(grid);

  final it = [1, 2, 3].where((n) {
    print('check $n');
    return n > 1;
  });
  print(it.first);
}
```

#### Solution

```text
[[1], [1]]
check 1
check 2
2
```

Both slots share one list. The `where` is lazy, and `first` stops at the first match, so `check 3` never prints.

## Recap

- Functions, methods and constructors are objects; tear-offs (`User.fromJson`, `Text.new`) avoid wrapper lambdas.
- Named parameters are `required`, defaulted or nullable; you cannot mix them with optional positional.
- Closures capture variables; Dart loops create a fresh variable per iteration.
- `sync*` gives lazy Iterables, `async*` gives Streams, `yield*` delegates.
- `map`/`where` are lazy; materialize once with `toList()`.
- Prefer `fold` over `reduce`; `reduce` throws on empty.
- Default `Map` and `Set` keep insertion order; `SplayTreeMap` keeps sort order; `HashMap` has none.
- `List.contains` is O(n), `Set.contains` O(1) average; `Queue` is O(1) at both ends.
- `List.filled` shares the fill object; use `List.generate`.
- `UnmodifiableListView` is a view, `List.unmodifiable` is a copy; use `typed_data` for bytes.
