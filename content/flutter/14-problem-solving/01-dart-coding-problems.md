---
title: Dart Coding Problems
summary: Twenty-five classic and Flutter-flavoured coding problems solved in idiomatic Dart 3, with approach, complexity and a way to talk through each one.
level: core
tags: [dart, coding, algorithms, collections, live-coding]
checked: 2026-12-23
---

## Overview

Flutter coding rounds rarely ask for hard graph algorithms. They ask for problems that show whether you can use Dart's collections well, handle edge cases, and explain complexity: counting, grouping, sliding windows, intervals, caches, rate limiters and small async utilities. Some companies send a short take-home in the same style, often with data shaped like a real API response.

Every problem here has a statement, an approach, the complexity, and a collapsed solution. Try each one with a timer before you open the solution. Aim for 15 to 20 minutes for the easier ones and 25 for the rest.

The solutions use Dart 3 features where they make the code clearer: records, patterns in `for` loops, collection `for` and `if`, and `switch` expressions. Interviewers notice when a candidate writes Dart like Java. They also notice when a candidate uses a clever one-liner they cannot explain, so prefer clear over short.

## How to talk through a live coding round

The code is half the score. The other half is how you get there. Follow the same six steps every time.

1. **Restate and clarify (2 minutes).** Repeat the problem in your own words. Ask about input size, empty input, duplicates, case sensitivity, Unicode, and what to return on ties. Write the answers as comments at the top.
2. **Give an example (1 minute).** Walk through one normal input and one edge case by hand. This often exposes a misunderstanding early.
3. **State the approach and complexity before coding (2 minutes).** "I will count with a map in one pass, which is O(n) time and O(k) space for k distinct words." If there is a brute-force answer, mention it and why you are not using it.
4. **Code in small, named pieces.** Use clear names and small helper functions. Talk while you type, but do not narrate every keystroke.
5. **Test out loud.** Run your two examples through the code line by line. Then name the edge cases: empty, one element, all equal, very large.
6. **Discuss follow-ups.** How would this change for a stream of data, a very large input, or concurrent callers? How would you unit test it?

```mermaid
flowchart LR
  A["Clarify"] --> B["Example by hand"]
  B --> C["Approach and Big O"]
  C --> D["Code in small pieces"]
  D --> E["Test out loud"]
  E --> F["Follow-ups"]
```

> [!TIP]
> If you get stuck, say what you are stuck on. "I need the last index of each character so I can move the window start. A map from character to index gives me that." Interviewers can help a candidate who thinks out loud. They cannot help one who goes silent.

> [!SENIOR]
> Seniors are expected to talk about testability and API shape without being asked: injecting a clock into a rate limiter, returning an immutable view from a cache, and choosing a return type that cannot be misused. A sentence on each is enough.

## Pitfalls and interview traps

> [!TRAP]
> **`String.length` counts UTF-16 code units, not characters.** `'👍'.length` is 2. For problems about "characters", say so and mention `runes` for code points or `package:characters` for user-perceived characters (grapheme clusters). Then solve for the stated input, usually ASCII.

> [!TRAP]
> **Integer division.** In Dart `/` always returns a `double`. Use `~/` for integer division. `~/` truncates toward zero, while `%` returns a non-negative result for a positive divisor, so `-7 ~/ 2` is `-3` and `-7 % 2` is `1`.

> [!TRAP]
> **Sorting returns `void`.** `list.sort()` sorts in place. Use `[...list]..sort()` to sort a copy, and never write `final sorted = list.sort()`.

> [!TRAP]
> **`List.filled` with a mutable value shares one instance.** `List.filled(3, <int>[])` creates three references to the same list. Use `List.generate(3, (_) => <int>[])`.

> [!WARNING]
> Map literals in Dart are `LinkedHashMap`s, so iteration follows insertion order. Several solutions below depend on that. Say it out loud when you rely on it, because candidates coming from other languages often assume hash order.

## Interview questions

### Q1. What is the time complexity of the common operations on Dart's default `List`, `Map` and `Set`?

`List` is a growable array: index access and `add` at the end are O(1) (amortised for `add`), while `insert(0, x)`, `removeAt(0)` and `contains` are O(n). The default `Map` and `Set` are hash-based `LinkedHashMap` and `LinkedHashSet`: lookup, insert and remove are O(1) on average, and iteration follows insertion order. For a queue, use `Queue` from `dart:collection` (a `ListQueue`), which gives O(1) at both ends. For sorted keys, use `SplayTreeMap`, which gives O(log n) amortised operations.

### Q2. How do you count occurrences idiomatically in Dart?

Use `map.update(key, (c) => c + 1, ifAbsent: () => 1)`. It does one lookup path and reads clearly. The alternative `map[key] = (map[key] ?? 0) + 1` is also fine. For grouping into lists, use `map.putIfAbsent(key, () => []).add(value)`, or `groupListsBy` from `package:collection` when the package is allowed.

### Q3. When would you use a `sync*` generator in a coding answer?

When the result is naturally a sequence that can be produced lazily, such as flattening a nested structure, walking a tree, or generating chunks. `yield` produces one value, and `yield*` delegates to another iterable, which keeps recursive solutions short. The caller decides how much to consume, so `take(10)` on a huge structure stops early. The trade-off is that each iteration re-runs the generator, so call `toList()` if you will iterate more than once.

### Q4. How do you make a coding answer testable?

Keep the core logic a pure function of its inputs, inject anything that depends on time or randomness (a clock function, a `Random`), and return values rather than printing. For async utilities such as debounce or rate limiters, inject the clock or use `fakeAsync` in tests so you do not wait in real time.

### Q5. What do you say about complexity when the input is a stream instead of a list?

You lose random access and often cannot hold everything in memory. Counting still works, but needs a map with one entry per distinct value. Keeping the K largest items needs only a bounded heap, O(k) memory. Sorting the whole input does not work. Say which parts of your solution are online (process one item at a time) and which need the full input.

## Problem solving

### Problem 1: Word frequency and most frequent word

Given a block of text, return a map of word to count, ignoring case and punctuation. Then return the most frequent word. On a tie, return the word that appeared first.

**Approach.** Lowercase the text, extract words with a regular expression, count with a map. Because map literals keep insertion order, a single `reduce` that only replaces the best entry on a strictly greater count returns the earliest word on ties.

**Complexity.** O(n) time over the characters, O(k) space for k distinct words.

#### Solution

```dart
Map<String, int> wordFrequency(String text) {
  final counts = <String, int>{};
  // An apostrophe counts only inside a word: "don't" is one word, quotes are not.
  // ASCII only. For all languages use \p{L}, \p{M} and \p{N} with unicode: true.
  final wordPattern = RegExp(r"[a-z0-9]+(?:'[a-z0-9]+)*");
  for (final match in wordPattern.allMatches(text.toLowerCase())) {
    counts.update(match[0]!, (c) => c + 1, ifAbsent: () => 1);
  }
  return counts;
}

String? mostFrequentWord(String text) {
  final counts = wordFrequency(text);
  if (counts.isEmpty) return null;
  // Strictly greater keeps the first-seen word on ties.
  return counts.entries.reduce((best, e) => e.value > best.value ? e : best).key;
}

void main() {
  const text = 'The cat and the hat. The cat sat!';
  print(wordFrequency(text)); // {the: 3, cat: 2, and: 1, hat: 1, sat: 1}
  print(mostFrequentWord(text)); // the
}
```

### Problem 2: Expand item counts into a list, and back

You receive `[{'mri': 2}, {'head': 1}]` and must return `['mri', 'mri', 'head']`. Then write the reverse in two variants:

1. **Group consecutive** items: `['a', 'a', 'b', 'a']` becomes `[{'a': 2}, {'b': 1}, {'a': 1}]`.
2. **Count all**, preserving first-seen order: `['a', 'a', 'b', 'a']` becomes `[{'a': 3}, {'b': 1}]`.

Ask which variant is wanted. They differ when a value reappears later.

**Approach.** Expansion is a nested collection `for`. Grouping consecutive items is run-length encoding with a "current" value and a counter. Counting all uses an insertion-ordered map.

**Complexity.** O(n) time for all three, where n is the number of output items for the expansion.

#### Solution

```dart
List<String> expand(List<Map<String, int>> items) => [
  for (final item in items)
    for (final MapEntry(:key, :value) in item.entries)
      for (var i = 0; i < value; i++) key,
];

/// Run-length encoding: only adjacent equal items are merged.
List<Map<String, int>> groupConsecutive(List<String> items) {
  final result = <Map<String, int>>[];
  String? current;
  var count = 0;
  for (final item in items) {
    if (item == current) {
      count++;
      continue;
    }
    if (current != null) result.add({current: count});
    current = item;
    count = 1;
  }
  if (current != null) result.add({current: count});
  return result;
}

/// Total counts, in the order each item was first seen.
List<Map<String, int>> countInOrder(List<String> items) {
  final counts = <String, int>{};
  for (final item in items) {
    counts.update(item, (c) => c + 1, ifAbsent: () => 1);
  }
  return [
    for (final MapEntry(:key, :value) in counts.entries) {key: value},
  ];
}

void main() {
  print(expand([{'mri': 2}, {'head': 1}])); // [mri, mri, head]
  print(groupConsecutive(['a', 'a', 'b', 'a'])); // [{a: 2}, {b: 1}, {a: 1}]
  print(countInOrder(['a', 'a', 'b', 'a'])); // [{a: 3}, {b: 1}]
}
```

> [!NOTE]
> In a real codebase a list of single-entry maps is an awkward shape. Mention that a list of records, `List<(String, int)>`, or a small class is easier to type and test, then solve with the shape you were given.

### Problem 3: Round up to the next hundred

Round an integer up to the next multiple of 100: `1090` becomes `1100`, `1100` stays `1100`, `1` becomes `100`. Clarify whether an exact multiple should stay or move to the next one, and whether negatives are possible.

**Approach.** Use the remainder. Dart's `%` is non-negative for a positive divisor, so the same formula works for negatives. The popular `(n + 99) ~/ 100 * 100` breaks for negatives because `~/` truncates toward zero.

**Complexity.** O(1).

#### Solution

```dart
/// Rounds [n] up to a multiple of [step]. Exact multiples stay as they are.
int roundUpTo(int n, {int step = 100}) {
  if (step <= 0) throw ArgumentError.value(step, 'step', 'must be positive');
  final remainder = n % step; // Always in 0..step-1 for positive step.
  return remainder == 0 ? n : n + (step - remainder);
}

/// Strictly the next multiple: 1100 becomes 1200.
int nextMultiple(int n, {int step = 100}) => n - (n % step) + step;

void main() {
  print(roundUpTo(1090)); // 1100
  print(roundUpTo(1100)); // 1100
  print(roundUpTo(-150)); // -100
  print(nextMultiple(1100)); // 1200
  // Doubles: (value / 100).ceil() * 100 also works, but floating point
  // can surprise you near boundaries, so prefer integers for money.
}
```

### Problem 4: Deduplicate log entries by username and strip a field

You receive log entries as JSON maps. Keep only the first entry per `username`, and remove the `password` field from every entry you return. Preserve the original order.

**Approach.** A `Set.add` returns `true` only the first time a value is added, which makes it a one-line "first seen" check. Copy each kept map before removing the field, so you never mutate the caller's data.

**Complexity.** O(n) time, O(u) space for u unique users.

#### Solution

```dart
typedef Json = Map<String, Object?>;

List<Json> dedupeByUser(List<Json> logs, {Set<String> strip = const {'password'}}) {
  final seen = <Object?>{}; // Entries without a username share the key null.
  return [
    for (final entry in logs)
      if (seen.add(entry['username']))
        Map.of(entry)..removeWhere((key, _) => strip.contains(key)),
  ];
}

/// Variant: keep the latest entry per user, ordered by first appearance.
List<Json> latestPerUser(List<Json> logs) {
  final byUser = <Object?, Json>{};
  for (final entry in logs) {
    // Assigning an existing key keeps its original position in a LinkedHashMap.
    byUser[entry['username']] = Map.of(entry)..remove('password');
  }
  return byUser.values.toList();
}

void main() {
  final logs = <Json>[
    {'username': 'ana', 'action': 'login', 'password': 'x'},
    {'username': 'bo', 'action': 'login', 'password': 'y'},
    {'username': 'ana', 'action': 'logout', 'password': 'x'},
  ];
  print(dedupeByUser(logs));
  // [{username: ana, action: login}, {username: bo, action: login}]
  print(latestPerUser(logs));
  // [{username: ana, action: logout}, {username: bo, action: login}]
}
```

> [!SENIOR]
> Point out that the real fix for passwords in logs is upstream: never log secrets, and redact at the logger with an allow-list of fields rather than a deny-list. A deny-list misses the next sensitive field someone adds.

### Problem 5: Two sum

Given a list of integers and a target, return the indices of two numbers that add up to the target, or `null` if none exist.

**Approach.** One pass with a map from value to index. For each number, check whether its complement has already been seen.

**Complexity.** O(n) time, O(n) space. The brute force is O(n²).

#### Solution

```dart
(int, int)? twoSum(List<int> nums, int target) {
  final indexOf = <int, int>{};
  for (var i = 0; i < nums.length; i++) {
    final j = indexOf[target - nums[i]];
    if (j != null) return (j, i);
    indexOf[nums[i]] = i;
  }
  return null;
}

void main() {
  print(twoSum([2, 7, 11, 15], 9)); // (0, 1)
  print(twoSum([3, 3], 6)); // (0, 1)
  print(twoSum([1, 2], 7)); // null
}
```

### Problem 6: Valid parentheses

Return whether a string of `()[]{}` is balanced and correctly nested. Other characters are ignored.

**Approach.** Push opening brackets on a stack. On a closing bracket, the top of the stack must be its pair.

**Complexity.** O(n) time, O(n) space.

#### Solution

```dart
bool isBalanced(String s) {
  const pairs = {')': '(', ']': '[', '}': '{'};
  final stack = <String>[];
  for (final ch in s.split('')) {
    if (pairs.containsValue(ch)) {
      stack.add(ch);
    } else if (pairs.containsKey(ch)) {
      if (stack.isEmpty || stack.removeLast() != pairs[ch]) return false;
    }
  }
  return stack.isEmpty;
}

void main() {
  print(isBalanced('{[()]}')); // true
  print(isBalanced('([)]')); // false
  print(isBalanced('((')); // false
}
```

### Problem 7: Group anagrams

Group words that are anagrams of each other: `['eat', 'tea', 'tan', 'ate', 'nat', 'bat']` becomes `[[eat, tea, ate], [tan, nat], [bat]]`.

**Approach.** Anagrams share the same sorted letters. Use the sorted string as the map key. For long words over a small alphabet, a 26-letter count signature avoids the sort.

**Complexity.** O(n · m log m) for n words of length m with the sort key.

#### Solution

```dart
List<List<String>> groupAnagrams(List<String> words) {
  final groups = <String, List<String>>{};
  for (final word in words) {
    // Runes, not split(''), so that emoji are not cut in half.
    final key = String.fromCharCodes(word.runes.toList()..sort());
    groups.putIfAbsent(key, () => []).add(word);
  }
  return groups.values.toList();
}

void main() {
  print(groupAnagrams(['eat', 'tea', 'tan', 'ate', 'nat', 'bat']));
  // [[eat, tea, ate], [tan, nat], [bat]]
}
```

### Problem 8: First non-repeating character

Return the first character in a string that appears exactly once, or `null`.

**Approach.** Two passes: count, then scan in the original order. Iterating `runes` handles characters outside the Basic Multilingual Plane as single code points.

**Complexity.** O(n) time, O(k) space.

#### Solution

```dart
String? firstUnique(String s) {
  final counts = <int, int>{};
  for (final rune in s.runes) {
    counts.update(rune, (c) => c + 1, ifAbsent: () => 1);
  }
  for (final rune in s.runes) {
    if (counts[rune] == 1) return String.fromCharCode(rune);
  }
  return null;
}

void main() {
  print(firstUnique('swiss')); // w
  print(firstUnique('aabb')); // null
}
```

### Problem 9: Longest substring without repeating characters

Return the length of the longest substring with all distinct characters. `'abcabcbb'` gives `3`.

**Approach.** Sliding window. Track the last index of each character. When a repeat falls inside the window, move the window start past it.

**Complexity.** O(n) time, O(k) space.

#### Solution

```dart
int longestUniqueSubstring(String s) {
  // Works on UTF-16 code units. If emoji matter, loop over s.runes.toList().
  final lastSeen = <int, int>{}; // Code unit to its last index.
  var best = 0;
  var start = 0;
  for (var i = 0; i < s.length; i++) {
    final c = s.codeUnitAt(i);
    final prev = lastSeen[c];
    // Only move start forward. An old index before start is irrelevant.
    if (prev != null && prev >= start) start = prev + 1;
    lastSeen[c] = i;
    final length = i - start + 1;
    if (length > best) best = length;
  }
  return best;
}

void main() {
  print(longestUniqueSubstring('abcabcbb')); // 3
  print(longestUniqueSubstring('bbbbb')); // 1
  print(longestUniqueSubstring('pwwkew')); // 3
  print(longestUniqueSubstring('')); // 0
}
```

### Problem 10: Merge overlapping intervals

Given intervals as `(start, end)` records, merge all overlapping ones. `[(1, 3), (2, 6), (8, 10), (15, 18)]` becomes `[(1, 6), (8, 10), (15, 18)]`.

**Approach.** Sort by start, then extend the last merged interval while the next one overlaps. Clarify whether touching intervals such as `(1, 2)` and `(2, 3)` count as overlapping.

**Complexity.** O(n log n) for the sort, O(n) for the merge.

#### Solution

```dart
import 'dart:math' as math;

List<(int, int)> mergeIntervals(List<(int, int)> intervals) {
  if (intervals.isEmpty) return [];
  final sorted = [...intervals]..sort((a, b) => a.$1.compareTo(b.$1));
  final merged = [sorted.first];
  for (final (start, end) in sorted.skip(1)) {
    final (lastStart, lastEnd) = merged.last;
    if (start <= lastEnd) {
      // Overlap (touching counts): extend the last interval.
      merged[merged.length - 1] = (lastStart, math.max(lastEnd, end));
    } else {
      merged.add((start, end));
    }
  }
  return merged;
}

void main() {
  print(mergeIntervals([(1, 3), (2, 6), (8, 10), (15, 18)]));
  // [(1, 6), (8, 10), (15, 18)]
}
```

### Problem 11: Top K frequent elements

Return the k most frequent values in a list.

**Approach.** Count with a map. Then either sort the entries by count, O(u log u), or keep a min-heap of size k, O(u log k). `package:collection` provides `HeapPriorityQueue`. Without packages, the sort is fine and easier to explain.

**Complexity.** O(n + u log k) with the heap.

#### Solution

```dart
import 'package:collection/collection.dart';

Map<int, int> _count(List<int> nums) {
  final counts = <int, int>{};
  for (final n in nums) {
    counts.update(n, (c) => c + 1, ifAbsent: () => 1);
  }
  return counts;
}

/// Simple version: sort all distinct values by count. Ties come in any order.
List<int> topKSorted(List<int> nums, int k) {
  final entries = _count(nums).entries.toList()
    ..sort((a, b) => b.value.compareTo(a.value));
  return [for (final e in entries.take(k)) e.key];
}

/// Heap version: the heap never holds more than k entries after each step.
List<int> topKHeap(List<int> nums, int k) {
  // Min-heap by count: the least frequent of the current top k is on top.
  final heap = HeapPriorityQueue<MapEntry<int, int>>(
    (a, b) => a.value.compareTo(b.value),
  );
  for (final entry in _count(nums).entries) {
    heap.add(entry);
    if (heap.length > k) heap.removeFirst();
  }
  final result = <int>[];
  while (heap.isNotEmpty) {
    result.add(heap.removeFirst().key);
  }
  return result.reversed.toList(); // Most frequent first.
}

void main() {
  final nums = [1, 1, 1, 2, 2, 3];
  print(topKSorted(nums, 2)); // [1, 2]
  print(topKHeap(nums, 2)); // [1, 2]
}
```

### Problem 12: Binary search and lower bound

Return the index of a target in a sorted list, or `-1`. Then return the **lower bound**: the first index whose value is greater than or equal to the target, which is the insertion point.

**Approach.** Keep a half-open range `[lo, hi)`. Compute the middle with `lo + (hi - lo) ~/ 2`.

**Complexity.** O(log n).

#### Solution

```dart
int binarySearchIndex(List<int> sorted, int target) {
  final i = lowerBoundIndex(sorted, target);
  return i < sorted.length && sorted[i] == target ? i : -1;
}

int lowerBoundIndex(List<int> sorted, int target) {
  var lo = 0;
  var hi = sorted.length; // Half-open range [lo, hi).
  while (lo < hi) {
    final mid = lo + (hi - lo) ~/ 2;
    if (sorted[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

void main() {
  const data = [1, 3, 5, 7, 9];
  print(binarySearchIndex(data, 7)); // 3
  print(binarySearchIndex(data, 4)); // -1
  print(lowerBoundIndex(data, 4)); // 2
}
```

> [!NOTE]
> `package:collection` has `binarySearch` and `lowerBound` functions. Mention them, then write your own if asked. The half-open range removes most off-by-one bugs.

### Problem 13: Flatten a nested list

Flatten `[1, [2, [3, 4]], 5]` into `[1, 2, 3, 4, 5]` to any depth.

**Approach.** A recursive `sync*` generator with `yield*` is short and lazy. A plain recursive function can overflow the call stack on very deep nesting; the version with an explicit stack cannot.

**Complexity.** O(n) over all elements.

#### Solution

```dart
Iterable<Object?> flatten(Iterable<Object?> items) sync* {
  for (final item in items) {
    if (item is Iterable<Object?>) {
      yield* flatten(item); // Strings are not Iterable in Dart, so they stay whole.
    } else {
      yield item;
    }
  }
}

/// Iterative version with an explicit stack of iterators.
List<Object?> flattenIterative(Iterable<Object?> items) {
  final result = <Object?>[];
  final stack = <Iterator<Object?>>[items.iterator];
  while (stack.isNotEmpty) {
    final it = stack.last;
    if (!it.moveNext()) {
      stack.removeLast();
      continue;
    }
    final current = it.current;
    if (current is Iterable<Object?>) {
      stack.add(current.iterator);
    } else {
      result.add(current);
    }
  }
  return result;
}

void main() {
  final nested = [1, [2, [3, 4]], 5];
  print(flatten(nested).toList()); // [1, 2, 3, 4, 5]
  print(flattenIterative(nested)); // [1, 2, 3, 4, 5]
}
```

### Problem 14: LRU cache

Implement a least-recently-used cache with a fixed capacity, O(1) `get` and `put`.

**Approach.** A `LinkedHashMap` keeps insertion order. On access, remove the key and insert it again to move it to the end. On overflow, evict the first key, which is the least recently used. This replaces the classic hand-written doubly linked list plus hash map.

**Complexity.** O(1) average for lookup, insert and remove. One honest caveat: on the Dart VM, `keys.first` has to skip the slots of recently removed keys, so evictions get slower as the capacity grows. This is negligible for hundreds of entries. For tens of thousands, use a `HashMap` plus a doubly linked list, such as `LinkedList` from `dart:collection`, which is strictly O(1).

#### Solution

```dart
class LruCache<K, V> {
  LruCache(this.capacity) : assert(capacity > 0);

  final int capacity;
  final _entries = <K, V>{}; // LinkedHashMap: oldest first.

  V? get(K key) {
    if (!_entries.containsKey(key)) return null;
    // Re-insert to mark as most recently used. Works even when V is nullable.
    final value = _entries.remove(key) as V;
    _entries[key] = value;
    return value;
  }

  void put(K key, V value) {
    _entries.remove(key);
    if (_entries.length >= capacity) {
      _entries.remove(_entries.keys.first); // Evict least recently used.
    }
    _entries[key] = value;
  }

  int get length => _entries.length;

  @override
  String toString() => _entries.toString();
}

void main() {
  final cache = LruCache<String, int>(2)
    ..put('a', 1)
    ..put('b', 2);
  cache.get('a'); // a is now most recent.
  cache.put('c', 3); // Evicts b.
  print(cache); // {a: 1, c: 3}
}
```

> [!SENIOR]
> Follow-ups to expect: a time-to-live per entry (store an expiry with the value and check it on read), a size limit in bytes instead of entries (Flutter's `ImageCache` limits both count and bytes), and thread safety (not an issue inside one isolate, because Dart code in an isolate never runs in parallel).

### Problem 15: Rate limiter

Allow at most `capacity` requests in a burst and refill at `refillPerSecond`. Return whether a request is allowed. Make it testable without waiting in real time.

**Approach.** A **token bucket**: tokens refill continuously based on elapsed time, and each request spends one. Inject the clock, and make the default a monotonic one: `DateTime.now` jumps when the device time changes, and a jump back would block every request. A sliding-window log is the alternative: keep timestamps in a queue and drop those older than the window.

**Complexity.** O(1) per call for the token bucket. The sliding log is O(1) amortised but stores up to `limit` timestamps.

#### Solution

```dart
import 'dart:collection';
import 'dart:math' as math;

final _uptime = Stopwatch()..start();

/// Monotonic: unlike DateTime.now, it never goes back.
Duration _monotonicNow() => _uptime.elapsed;

class TokenBucket {
  TokenBucket({
    required this.capacity,
    required this.refillPerSecond,
    Duration Function()? clock,
  })  : _clock = clock ?? _monotonicNow,
        _tokens = capacity.toDouble(),
        _lastRefill = (clock ?? _monotonicNow)();

  final int capacity;
  final double refillPerSecond;
  final Duration Function() _clock;
  double _tokens;
  Duration _lastRefill;

  bool tryAcquire() {
    final now = _clock();
    final elapsed = (now - _lastRefill).inMicroseconds / 1e6;
    _tokens = math.min(capacity.toDouble(), _tokens + elapsed * refillPerSecond);
    _lastRefill = now;
    if (_tokens < 1) return false;
    _tokens -= 1;
    return true;
  }
}

/// At most [limit] calls in any rolling [window].
class SlidingWindowLimiter {
  SlidingWindowLimiter({required this.limit, required this.window, Duration Function()? clock})
      : _clock = clock ?? _monotonicNow;

  final int limit;
  final Duration window;
  final Duration Function() _clock;
  final _timestamps = Queue<Duration>();

  bool tryAcquire() {
    final now = _clock();
    while (_timestamps.isNotEmpty && now - _timestamps.first >= window) {
      _timestamps.removeFirst();
    }
    if (_timestamps.length >= limit) return false;
    _timestamps.addLast(now);
    return true;
  }
}

void main() {
  var now = Duration.zero;
  final bucket = TokenBucket(capacity: 2, refillPerSecond: 1, clock: () => now);
  print([bucket.tryAcquire(), bucket.tryAcquire(), bucket.tryAcquire()]);
  // [true, true, false]
  now += const Duration(seconds: 1);
  print(bucket.tryAcquire()); // true
}
```

### Problem 16: Debounce a function

Write a `debounce` that delays calling an action until no new call has happened for a given duration. Use case: a search field that should query only after the user stops typing.

**Approach.** Keep one `Timer`. Every call cancels the previous timer and starts a new one. A class version adds `dispose`, which matters in Flutter, because a timer that fires after a widget is disposed can call `setState` on a dead `State`.

**Complexity.** O(1) per call.

#### Solution

```dart
import 'dart:async';

/// Function version: returns a debounced wrapper.
void Function(T) debounce<T>(void Function(T) action, Duration delay) {
  Timer? timer;
  return (T value) {
    timer?.cancel();
    timer = Timer(delay, () => action(value));
  };
}

/// Class version with explicit disposal, for use inside a State or view model.
class Debouncer {
  Debouncer(this.delay);

  final Duration delay;
  Timer? _timer;

  void run(void Function() action) {
    _timer?.cancel();
    _timer = Timer(delay, action);
  }

  void dispose() => _timer?.cancel();
}

Future<void> main() async {
  final search = debounce<String>((q) => print('search "$q"'), const Duration(milliseconds: 300));
  search('f');
  search('fl');
  search('flutter');
  await Future<void>.delayed(const Duration(milliseconds: 400));
  // Prints once: search "flutter"
}
```

> [!TIP]
> Know the difference from **throttle**: debounce waits for a pause, throttle runs at most once per interval. Scroll position tracking wants throttle; search input wants debounce.

### Problem 17: A simple typed event bus

Implement an event bus where code can `fire` events and `listen` to one event type.

**Approach.** A broadcast `StreamController<Object>` lets many listeners subscribe. `on<T>()` filters by type. A sealed event hierarchy makes listeners exhaustive.

**Complexity.** O(listeners) per event.

#### Solution

```dart
import 'dart:async';

class EventBus {
  final _controller = StreamController<Object>.broadcast();

  Stream<T> on<T extends Object>() =>
      _controller.stream.where((event) => event is T).cast<T>();

  void fire(Object event) => _controller.add(event);

  Future<void> dispose() => _controller.close();
}

sealed class AuthEvent {
  const AuthEvent();
}

final class LoggedIn extends AuthEvent {
  const LoggedIn(this.userId);
  final String userId;
}

final class LoggedOut extends AuthEvent {
  const LoggedOut();
}

Future<void> main() async {
  final bus = EventBus();
  final sub = bus.on<AuthEvent>().listen((event) {
    final message = switch (event) {
      LoggedIn(:final userId) => 'welcome $userId',
      LoggedOut() => 'goodbye',
    };
    print(message);
  });

  bus
    ..fire(const LoggedIn('u42'))
    ..fire('ignored: not an AuthEvent')
    ..fire(const LoggedOut());

  await Future<void>.delayed(Duration.zero); // Let async delivery happen.
  await sub.cancel();
  await bus.dispose();
}
```

> [!SENIOR]
> Be ready to argue against a global event bus in a large app. It hides dependencies, makes ordering hard to reason about, and leaks subscriptions. Prefer explicit streams owned by repositories or state holders, and use a bus only for truly cross-cutting signals such as "session expired".

### Problem 18: Deep equality of JSON values

Write `deepEquals(a, b)` for decoded JSON values: maps, lists, strings, numbers, booleans and null.

**Approach.** Recurse on maps and lists, and fall back to `==` for primitives. Map key order does not matter for maps, while list order does.

**Complexity.** O(n) over all nodes.

#### Solution

```dart
bool deepEquals(Object? a, Object? b) {
  if (identical(a, b)) return true;
  if (a is Map && b is Map) {
    if (a.length != b.length) return false;
    for (final key in a.keys) {
      if (!b.containsKey(key) || !deepEquals(a[key], b[key])) return false;
    }
    return true;
  }
  if (a is List && b is List) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (!deepEquals(a[i], b[i])) return false;
    }
    return true;
  }
  return a == b; // Note: 1 == 1.0 is true in Dart.
}

void main() {
  final a = {'id': 1, 'tags': ['x', 'y'], 'meta': {'ok': true}};
  final b = {'meta': {'ok': true}, 'tags': ['x', 'y'], 'id': 1};
  print(a == b); // false: Map == is identity.
  print(deepEquals(a, b)); // true
}
```

> [!NOTE]
> In production use `DeepCollectionEquality` from `package:collection`, or `listEquals` and `mapEquals` from Flutter's foundation library for one level.

### Problem 19: Chunk a list

Split a list into chunks of a given size. The last chunk may be smaller.

**Approach.** Step through the indexes by `size` and take `sublist`s.

**Complexity.** O(n).

#### Solution

```dart
import 'dart:math' as math;

List<List<T>> chunk<T>(List<T> items, int size) {
  if (size <= 0) throw ArgumentError.value(size, 'size', 'must be positive');
  return [
    for (var i = 0; i < items.length; i += size)
      items.sublist(i, math.min(i + size, items.length)),
  ];
}

void main() {
  print(chunk([1, 2, 3, 4, 5], 2)); // [[1, 2], [3, 4], [5]]
  print(chunk(<int>[], 3)); // []
}
```

> [!TIP]
> A real use case: batching analytics events or upload requests. Mention that `sublist` copies; for a read-only view, `getRange` returns a lazy iterable.

### Problem 20: Rotate a list

Rotate a list to the right by k steps: `[1, 2, 3, 4, 5]` with k = 2 becomes `[4, 5, 1, 2, 3]`.

**Approach.** Normalise k with `%`. A copy with two `sublist`s is clear. The in-place version uses three reversals.

**Complexity.** O(n) time. O(1) extra space in place.

#### Solution

```dart
List<T> rotated<T>(List<T> items, int k) {
  if (items.isEmpty) return [];
  final shift = k % items.length; // Also handles negative k as a left rotation.
  final split = items.length - shift;
  return [...items.sublist(split), ...items.sublist(0, split)];
}

void rotateInPlace<T>(List<T> items, int k) {
  if (items.isEmpty) return;
  final shift = k % items.length;
  void reverse(int from, int to) {
    for (var i = from, j = to - 1; i < j; i++, j--) {
      final tmp = items[i];
      items[i] = items[j];
      items[j] = tmp;
    }
  }

  reverse(0, items.length);
  reverse(0, shift);
  reverse(shift, items.length);
}

void main() {
  print(rotated([1, 2, 3, 4, 5], 2)); // [4, 5, 1, 2, 3]
  final list = [1, 2, 3, 4, 5];
  rotateInPlace(list, 2);
  print(list); // [4, 5, 1, 2, 3]
}
```

### Problem 21: Reverse the words in a sentence

Reverse word order and collapse extra whitespace: `'  the sky  is blue '` becomes `'blue is sky the'`.

**Approach.** Trim, split on runs of whitespace, reverse, join. Handle the empty string, which splits into one empty word.

**Complexity.** O(n).

#### Solution

```dart
String reverseWords(String s) {
  final trimmed = s.trim();
  if (trimmed.isEmpty) return '';
  return trimmed.split(RegExp(r'\s+')).reversed.join(' ');
}

void main() {
  print(reverseWords('  the sky  is blue ')); // blue is sky the
  print(reverseWords('   ')); // (empty string)
}
```

### Problem 22: Palindrome check

Return whether a string is a palindrome, ignoring case and anything that is not a letter or digit. `'A man, a plan, a canal: Panama'` is a palindrome.

**Approach.** Two pointers that skip anything outside ASCII letters and digits (say that accented letters are skipped too). This avoids building a cleaned copy.

**Complexity.** O(n) time, O(1) extra space.

#### Solution

```dart
bool isPalindrome(String s) {
  bool isAlnum(int c) =>
      (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  int lower(int c) => (c >= 65 && c <= 90) ? c + 32 : c;

  var i = 0;
  var j = s.length - 1;
  while (i < j) {
    final a = s.codeUnitAt(i);
    final b = s.codeUnitAt(j);
    if (!isAlnum(a)) {
      i++;
    } else if (!isAlnum(b)) {
      j--;
    } else {
      if (lower(a) != lower(b)) return false;
      i++;
      j--;
    }
  }
  return true;
}

void main() {
  print(isPalindrome('A man, a plan, a canal: Panama')); // true
  print(isPalindrome('race a car')); // false
}
```

### Problem 23: Spiral order of a matrix

Return the elements of an m by n matrix in spiral order.

**Approach.** Keep four boundaries: top, bottom, left, right. Walk each edge and shrink the boundary. Check the boundaries again before the bottom row and left column, which matters for single rows or columns.

**Complexity.** O(m · n).

#### Solution

```dart
List<int> spiral(List<List<int>> m) {
  final result = <int>[];
  if (m.isEmpty) return result;
  var top = 0, bottom = m.length - 1;
  var left = 0, right = m.first.length - 1;

  while (top <= bottom && left <= right) {
    for (var c = left; c <= right; c++) result.add(m[top][c]);
    top++;
    for (var r = top; r <= bottom; r++) result.add(m[r][right]);
    right--;
    if (top <= bottom) {
      for (var c = right; c >= left; c--) result.add(m[bottom][c]);
      bottom--;
    }
    if (left <= right) {
      for (var r = bottom; r >= top; r--) result.add(m[r][left]);
      left++;
    }
  }
  return result;
}

void main() {
  print(spiral([
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
  ])); // [1, 2, 3, 6, 9, 8, 7, 4, 5]
}
```

### Problem 24: Retry with exponential backoff

Write `retry` that calls an async function up to `maxAttempts` times, waiting longer after each failure, with jitter. Only retry errors the caller says are retryable.

**Approach.** A loop with `try` and `catch`. The maximum delay doubles each time up to a cap, and the exponent is capped too, because a very large power overflows a 64-bit `int`. Random jitter spreads retries from many clients so they do not hit the server at the same moment.

**Complexity.** O(maxAttempts) calls.

#### Solution

```dart
import 'dart:async';
import 'dart:math' as math;

Future<T> retry<T>(
  Future<T> Function() task, {
  required bool Function(Object error) retryIf,
  int maxAttempts = 3,
  Duration baseDelay = const Duration(milliseconds: 200),
  Duration maxDelay = const Duration(seconds: 5),
  math.Random? random,
}) async {
  final rng = random ?? math.Random();
  for (var attempt = 1;; attempt++) {
    try {
      return await task(); // The await is required for the catch to see async errors.
    } catch (error) {
      if (attempt >= maxAttempts || !retryIf(error)) rethrow;
      final exponential = baseDelay.inMilliseconds * (1 << math.min(attempt - 1, 20));
      final capped = math.min(exponential, maxDelay.inMilliseconds);
      final jittered = rng.nextInt(capped + 1); // "Full jitter": 0..capped.
      await Future<void>.delayed(Duration(milliseconds: jittered));
    }
  }
}

Future<void> main() async {
  var calls = 0;
  final value = await retry(() async {
    calls++;
    if (calls < 3) throw TimeoutException('slow');
    return 'ok after $calls calls';
  }, retryIf: (e) => e is TimeoutException);
  print(value); // ok after 3 calls
}
```

> [!SENIOR]
> Say which errors must not be retried: 4xx responses other than 408 and 429, and non-idempotent requests such as a payment without an idempotency key. Retrying those turns a bug into a duplicate charge.

### Problem 25: Run async tasks with a concurrency limit

Given a list of inputs and an async task, run at most `limit` tasks at the same time and return the results in input order. Typical use: uploading 200 photos with at most 4 uploads in flight.

**Approach.** Start `limit` workers. Each worker takes the next index from a shared counter until the list is exhausted. Inside one isolate, `next++` is safe because Dart code never runs in parallel within an isolate; workers only interleave at `await` points. If a task throws, its worker stops, the others keep going, and the call then fails with the first error. For uploads, return a success-or-failure value per item instead of throwing.

**Complexity.** O(n) tasks, at most `limit` in flight.

#### Solution

```dart
import 'dart:math' as math;

Future<List<R>> mapWithConcurrency<T, R>(
  List<T> items,
  Future<R> Function(T item) task, {
  int limit = 4,
}) async {
  if (limit <= 0) throw ArgumentError.value(limit, 'limit', 'must be positive');
  final results = List<R?>.filled(items.length, null);
  var next = 0;

  Future<void> worker() async {
    while (next < items.length) {
      final index = next++; // Claim an index before the await.
      results[index] = await task(items[index]);
    }
  }

  await Future.wait([
    for (var i = 0; i < math.min(limit, items.length); i++) worker(),
  ]);
  return results.cast<R>();
}

Future<void> main() async {
  var inFlight = 0;
  var peak = 0;
  final out = await mapWithConcurrency<int, int>([1, 2, 3, 4, 5, 6], (n) async {
    inFlight++;
    peak = math.max(peak, inFlight);
    await Future<void>.delayed(Duration(milliseconds: 10 * n));
    inFlight--;
    return n * n;
  }, limit: 2);
  print(out); // [1, 4, 9, 16, 25, 36]
  print(peak); // 2
}
```

## Recap

- Follow the same six steps in every round: clarify, example, approach and Big O, code, test out loud, follow-ups.
- Dart maps and sets are insertion-ordered by default; use that for "first seen" and LRU problems.
- `Set.add` returns `true` only for new values, a one-line dedupe check.
- `~/` truncates toward zero and `%` is non-negative for a positive divisor; round-up formulas depend on that.
- `String.length` counts UTF-16 code units; mention `runes` and `package:characters` when Unicode matters.
- Use records for pairs and intervals, and patterns in `for` loops to destructure them.
- Inject clocks and randomness into rate limiters, retries and debouncers so they are testable.
- Name the production concerns: secrets in logs, retrying non-idempotent calls, disposing timers.
