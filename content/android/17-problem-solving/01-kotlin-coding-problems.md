---
title: Kotlin Coding Problems
summary: Twenty-five classic algorithm and data-structure problems solved in idiomatic Kotlin, with the JVM collection costs, String and Char rules, and the talking points that a Kotlin coding round tests.
level: core
tags: [android, kotlin, coding, algorithms, data-structures, collections, strings, live-coding]
checked: 2026-12-23
---

## Overview

Android coding rounds are usually one or two problems in 45 minutes, typed in a shared editor (CoderPad, HackerRank, a Google Doc) or in IntelliJ or Android Studio. The problems are the classic ones: counting and grouping, two pointers, sliding windows, stacks, linked lists, tree and grid traversal, heaps, small dynamic programming, intervals, and design problems such as an LRU cache or a rate limiter. What makes the round a Kotlin round is the collection model sitting on the JVM. An interviewer who writes Kotlin every day will notice if you use `List<Int>` where an `IntArray` belongs, concatenate strings in a loop, call `removeFirst()` on an `ArrayList` used as a queue, or put an `IntArray` in a `HashMap` as a key.

Every problem below has a statement, examples, the approach and its complexity in the open, and a collapsed solution with Kotlin-specific notes. Cover the solution, set a timer (15 minutes for the easier ones, 25 for the rest), and talk out loud while you write. The solutions are plain top-level functions and small classes that compile with Kotlin 2.x on the JVM, each with a `main` you can paste into a scratch file or the Kotlin Playground.

The rule of thumb for the whole page: **primitives in arrays, objects in collections, and say which you chose.** `IntArray`, `CharArray` and `BooleanArray` hold unboxed values with O(1) indexing. `List<Int>` and `Map<Int, Int>` hold boxed `Integer` objects. Both are correct; the choice is a sentence that shows you know the cost model.

## How to run a coding round in Kotlin

The code is half the score. The other half is how you get there, and Kotlin gives you specific things to say at each step.

1. **Clarify (2 minutes).** Ask about input size, empty input, duplicates, negative numbers, overflow, and the character set. "Is the input ASCII lowercase, or should I handle any Unicode, including characters outside the Basic Multilingual Plane?" matters in Kotlin because a `Char` is a UTF-16 code unit, not a user-perceived character.
2. **Work an example by hand (1 minute).** One normal case, one edge case. Write them as comments; they become your test later.
3. **State the approach and the Big O before typing.** "One pass with a `HashMap<Char, Int>` of last-seen positions, O(n) time, O(k) space for k distinct characters. For ASCII I could use an `IntArray(128)` instead and avoid boxing."
4. **Write small functions with clear signatures.** Prefer a top-level function over a class. Use `require` for preconditions, return `T?` when "not found" is a real outcome, and keep `!!` out of the answer unless you can say why it is safe.
5. **Test out loud, then for real.** Walk your examples through the code. In an IDE, a `main` with `check(...)` calls or a three-line `kotlin.test` test covers your examples in one go.
6. **Follow-ups.** Thread safety (would you use `synchronized`, a `Mutex` or a concurrent map?), memory (could this be a `Sequence`?), and API shape (would you return a read-only `List`?).

```mermaid
flowchart LR
  A["Clarify input, size, charset"] --> B["Example by hand"]
  B --> C["Approach and Big O"]
  C --> D["Code in small functions"]
  D --> E["Test out loud or with kotlin.test"]
  E --> F["Follow-ups: threads, memory, API"]
```

> [!TIP]
> If the interviewer does not care about Unicode, say so explicitly and use array counters: "I will assume lowercase ASCII and count with `IntArray(26)` indexed by `c - 'a'`, which is O(1) space and has no boxing. For general text I would count code points in a `HashMap<Int, Int>`." That one sentence shows you know both models and chose deliberately.

> [!SENIOR]
> Seniors talk about API shape and testability without being asked: injecting a time source into a rate limiter instead of calling `System.nanoTime()` inside it, returning `Int?` instead of `-1`, exposing `List` rather than `MutableList`, deciding whether a cache needs `synchronized` or a coroutine `Mutex`, and naming the test cases they would write. One sentence on each is enough; do not let it eat the coding time.

## How it works under the hood

You do not need the JDK source, but you do need the cost model. These facts decide whether a solution is O(n) or quietly O(n²), and whether it allocates millions of objects.

### Arrays and lists

Kotlin has two families. **Primitive arrays** (`IntArray`, `LongArray`, `CharArray`, `BooleanArray`, `DoubleArray`) compile to JVM `int[]`, `char[]` and so on: fixed size, unboxed, contiguous, O(1) indexing. **`Array<T>`** compiles to `T[]`, so `Array<Int>` is `Integer[]`, an array of references to boxed objects.

`List<T>` and `MutableList<T>` are interfaces. `mutableListOf()`, `ArrayList()` and `buildList { }` give you a `java.util.ArrayList`: a resizable array of references. `add` at the end is amortised O(1) (it grows by about half when full), `removeAt(lastIndex)` is O(1), and `add(0, x)` or `removeAt(0)` shifts every element, so they are O(n). A `List<Int>` stores boxed `Integer` objects; the JVM caches boxes only for -128 to 127, so a list of large numbers allocates one object per element.

`kotlin.collections.ArrayDeque` is a ring buffer with O(1) `addFirst`, `addLast`, `removeFirst` and `removeLast`. It is the default queue, stack and deque in Kotlin code. `java.util.ArrayDeque` is equivalent and also fine.

### Strings and Char

A Kotlin `String` is a `java.lang.String`: immutable, and indexed in **UTF-16 code units**. `s[i]` and `s.length` are O(1). A `Char` is one 16-bit code unit, so characters outside the Basic Multilingual Plane (most emoji, some CJK) take two `Char`s, a surrogate pair. Reversing such a string `Char` by `Char` breaks the pair. When the problem says "Unicode", work with code points (`s.codePoints()`, available from API 24) or say how you would handle grapheme clusters (`java.text.BreakIterator`).

Strings are immutable, so `result += c` in a loop copies the whole string each time: O(n²). Use `StringBuilder`, `buildString { }` or `joinToString`. `substring` copies its characters (O(k) for length k); it does not share storage the way a Swift `Substring` does.

`Char` arithmetic is defined but asymmetric: `c - 'a'` is an `Int`, `'a' + 2` is a `Char` (`'c'`), `c.code` is the `Int` code, and `'7'.digitToInt()` is 7. `isLetterOrDigit()`, `isWhitespace()` and `lowercaseChar()` are Unicode-aware.

### Maps and sets

`mutableMapOf()`, `mapOf()`, `mutableSetOf()`, `setOf()`, `groupBy` and `associate` all return **insertion-ordered** `LinkedHashMap` and `LinkedHashSet`. `hashMapOf()`, `HashMap()`, `hashSetOf()` and `HashSet()` return the plain JDK hash tables, whose iteration order is unspecified. That is a real difference from Swift and from many interviewers' Java habits: in Kotlin, "group in first-seen order" is free if you use the default builders. A `HashMap` is slightly smaller and faster, which matters in a hot loop, not in an interview.

Lookup, insert and remove are O(1) on average. Java 8+ `HashMap` turns a long collision chain into a balanced tree, so a pathological bucket is O(log n), not O(n). Keys rely on `equals` and `hashCode`: data classes and `String` work, arrays do not (they use identity), and a key you mutate after inserting it is lost.

`java.util.TreeMap` and `TreeSet` keep keys sorted with O(log n) operations and give you `floorKey`, `ceilingKey`, `headMap` and `tailMap`, which solve "nearest key" problems directly. `java.util.PriorityQueue` is a binary min-heap; Kotlin's standard library has no heap of its own on the JVM.

### Complexity table

| Operation | Cost | Note |
| --- | --- | --- |
| `array[i]`, `list[i]` on `ArrayList`, `s[i]` | O(1) | `s[i]` is a UTF-16 code unit |
| `list.add(x)`, `removeAt(lastIndex)` | O(1), add amortised | Contiguous array of references |
| `list.add(0, x)`, `removeAt(0)` | O(n) | Shifts every element |
| `ArrayDeque` add or remove at either end | O(1), add amortised | Ring buffer that grows |
| `list.contains`, `indexOf`, `s.indexOf` | O(n) | Linear scan |
| `sorted()`, `sortBy`, `IntArray.sort()` | O(n log n) | Object sorts are stable, primitive sorts need not be |
| `map[key]`, `set.contains`, `map[key] = v` | O(1) average | Treeified buckets cap the worst case at O(log n) |
| `TreeMap` get, put, `floorKey` | O(log n) | Sorted keys |
| `PriorityQueue` `add`, `poll` | O(log n) | `peek` is O(1), `remove(x)` is O(n) |
| `s + t`, `substring`, `toCharArray()` | O(n) | Each one copies |
| `buildString { append(...) }` per append | Amortised O(1) | One buffer, one final copy |
| `list.asReversed()` | O(1) | A view; `reversed()` copies |

```mermaid
flowchart TD
  A["What does the problem store?"] --> B{"Small fixed alphabet?"}
  B -->|"Yes, e.g. a to z"| C["IntArray counters indexed by c minus a"]
  B -->|"No"| D{"Need order?"}
  D -->|"First-seen order"| E["mutableMapOf, a LinkedHashMap"]
  D -->|"Sorted keys or nearest key"| F["TreeMap"]
  D -->|"Smallest or largest first"| G["PriorityQueue"]
  D -->|"No order"| H["HashMap"]
```

## Code examples

### A toolkit you will reach for in every round

```kotlin
fun main() {
    val words = listOf("kotlin", "swift", "kotlin", "dart", "swift", "kotlin")

    // Counting. eachCount returns a LinkedHashMap in first-seen key order.
    val counts: Map<String, Int> = words.groupingBy { it }.eachCount()
    println(counts) // {kotlin=3, swift=2, dart=1}

    // The same with a mutable map: one lookup per element with merge.
    val manual = HashMap<String, Int>()
    for (word in words) manual.merge(word, 1, Int::plus)

    // Grouping and building maps.
    val byLength = words.distinct().groupBy { it.length }   // {6=[kotlin], 5=[swift], 4=[dart]}
    val lastSeen = words.withIndex().associate { (i, w) -> w to i } // Later pairs overwrite earlier ones.
    println(byLength)
    println(lastSeen) // {kotlin=5, swift=4, dart=3}

    // Sort by count descending, then alphabetically.
    val ranked = counts.entries
        .sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
        .map { it.key }
    println(ranked) // [kotlin, swift, dart]

    // Characters: array counters and Char arithmetic.
    val freq = IntArray(26)
    for (c in "Hello, Kotlin".lowercase()) if (c in 'a'..'z') freq[c - 'a']++
    println(freq['l' - 'a']) // 3
    println('a' + 2)             // c
    println('7'.digitToInt())    // 7
    println('A'.code)            // 65

    // A 2D grid: each row is its own IntArray.
    val grid = Array(2) { IntArray(3) }
    grid[0][0] = 1 // Only row 0 changes.

    // Iteration helpers.
    for (i in 10 downTo 1 step 3) print("$i ") // 10 7 4 1
    println()
    println(listOf(1, 2, 3).zip(listOf(4, 5, 6)) { a, b -> a * b }) // [4, 10, 18]
    println(listOf(1, 2, 3, 4).windowed(2))                          // [[1, 2], [2, 3], [3, 4]]
    println(listOf(1, 2, 3, 4).zipWithNext { a, b -> b - a })        // [1, 1, 1]
}
```

`withIndex().associate` keeps the **last** index for a repeated key, because each later pair overwrites the earlier one. For first-seen, use `getOrPut` in a loop or `words.withIndex().reversed().associate { ... }`. Saying which one you need is the point.

### Binary search: lower bound

Several problems need "first index whose element is not less than x". The standard library's `binarySearch` returns `-(insertionPoint) - 1` when the element is missing and gives no guarantee which index it returns among duplicates, so write lower bound once and reuse it.

```kotlin
/** First index whose element is >= value. The array must be sorted ascending. Returns size if none. */
fun IntArray.lowerBound(value: Int): Int {
    var low = 0
    var high = size
    while (low < high) {
        val mid = (low + high) ushr 1 // Unsigned shift: no overflow even when low + high exceeds Int.MAX_VALUE.
        if (this[mid] < value) low = mid + 1 else high = mid
    }
    return low
}

fun main() {
    val sortedScores = intArrayOf(10, 20, 20, 30)
    println(sortedScores.lowerBound(20)) // 1
    println(sortedScores.lowerBound(25)) // 3
    println(sortedScores.lowerBound(99)) // 4
    println(sortedScores.binarySearch(25)) // -4, that is -(3) - 1
}
```

### Reading input on a judge site

Some screening platforms feed input through standard input. `readln()` (Kotlin 1.6+) throws at end of input and `readlnOrNull()` returns `null`. For large inputs, a buffered reader avoids a slow line-by-line path.

```kotlin
fun main() {
    // First line: n. Second line: n space-separated integers.
    val n = readln().trim().toInt()
    val numbers = readln().trim().split(' ').filter { it.isNotEmpty() }.map { it.toInt() }
    check(numbers.size == n)
    println(numbers.sumOf { it.toLong() }) // Sum as Long: n large values can overflow Int.
}
```

### Testing your answer in the IDE

```kotlin
import kotlin.test.Test
import kotlin.test.assertEquals

class LongestSubstringTest {
    @Test
    fun examples() {
        val cases = listOf("abcabcbb" to 3, "bbbbb" to 1, "pwwkew" to 3, "" to 0, "abba" to 2)
        for ((input, expected) in cases) {
            assertEquals(expected, lengthOfLongestSubstring(input), "input=\"$input\"")
        }
    }
}
```

A table of pairs in one test is quicker to type than JUnit 5's `@ParameterizedTest` and gives the same information in the failure message. If you have more time, a randomised check against a brute-force version is the strongest test you can write in an interview.

## Pitfalls and interview traps

> [!TRAP]
> **Building a string with `+=` in a loop.** Strings are immutable, so each `+=` copies everything so far: O(n²). Use `buildString { }`, a `StringBuilder`, or `joinToString`. Interviewers watch for this one specifically.

> [!TRAP]
> **Calling `removeFirst()` or `removeLast()` on a `MutableList` in Android code.** With compileSdk 35 or higher, these calls on an `ArrayList` or `MutableList` resolve to the `java.util.List` methods added in Java 21, which exist only on API 35+ devices, so the app throws `NoSuchMethodError` on older devices. Lint flags it. Use `removeAt(0)` and `removeAt(lastIndex)`, or `kotlin.collections.ArrayDeque`, whose own member functions are safe on every API level.

> [!TRAP]
> **Using an array as a map key or set element.** `IntArray`, `CharArray` and `Array<T>` use identity `equals` and `hashCode`, so two arrays with the same contents are different keys. Convert the key with `toList()`, `String(chars)` or `joinToString`, or compare with `contentEquals`.

> [!TRAP]
> **Assuming `split` drops empty pieces.** Kotlin's `"a,,b,".split(",")` returns `[a, , b, ]`, keeping every empty piece including the trailing one. Java's `String.split(",")` drops trailing empties. For words separated by any amount of whitespace, use `split(' ').filter { it.isNotEmpty() }` or `trim().split(Regex("\\s+"))`.

> [!TRAP]
> **Silent integer overflow.** Kotlin `Int` arithmetic wraps on overflow, with no exception. `Int.MAX_VALUE + 1` is `Int.MIN_VALUE`, and a sentinel such as `Int.MAX_VALUE` plus one in a DP table becomes the smallest number and wins every `min`. Use `Long`, a sentinel such as `amount + 1`, or `Math.addExact` when overflow must fail loudly.

> [!TRAP]
> **Data class nodes in linked structures.** A `data class Node(val value: Int, var next: Node?)` generates `equals`, `hashCode` and `toString` that recurse through `next`. Comparing two long lists is O(n), printing one with a cycle is a `StackOverflowError`, and putting nodes in a `HashSet` hashes the whole chain. Use a plain `class` and compare node identity with `===`.

> [!WARNING]
> **Deep recursion.** Threads you create, including the pool threads behind `Dispatchers.Default` and `Dispatchers.IO`, have much smaller stacks than the main thread (around 1 MB by default on Android). A recursive DFS over a 100,000-node path can throw `StackOverflowError`. Offer the iterative version with an explicit `ArrayDeque`, or `DeepRecursiveFunction`, when input can be deep.

> [!WARNING]
> **`PriorityQueue` iteration is not sorted.** `for (x in heap)` and `heap.toString()` walk the internal array, which is only heap-ordered. Only repeated `poll()` returns elements in priority order. Comparing with `a - b` in a comparator can also overflow for large or negative values; use `compareBy`, `compareValues` or `Integer.compare`.

## Interview questions

### Q1. When do you use `IntArray`, `Array<Int>` and `List<Int>`?

Use `IntArray` for fixed-size numeric working storage: counters, DP tables, prefix sums, visited flags (`BooleanArray`). It compiles to a JVM `int[]`, so values are unboxed, contiguous and indexed in O(1) with no allocation per element. `Array<Int>` compiles to `Integer[]`, an array of references to boxed objects; it is rarely what you want. `List<Int>` (usually an `ArrayList<Integer>`) is the right return type for APIs and for results whose size you do not know up front, and it gets the full collection API. The cost is boxing: values outside -128 to 127 each allocate an `Integer`. In an answer, say it: "I use an `IntArray` for the DP table because it avoids boxing, and return a `List<Int>` because that is the idiomatic API type." Convert at the boundary with `toList()` or `toIntArray()`.

### Q2. What does `mutableMapOf()` return, and is iteration order guaranteed?

It returns a `LinkedHashMap`, so iteration follows insertion order, and re-inserting an existing key does not move it. The same holds for `mapOf`, `mutableSetOf`, `setOf`, `groupBy`, `associate` and `groupingBy().eachCount()`. `hashMapOf()` and `HashMap()` return a plain `HashMap` whose order is unspecified: for small `Int` keys it often looks sorted, which is an accident of hashing, not a contract. Use `sortedMapOf()` or `TreeMap` when you need sorted keys, and `LinkedHashMap(capacity, loadFactor, accessOrder = true)` when you want access order, which is the basis of an LRU cache. In an answer, rely on insertion order only when you built the map with an ordered builder, and say so.

### Q3. What do you use for a queue and a stack in Kotlin, and what is the `removeFirst` trap?

Use `kotlin.collections.ArrayDeque`: a ring buffer with O(1) operations at both ends. As a queue, `addLast` and `removeFirst`; as a stack, `addLast` and `removeLast` (or `removeLastOrNull`). Avoid `ArrayList.removeAt(0)` for a queue, because it shifts every element, and avoid `java.util.Stack`, which is synchronised and extends `Vector`. The trap is Android-specific: Java 21 added `removeFirst()` and `removeLast()` to `java.util.List`. With compileSdk 35+, calling them on a `MutableList` binds to the Java methods, which do not exist on devices below API 35, so the app crashes with `NoSuchMethodError`. `ArrayDeque`'s own members are Kotlin functions, so they are safe; on a list use `removeAt(0)` or `removeAt(lastIndex)`.

### Q4. How are strings indexed in Kotlin, and what changes when the input is Unicode?

`s[i]` returns the i-th UTF-16 code unit in O(1), and `s.length` counts code units. For ASCII and most European text, one `Char` is one character, so array-style algorithms work directly. Outside the Basic Multilingual Plane, a character such as an emoji is a surrogate pair of two `Char`s, so reversing or counting by `Char` gives wrong results. For code points use `s.codePoints()` (an `IntStream`, API 24+) or `codePointAt` with `Character.charCount`; for what users perceive as one character (an emoji with a skin tone, a flag), use `BreakIterator.getCharacterInstance()`. Also remember that `substring` copies, unlike Swift's `Substring`, and that `toCharArray()` is an O(n) copy worth doing once when you mutate characters in place.

### Q5. How do you build strings efficiently?

With one mutable buffer. `buildString { append(...) }` creates a `StringBuilder`, runs your block, and returns the final `String` with one copy. `joinToString(separator, prefix, postfix) { transform }` covers "join these pieces" in one call, and `repeat(n) { append(c) }` or `"ab".repeat(3)` cover repetition. `result += piece` inside a loop is O(n²) because each step copies the whole string. String templates (`"$a-$b"`) are compiled to a `StringBuilder` or `StringConcatFactory` call per expression, which is fine for one line and still quadratic when you accumulate in a loop. If you know the final size, `StringBuilder(capacity)` avoids regrowth.

### Q6. What is the idiomatic way to count in Kotlin?

For a whole collection, `groupingBy { key }.eachCount()` returns a `Map<K, Int>` in first-seen order in one pass without intermediate lists. For counting inside a loop, `counts.merge(key, 1, Int::plus)` does one lookup and inserts 1 when the key is missing. `counts[key] = counts.getOrDefault(key, 0) + 1` is clear but looks up twice. `getOrPut(key) { mutableListOf() }.add(x)` is the equivalent for grouping into lists. For a small fixed alphabet, an `IntArray(26)` is faster and smaller than any map. Mention boxing if the counts are in a map: each value update may allocate a new `Integer` outside the cache range, which is irrelevant in an interview and measurable in a hot loop.

### Q7. Is sorting stable in Kotlin, and how do you sort by several keys?

Sorting objects is stable: `sortedBy`, `sortedWith`, `sortWith` and `sort()` on lists go through `java.util` sorting (TimSort) for object arrays, and the Kotlin documentation states stability. Primitive arrays (`IntArray.sort()`) use a dual-pivot quicksort, which is not stable, but stability is meaningless for plain numbers. For several keys, build a comparator: `sortedWith(compareBy<Person>({ it.lastName }, { it.firstName }))` or `compareByDescending<Person> { it.score }.thenBy { it.name }`. Prefer explicit tie-breakers over relying on stability, because they document intent. `sorted()` returns a new list; `sort()` sorts a `MutableList` or array in place.

### Q8. How does Kotlin handle integer overflow, division and remainder?

Overflow wraps silently in two's complement: `Int.MAX_VALUE + 1 == Int.MIN_VALUE`, and `abs(Int.MIN_VALUE)` is still negative. No exception is thrown, so a wrong sentinel produces a wrong answer, not a crash. Use `Long` for sums and products of large inputs, `Math.addExact` and `Math.multiplyExact` when overflow must fail, and `(low + high) ushr 1` or `low + (high - low) / 2` for midpoints. Division truncates toward zero, and `%` takes the sign of the dividend: `-7 / 2 == -3`, `-7 % 3 == -1`. Kotlin's `mod` function takes the sign of the divisor, so `(-7).mod(3) == 2`, which is what you want for wrapping an index into a range. Money belongs in `Long` minor units or `BigDecimal`, never `Double`.

### Q9. When would you use a `Sequence` in a coding answer?

When you chain several transformations and consume only part of the result, or when the source is large or infinite. `list.asSequence().filter { isPrime(it) }.map { it * it }.first { it > 1000 }` processes one element at a time through the whole chain and stops at the first match, with no intermediate lists. On a `List`, each operator builds a full new list first. Do not reach for sequences by default: for small collections and single operations they add per-element overhead, and a sequence is re-evaluated every time you iterate it. `generateSequence(seed) { next }` and `sequence { yield(x) }` are good for lazily generated inputs such as Fibonacci or BFS frontiers in puzzles.

### Q10. Which heap do you use, and what are its traps?

`java.util.PriorityQueue`, a binary min-heap backed by an array. `add` and `poll` are O(log n), `peek` is O(1), `remove(element)` and `contains` are O(n). Pass a comparator for a max-heap or a custom order: `PriorityQueue(compareByDescending<Task> { it.priority })`. Traps: iterating or printing the queue does not give sorted order; there is no decrease-key operation, so Dijkstra pushes a new entry and skips stale ones when they are polled; and a comparator written as `a - b` overflows for large or negative values. If the interviewer forbids library classes, a heap is about 30 lines over an `ArrayList` with sift-up and sift-down.

### Q11. When do you compare with `==` and when with `===`, and should nodes be data classes?

`==` calls `equals` (structural equality, null-safe); `===` compares references. Linked-list and graph problems ask whether two references are the same node, which is `===`: Floyd's cycle detection, finding an intersection node, checking whether you returned to the start. Nodes should be plain classes, not data classes. A data class node generates `equals`, `hashCode` and `toString` that follow `next`, `left` and `right` recursively: equality becomes O(n), a cycle causes a `StackOverflowError` when printed, and a mutable node changes its hash after you put it in a set. Use data classes for small immutable values such as an `Interval` or a grid `Point`.

### Q12. When is recursion a risk on Android, and what are your options?

When depth grows with input size: DFS along a long path, the height of a degenerate tree, recursive descent over deeply nested JSON. App threads and coroutine pool threads have far smaller stacks than the main thread, so tens of thousands of frames can overflow. Options: rewrite with an explicit stack (`ArrayDeque` of nodes, or of node and state pairs); use BFS where the order does not matter; mark a self-recursive function whose recursive call is the last operation with `tailrec`, which the compiler turns into a loop; or wrap the recursion in `DeepRecursiveFunction`, which keeps its frames on the heap and is invoked with `callRecursive`. Say which you would pick and why.

```kotlin
class Tree(val left: Tree?, val right: Tree?)

// Height of a degenerate tree with a million levels, without a StackOverflowError.
val height = DeepRecursiveFunction<Tree?, Int> { node ->
    if (node == null) 0 else 1 + maxOf(callRecursive(node.left), callRecursive(node.right))
}
```

### Q13. How do you test a coding solution quickly?

Put your hand-worked examples and edge cases into a list of pairs and loop over them with `assertEquals(expected, actual, message)` from `kotlin.test`, with the input in the message so a failure names the case. On a whiteboard or a shared editor without a test runner, use `check(f(input) == expected) { "failed for $input" }` in `main`. For extra confidence, write a brute-force version and compare it with your optimised one on a few thousand random inputs from `Random(seed)`, using a fixed seed so failures reproduce. Mentioning that property-style check, even without writing it, is a strong senior signal.

### Q14. How would you make a stateful answer, such as a cache or rate limiter, safe across threads?

First decide whether it needs to be shared; most algorithm functions are pure and therefore safe. For a stateful class with short critical sections and a blocking API, `@Synchronized` methods or a `synchronized(lock) { }` block are simplest and correct. For many independent keys, a `ConcurrentHashMap` with `computeIfAbsent` avoids one global lock. For lock-free counters, `AtomicInteger` or `AtomicLong`. When callers are coroutines and the critical section may suspend (for example it calls a suspending loader), use `kotlinx.coroutines.sync.Mutex` with `withLock`: the compiler rejects a suspension point inside a `synchronized` block, and a `ReentrantLock` held across a suspension may be resumed, and so released, on a different thread. Say which one you would pick and why: `synchronized` for a synchronous API, `Mutex` for a suspending one.

### Q15. How do you represent "not found" or invalid input in an answer?

Return `T?` when "not found" is a normal outcome: `twoSum(...): Pair<Int, Int>?`, `firstUniqueIndex(s): Int?`. It is explicit in the type and callers handle it with `?:` or `?.let`. Returning `-1` mirrors `indexOf` and judge-site conventions, so it is acceptable when the interviewer's signature asks for it, but say that `Int?` is your preference. Use `require(capacity > 0) { "..." }` for invalid arguments (it throws `IllegalArgumentException`) and `check(...)` for broken state (`IllegalStateException`). Avoid `!!` in an answer unless the invariant is obvious and you say it out loud; an interviewer reads each `!!` as a possible crash.

### Q16. Which Kotlin features make an answer shorter without making it worse?

`when` with conditions for branching, destructuring for pairs and map entries (`for ((key, value) in map)`), `withIndex()` and `forEachIndexed`, `buildList` and `buildString`, `List(n) { ... }` and `IntArray(n) { ... }` for initialised storage, `coerceIn` for clamping, `?:` with `return` or `continue` for early exits, and local functions for recursive helpers that capture the input. What makes answers worse: chains of `let`, `also` and `apply` that hide control flow, `!!` scattered to silence the compiler, and long functional pipelines on hot paths that allocate a list per step. Clear loops over arrays are perfectly idiomatic Kotlin when performance is the point.

> [!SENIOR]
> A senior answer names the trade-off it made and the alternative it rejected in one sentence each: "an `IntArray` because the alphabet is fixed; with Unicode I would switch to a `HashMap<Int, Int>` over code points", "a `LinkedHashMap` in access order is a 10-line LRU, but I will write the linked list because you asked for the mechanism". Interviewers score that judgement as much as the code.

## Problem solving

### Arrays and strings

### Problem 1: Reverse the words in a sentence

Return the words of a sentence in reverse order, separated by single spaces, with no leading or trailing spaces.

- `"the sky is blue"` returns `"blue is sky the"`.
- `"  hello   world  "` returns `"world hello"`.

**Approach.** Split on spaces, drop the empty pieces, reverse and join. For the follow-up "in place with O(1) extra space", work on a `CharArray`: reverse the whole array, then reverse each word back.

**Complexity.** O(n) time. The simple version uses O(n) extra space for the pieces; the in-place version reverses inside its own array.

#### Solution

```kotlin
fun reverseWords(sentence: String): String =
    sentence.split(' ')
        .filter { it.isNotEmpty() } // Kotlin's split keeps empty pieces.
        .asReversed()               // A reversed view, no copy.
        .joinToString(" ")

/** Follow-up: reverse in place on a CharArray. Keeps the original spacing. */
fun reverseWordsInPlace(sentence: String): String {
    val chars = sentence.toCharArray()
    chars.reverse()
    var start = 0
    while (start < chars.size) {
        var end = start
        while (end < chars.size && chars[end] != ' ') end++
        chars.reverse(start, end) // Reverses the range [start, end) in place.
        start = end + 1
    }
    return String(chars)
}

fun main() {
    println(reverseWords("  hello   world  "))           // world hello
    println(reverseWordsInPlace("the sky is blue"))       // blue is sky the
    println("[" + reverseWordsInPlace("  hello   world  ") + "]") // [  world   hello  ]
}
```

**Kotlin notes.** `split(' ')` with a `Char` delimiter avoids regex. It returns every piece, including empty strings for repeated, leading and trailing spaces, which is why the `filter` is there; Java's `String.split` would drop only the trailing ones. `asReversed()` is an O(1) view, while `reversed()` copies. In the in-place version a surrogate pair is reversed twice (once with the whole array, once with its word), so it comes out in the right order; the simple version never splits a pair at all.

### Problem 2: Valid anagram

Return whether two strings are anagrams of each other.

- `"listen"`, `"silent"` returns `true`.
- `"rat"`, `"car"` returns `false`.

**Approach.** Count characters in one string and subtract with the other. For lowercase ASCII use an `IntArray(26)`. For general Unicode, count code points in a map, so that surrogate pairs are one unit.

**Complexity.** O(n) time. O(1) space for the 26-counter version, O(k) for k distinct code points otherwise.

#### Solution

```kotlin
/** Lowercase a to z only. Integer counters, no hashing, no boxing. */
fun isAnagramAscii(a: String, b: String): Boolean {
    if (a.length != b.length) return false
    val counts = IntArray(26)
    for (i in a.indices) {
        counts[a[i] - 'a']++
        counts[b[i] - 'a']--
    }
    return counts.all { it == 0 }
}

/** Any text: counts code points, so an emoji is one unit rather than two Chars. */
fun isAnagram(a: String, b: String): Boolean {
    if (a.length != b.length) return false // Same multiset of code points implies the same UTF-16 length.
    val counts = HashMap<Int, Int>()
    a.codePoints().forEach { counts.merge(it, 1, Int::plus) }
    b.codePoints().forEach { counts.merge(it, -1, Int::plus) }
    return counts.values.all { it == 0 }
}

fun main() {
    println(isAnagramAscii("listen", "silent")) // true
    println(isAnagramAscii("rat", "car"))       // false
    println(isAnagram("a😀b", "b😀a"))          // true
}
```

**Kotlin notes.** `a[i] - 'a'` subtracts two `Char`s and gives an `Int`, which is exactly the index you need. The early length check is O(1) because `length` is stored. Sorting both strings (`a.toCharArray().sorted() == b.toCharArray().sorted()`) is a valid O(n log n) answer worth mentioning as the first idea, and comparing two `List<Char>` with `==` is structural. Comparing two `CharArray`s with `==` would not be.

### Problem 3: Product of array except self

Return an array where each element is the product of all other elements, without division, in O(n).

- `[1, 2, 3, 4]` returns `[24, 12, 8, 6]`.
- `[-1, 1, 0, -3, 3]` returns `[0, 0, 9, 0, 0]`.

**Approach.** The answer at `i` is the product of everything to the left times everything to the right. Fill the result with prefix products in one pass, then multiply in suffix products in a second pass from the right.

**Complexity.** O(n) time, O(1) extra space beyond the output.

#### Solution

```kotlin
fun productExceptSelf(nums: IntArray): IntArray {
    val result = IntArray(nums.size)
    var prefix = 1
    for (i in nums.indices) {
        result[i] = prefix
        prefix *= nums[i]
    }
    var suffix = 1
    for (i in nums.indices.reversed()) {
        result[i] *= suffix
        suffix *= nums[i]
    }
    return result
}

fun main() {
    println(productExceptSelf(intArrayOf(1, 2, 3, 4)).contentToString())      // [24, 12, 8, 6]
    println(productExceptSelf(intArrayOf(-1, 1, 0, -3, 3)).contentToString()) // [0, 0, 9, 0, 0]
}
```

**Kotlin notes.** `contentToString()` prints an array's elements; `toString()` on an array prints a type and hash such as `[I@1b6d3586`. `nums.indices.reversed()` is an `IntProgression` from `lastIndex` down to 0 with no list allocated. Overflow wraps silently in `Int`, so mention `LongArray` if the inputs can be large.

### Hashing

### Problem 4: Two sum

Return the indices of two numbers that add up to the target, or `null` if there are none.

- `[2, 7, 11, 15]`, target 9 returns `(0, 1)`.
- `[3, 3]`, target 6 returns `(0, 1)`.

**Approach.** One pass with a map from value to index. For each number, check whether its complement has been seen; if not, record the number.

**Complexity.** O(n) time, O(n) space.

#### Solution

```kotlin
fun twoSum(nums: IntArray, target: Int): Pair<Int, Int>? {
    val seen = HashMap<Int, Int>(nums.size * 2) // Presized: no rehashing.
    nums.forEachIndexed { i, n ->
        seen[target - n]?.let { j -> return j to i } // Non-local return: forEachIndexed is inline.
        seen[n] = i
    }
    return null
}

fun main() {
    println(twoSum(intArrayOf(2, 7, 11, 15), 9)) // (0, 1)
    println(twoSum(intArrayOf(3, 3), 6))         // (0, 1)
    println(twoSum(intArrayOf(1, 2), 7))         // null
}
```

**Kotlin notes.** The `return` inside the lambda returns from `twoSum`, because `forEachIndexed` is an inline function; in a non-inline lambda it would not compile. Checking before inserting handles duplicates (`[3, 3]`) and stops a number pairing with itself. `target - n` can overflow for extreme values; with `Long` arithmetic you avoid that if the interviewer cares. The follow-up "the input is sorted" has an O(1)-space two-pointer answer.

### Problem 5: Group anagrams

Group words that are anagrams of each other, keeping groups in first-seen order.

- `["eat", "tea", "tan", "ate", "nat", "bat"]` returns `[[eat, tea, ate], [tan, nat], [bat]]`.

**Approach.** Give every word a canonical key: its sorted characters, or its letter counts. `groupBy` with that key does the rest, and because `groupBy` returns a `LinkedHashMap`, groups come out in first-seen order.

**Complexity.** Sorted key: O(n · k log k) for n words of length k. Count key: O(n · k).

#### Solution

```kotlin
fun groupAnagrams(words: List<String>): List<List<String>> =
    words.groupBy { word -> String(word.toCharArray().apply { sort() }) }.values.toList()

/** O(k) key per word for lowercase ASCII. The key is a String, never the IntArray itself. */
fun groupAnagramsByCount(words: List<String>): List<List<String>> =
    words.groupBy { word ->
        val counts = IntArray(26)
        for (c in word) counts[c - 'a']++
        counts.joinToString(",")
    }.values.toList()

fun main() {
    val words = listOf("eat", "tea", "tan", "ate", "nat", "bat")
    println(groupAnagrams(words))        // [[eat, tea, ate], [tan, nat], [bat]]
    println(groupAnagramsByCount(words)) // [[eat, tea, ate], [tan, nat], [bat]]
}
```

**Kotlin notes.** The count version is the classic Kotlin trap: keying the map by the `IntArray` compiles and silently puts every word in its own group, because arrays use identity equality. A `String` key (or `counts.toList()`) has structural equality. `apply { sort() }` sorts the fresh `CharArray` in place and returns it, which is a fair use of a scope function.

### Problem 6: First unique character

Return the index of the first character that appears exactly once, or `null`.

- `"leetcode"` returns 0.
- `"loveleetcode"` returns 2.
- `"aabb"` returns `null`.

**Approach.** Two passes: count every character, then find the first index whose character has count 1.

**Complexity.** O(n) time, O(k) space for k distinct characters (O(1) with a fixed alphabet).

#### Solution

```kotlin
fun firstUniqueIndex(s: String): Int? {
    val counts = s.groupingBy { it }.eachCount()
    return s.indices.firstOrNull { counts.getValue(s[it]) == 1 }
}

fun main() {
    println(firstUniqueIndex("leetcode"))          // 0
    println(firstUniqueIndex("loveleetcode"))      // 2
    println(firstUniqueIndex("aabb"))              // null
}
```

**Kotlin notes.** `getValue` throws if the key is missing, which documents that it cannot be missing here; `counts[c]!!` would say the same thing less clearly. The follow-up "the characters arrive as a stream and you must answer at any time" uses a `LinkedHashSet` of characters seen once (removing on the second sighting) plus a set of repeated characters; the first element of the linked set is the answer.

### Problem 7: Count subarrays that sum to k

Return how many contiguous subarrays sum to `k`. Values can be negative.

- `[1, 1, 1]`, k = 2 returns 2.
- `[1, 2, 3]`, k = 3 returns 2 (`[1, 2]` and `[3]`).
- `[1, -1, 0]`, k = 0 returns 3.

**Approach.** A subarray `(i, j]` sums to k when `prefix[j] - prefix[i] == k`. Walk once, keeping a running prefix sum and a map from each prefix sum to how many times it has occurred; at each step add the count of `sum - k`. Negative values rule out a sliding window, which is the point of the problem.

**Complexity.** O(n) time, O(n) space.

#### Solution

```kotlin
fun countSubarraysWithSum(nums: IntArray, k: Int): Long {
    val prefixCounts = HashMap<Long, Int>().apply { put(0L, 1) } // The empty prefix.
    var sum = 0L
    var count = 0L
    for (n in nums) {
        sum += n
        count += prefixCounts.getOrDefault(sum - k, 0)
        prefixCounts.merge(sum, 1, Int::plus)
    }
    return count
}

fun main() {
    println(countSubarraysWithSum(intArrayOf(1, 1, 1), 2))   // 2
    println(countSubarraysWithSum(intArrayOf(1, 2, 3), 3))   // 2
    println(countSubarraysWithSum(intArrayOf(1, -1, 0), 0))  // 3
}
```

**Kotlin notes.** The prefix sum is a `Long` because a long run of large values overflows `Int` silently. `sum - k` mixes `Long` and `Int` and promotes to `Long`, so the lookup key type matches; if `sum` were an `Int` and the map keyed by `Long`, `getOrDefault(sum - k, 0)` would not compile, which is a useful thing for the type checker to catch. The count is a `Long` too: 65,536 zeros with k = 0 already have more than `Int.MAX_VALUE` matching subarrays. Seeding the map with the empty prefix counts subarrays that start at index 0.

### Two pointers and sliding window

### Problem 8: Valid palindrome

Return whether a string is a palindrome considering only letters and digits, ignoring case.

- `"A man, a plan, a canal: Panama"` returns `true`.
- `"race a car"` returns `false`.

**Approach.** Two pointers from both ends, skipping characters that are not letters or digits, comparing case-insensitively.

**Complexity.** O(n) time, O(1) space.

#### Solution

```kotlin
fun isPalindrome(s: String): Boolean {
    var left = 0
    var right = s.lastIndex
    while (left < right) {
        when {
            !s[left].isLetterOrDigit() -> left++
            !s[right].isLetterOrDigit() -> right--
            s[left].lowercaseChar() != s[right].lowercaseChar() -> return false
            else -> {
                left++
                right--
            }
        }
    }
    return true
}

fun main() {
    println(isPalindrome("A man, a plan, a canal: Panama")) // true
    println(isPalindrome("race a car"))                     // false
    println(isPalindrome(""))                               // true
}
```

**Kotlin notes.** A `when` with no subject reads like a decision table and keeps one pointer move per iteration, which makes the loop easy to reason about. `isLetterOrDigit()` and `lowercaseChar()` are Unicode-aware for BMP characters. Building a filtered lowercase copy and comparing it with its reverse is a fine first answer (O(n) space) if you say why the two-pointer version is better.

### Problem 9: Longest substring without repeating characters

Return the length of the longest substring with all distinct characters.

- `"abcabcbb"` returns 3 (`"abc"`).
- `"pwwkew"` returns 3 (`"wke"`).
- `"abba"` returns 2.

**Approach.** Sliding window with a map from character to its last index. When the current character was seen inside the window, move the window start just past that position. The window never shrinks from the right.

**Complexity.** O(n) time, O(k) space for k distinct characters.

#### Solution

```kotlin
fun lengthOfLongestSubstring(s: String): Int {
    val lastSeen = HashMap<Char, Int>()
    var start = 0
    var best = 0
    for ((i, c) in s.withIndex()) {
        val previous = lastSeen[c]
        if (previous != null && previous >= start) start = previous + 1
        lastSeen[c] = i
        best = maxOf(best, i - start + 1)
    }
    return best
}

/** ASCII variant: an IntArray of last positions, -1 meaning unseen. */
fun lengthOfLongestSubstringAscii(s: String): Int {
    val lastSeen = IntArray(128) { -1 }
    var start = 0
    var best = 0
    for (i in s.indices) {
        val c = s[i].code
        if (lastSeen[c] >= start) start = lastSeen[c] + 1
        lastSeen[c] = i
        best = maxOf(best, i - start + 1)
    }
    return best
}

fun main() {
    println(lengthOfLongestSubstring("abcabcbb"))     // 3
    println(lengthOfLongestSubstring("pwwkew"))       // 3
    println(lengthOfLongestSubstring("abba"))         // 2
    println(lengthOfLongestSubstringAscii("bbbbb"))   // 1
}
```

**Kotlin notes.** The `previous >= start` check is what `"abba"` tests: when the second `a` arrives, its earlier position is already outside the window and must not move `start` backwards. `for ((i, c) in s.withIndex())` destructures an `IndexedValue` into the index and the character. `HashMap<Char, Int>` boxes both keys and values; the `IntArray(128)` version does not.

### Stacks and queues

### Problem 10: Valid brackets

Return whether every bracket in a string is closed in the correct order. Other characters are ignored.

- `"([]{})"` returns `true`.
- `"([)]"` returns `false`.
- `"(("` returns `false`.

**Approach.** Push opening brackets on a stack. For a closing bracket, pop and check that it matches. At the end, the stack must be empty.

**Complexity.** O(n) time, O(n) space in the worst case.

#### Solution

```kotlin
private val matching = mapOf(')' to '(', ']' to '[', '}' to '{')

fun isValidBrackets(s: String): Boolean {
    val stack = ArrayDeque<Char>()
    for (c in s) {
        when (c) {
            '(', '[', '{' -> stack.addLast(c)
            ')', ']', '}' -> if (stack.removeLastOrNull() != matching[c]) return false
        }
    }
    return stack.isEmpty()
}

fun main() {
    println(isValidBrackets("([]{})")) // true
    println(isValidBrackets("([)]"))   // false
    println(isValidBrackets("(("))     // false
    println(isValidBrackets(")"))      // false
}
```

**Kotlin notes.** `removeLastOrNull()` handles the "closing bracket with an empty stack" case in the same comparison: `null` never equals an opening bracket. A `when` used as a statement does not need an `else`, so other characters fall through. Interviewers like the early exit with an odd length (`if (s.length % 2 != 0) return false`) only when the input contains brackets alone; with other characters it is wrong, so ask.

### Problem 11: Days until a warmer temperature

For each day, return how many days you wait for a warmer temperature, or 0 if none comes.

- `[73, 74, 75, 71, 69, 72, 76, 73]` returns `[1, 1, 4, 2, 1, 1, 0, 0]`.

**Approach.** A monotonic stack of indices whose temperatures are decreasing. Each new day pops every colder day on the stack and fills in its answer, then pushes itself.

**Complexity.** O(n) time, because each index is pushed and popped at most once. O(n) space.

#### Solution

```kotlin
fun daysUntilWarmer(temperatures: IntArray): IntArray {
    val answer = IntArray(temperatures.size)
    val stack = ArrayDeque<Int>() // Indices; their temperatures decrease from bottom to top.
    for (i in temperatures.indices) {
        while (stack.isNotEmpty() && temperatures[stack.last()] < temperatures[i]) {
            val j = stack.removeLast()
            answer[j] = i - j
        }
        stack.addLast(i)
    }
    return answer
}

fun main() {
    val temps = intArrayOf(73, 74, 75, 71, 69, 72, 76, 73)
    println(daysUntilWarmer(temps).contentToString()) // [1, 1, 4, 2, 1, 1, 0, 0]
}
```

**Kotlin notes.** `stack.removeLast()` here is `kotlin.collections.ArrayDeque`'s own member function, so it is safe on every Android API level, unlike `removeLast()` on a `MutableList`. Saying "each index enters and leaves the stack once, so the nested loop is still O(n)" is the sentence that earns the marks; interviewers often push back on the nested `while`.

### Linked lists

Kotlin linked-list problems use a plain class, `class ListNode(var value: Int, var next: ListNode? = null)`, compared with `===`. Problem 12 defines two helpers, `listOfNodes` and `toList`, to build and print lists. The JVM garbage collector reclaims cycles, so unlike Swift there is no need for a weak back pointer in a doubly linked list, and releasing a very long list does not recurse.

### Problem 12: Reverse a linked list

Reverse a singly linked list and return the new head.

- `1 -> 2 -> 3` returns `3 -> 2 -> 1`.

**Approach.** Walk the list once, pointing each node's `next` at the previous node.

**Complexity.** O(n) time, O(1) space. A recursive version is shorter but uses O(n) stack.

#### Solution

```kotlin
class ListNode(var value: Int, var next: ListNode? = null)

fun listOfNodes(vararg values: Int): ListNode? =
    values.foldRight(null as ListNode?) { value, next -> ListNode(value, next) }

fun ListNode?.toList(): List<Int> = buildList {
    var node = this@toList
    while (node != null) {
        add(node.value)
        node = node.next
    }
}

fun reverse(head: ListNode?): ListNode? {
    var previous: ListNode? = null
    var current = head
    while (current != null) {
        val next = current.next
        current.next = previous
        previous = current
        current = next
    }
    return previous
}

fun main() {
    println(reverse(listOfNodes(1, 2, 3)).toList())          // [3, 2, 1]
    println(reverse(null).toList())                          // []
}
```

**Kotlin notes.** `current` is a local `var`, so the compiler smart-casts it to `ListNode` inside the loop after the `!= null` check; a `var` property of a class would not be smart-cast because another thread could change it. Mention the recursive version (reverse the rest, then point `head.next.next` back at `head`) and why its O(n) stack depth makes the loop the better answer for long lists.

### Problem 13: Detect a cycle and find where it starts

Return the node where a cycle begins, or `null` if the list has no cycle. Use O(1) extra space.

- `1 -> 2 -> 3 -> 4 -> back to 2` returns the node with value 2.

**Approach.** Floyd's algorithm. A slow pointer moves one step, a fast pointer two. If they meet, there is a cycle. Then move one pointer back to the head and advance both one step at a time; they meet at the start of the cycle. (If the distance from the head to the cycle start is a, the meeting point is a steps before the start when measured around the cycle.)

**Complexity.** O(n) time, O(1) space. The `HashSet` of visited nodes is the O(n)-space first idea.

#### Solution

```kotlin
class ListNode(var value: Int, var next: ListNode? = null)

fun cycleStart(head: ListNode?): ListNode? {
    var slow = head
    var fast = head
    while (fast?.next != null) {
        slow = slow?.next
        fast = fast.next?.next
        if (slow === fast) {
            var a = head
            var b = slow
            while (a !== b) {
                a = a?.next
                b = b?.next
            }
            return a
        }
    }
    return null
}

fun main() {
    val nodes = List(4) { ListNode(it + 1) }      // 1, 2, 3, 4
    nodes.zipWithNext { a, b -> a.next = b }
    nodes.last().next = nodes[1]                  // 4 -> 2 makes the cycle.
    println(cycleStart(nodes[0])?.value)          // 2
    println(cycleStart(ListNode(1, ListNode(2)))?.value) // null
}
```

**Kotlin notes.** Identity comparison (`===`, `!==`) is the whole point: two different nodes with equal values are not the same position. `fast?.next != null` lets the compiler treat `fast` as non-null inside the loop, so `fast.next` needs no `!!`. A `HashSet<ListNode>` would work only because `ListNode` is a plain class with identity `hashCode`; with a data class it would hash the whole remaining list on every insert and, on a cycle, recurse until a `StackOverflowError`.

### Trees and graphs

```kotlin
class TreeNode(val value: Int, var left: TreeNode? = null, var right: TreeNode? = null)
```

Trees use the same plain-class rule. For graphs, an adjacency list `List<MutableList<Int>>` or `Map<Int, List<Int>>` is the usual representation; for grids, work on the arrays directly and use a `BooleanArray` grid or the input itself for visited marks.

```mermaid
flowchart TD
  A["Traversal needed"] --> B{"Need levels or shortest path in unweighted graph?"}
  B -->|"Yes"| C["BFS with ArrayDeque"]
  B -->|"No"| D{"Depth bounded and small?"}
  D -->|"Yes"| E["Recursive DFS, local fun"]
  D -->|"No or unknown"| F["Iterative DFS with an explicit stack"]
  A --> G{"Dependencies between nodes?"}
  G -->|"Yes"| H["Topological sort, Kahn with in-degrees"]
```

### Problem 14: Level order traversal

Return a binary tree's values level by level.

- Tree `3, (9), (20, 15, 7)` returns `[[3], [9, 20], [15, 7]]`.

**Approach.** BFS with a queue. At the start of each level the queue holds exactly that level's nodes, so read its size and process that many.

**Complexity.** O(n) time, O(w) space for the widest level.

#### Solution

```kotlin
class TreeNode(val value: Int, var left: TreeNode? = null, var right: TreeNode? = null)

fun levelOrder(root: TreeNode?): List<List<Int>> {
    if (root == null) return emptyList()
    val levels = mutableListOf<List<Int>>()
    val queue = ArrayDeque<TreeNode>().apply { addLast(root) }
    while (queue.isNotEmpty()) {
        levels += List(queue.size) { // Size is read once, before the lambda runs.
            val node = queue.removeFirst()
            node.left?.let(queue::addLast)
            node.right?.let(queue::addLast)
            node.value
        }
    }
    return levels
}

fun main() {
    val root = TreeNode(3, TreeNode(9), TreeNode(20, TreeNode(15), TreeNode(7)))
    println(levelOrder(root)) // [[3], [9, 20], [15, 7]]
    println(levelOrder(null)) // []
}
```

**Kotlin notes.** `List(n) { ... }` calls the lambda n times, with n evaluated once, so children added during the level do not extend it. `queue::addLast` is a bound reference to the deque's member function. Follow-ups: zigzag order (add to the front of the level list on odd levels, or reverse it), right side view (the last value of each level), and average per level.

### Problem 15: Validate a binary search tree

Return whether every node is greater than all nodes in its left subtree and less than all nodes in its right subtree.

- `2, (1), (3)` returns `true`.
- `5, (1), (4, (3), (6))` returns `false`, because 4 is in the right subtree of 5.

**Approach.** Pass down the open interval each node must fall into. The left child inherits the upper bound of its parent's value, the right child the lower bound. Checking only a node against its direct children is the classic wrong answer.

**Complexity.** O(n) time, O(h) stack for tree height h.

#### Solution

```kotlin
class TreeNode(val value: Int, var left: TreeNode? = null, var right: TreeNode? = null)

fun isValidBst(root: TreeNode?): Boolean {
    // Nullable bounds mean "unbounded", so Int.MIN_VALUE and Int.MAX_VALUE are valid node values.
    fun valid(node: TreeNode?, low: Int?, high: Int?): Boolean {
        if (node == null) return true
        if (low != null && node.value <= low) return false
        if (high != null && node.value >= high) return false
        return valid(node.left, low, node.value) && valid(node.right, node.value, high)
    }
    return valid(root, null, null)
}

/** Iterative in-order traversal: values must strictly increase. No recursion depth risk. */
fun isValidBstIterative(root: TreeNode?): Boolean {
    val stack = ArrayDeque<TreeNode>()
    var node = root
    var previous: Int? = null
    while (node != null || stack.isNotEmpty()) {
        while (node != null) {
            stack.addLast(node)
            node = node.left
        }
        val current = stack.removeLast()
        if (previous != null && current.value <= previous) return false
        previous = current.value
        node = current.right
    }
    return true
}

fun main() {
    println(isValidBst(TreeNode(2, TreeNode(1), TreeNode(3))))                               // true
    println(isValidBst(TreeNode(5, TreeNode(1), TreeNode(4, TreeNode(3), TreeNode(6)))))     // false
    println(isValidBstIterative(TreeNode(Int.MIN_VALUE, null, TreeNode(Int.MAX_VALUE))))     // true
}
```

**Kotlin notes.** A local function captures nothing here but keeps the helper next to its only caller. Using `Int?` bounds instead of `Long.MIN_VALUE` sentinels is cleaner and handles the edge values correctly; the sentinel version works too, and saying why `Int.MIN_VALUE` would break an `Int` sentinel is a good detail.

### Problem 16: Number of islands

Count the groups of horizontally or vertically connected `'1'` cells in a grid of `'1'` and `'0'`.

```text
11000
11000
00100
00011
```

returns 3.

**Approach.** Scan every cell. When you find an unvisited land cell, count an island and flood-fill it with BFS, marking cells as visited when they are enqueued.

**Complexity.** O(rows · cols) time and space.

#### Solution

```kotlin
fun countIslands(grid: Array<CharArray>): Int {
    if (grid.isEmpty()) return 0
    val rows = grid.size
    val cols = grid[0].size
    val seen = Array(rows) { BooleanArray(cols) }
    val directions = arrayOf(intArrayOf(1, 0), intArrayOf(-1, 0), intArrayOf(0, 1), intArrayOf(0, -1))
    val queue = ArrayDeque<Int>() // Cells encoded as row * cols + col: one Int instead of a Pair.
    var islands = 0
    for (r in 0 until rows) {
        for (c in 0 until cols) {
            if (grid[r][c] != '1' || seen[r][c]) continue
            islands++
            seen[r][c] = true
            queue.addLast(r * cols + c)
            while (queue.isNotEmpty()) {
                val cell = queue.removeFirst()
                val cr = cell / cols
                val cc = cell % cols
                for ((dr, dc) in directions) {
                    val nr = cr + dr
                    val nc = cc + dc
                    if (nr in 0 until rows && nc in 0 until cols && grid[nr][nc] == '1' && !seen[nr][nc]) {
                        seen[nr][nc] = true // Mark on enqueue, or cells get queued twice.
                        queue.addLast(nr * cols + nc)
                    }
                }
            }
        }
    }
    return islands
}

fun main() {
    val grid = listOf("11000", "11000", "00100", "00011").map { it.toCharArray() }.toTypedArray()
    println(countIslands(grid)) // 3
}
```

**Kotlin notes.** `for ((dr, dc) in directions)` destructures each `IntArray` with its `component1()` and `component2()`. Encoding a cell as one `Int` avoids allocating a `Pair<Int, Int>` per cell, which boxes both numbers. `x in 0 until n` compiles to two comparisons, not a range object. A recursive DFS is shorter but can overflow the stack on a large all-land grid; say that if you choose it.

### Problem 17: Course schedule (topological order)

There are `n` courses and pairs `(course, prerequisite)`. Return an order in which all courses can be taken, or `null` if the prerequisites contain a cycle.

- n = 4, `[(1, 0), (2, 0), (3, 1), (3, 2)]` returns `[0, 1, 2, 3]`.
- n = 2, `[(0, 1), (1, 0)]` returns `null`.

**Approach.** Kahn's algorithm. Build the graph from prerequisite to course and count in-degrees. Start with all courses that have no prerequisites; taking a course lowers the in-degree of its dependents, and any that reach zero join the queue. If not every course was taken, there is a cycle.

**Complexity.** O(V + E) time and space.

#### Solution

```kotlin
fun courseOrder(numCourses: Int, prerequisites: List<Pair<Int, Int>>): List<Int>? {
    val graph = List(numCourses) { mutableListOf<Int>() }
    val inDegree = IntArray(numCourses)
    for ((course, prerequisite) in prerequisites) {
        graph[prerequisite] += course
        inDegree[course]++
    }
    val queue = ArrayDeque((0 until numCourses).filter { inDegree[it] == 0 })
    val order = ArrayList<Int>(numCourses)
    while (queue.isNotEmpty()) {
        val course = queue.removeFirst()
        order += course
        for (next in graph[course]) {
            if (--inDegree[next] == 0) queue.addLast(next)
        }
    }
    return if (order.size == numCourses) order else null
}

fun main() {
    println(courseOrder(4, listOf(1 to 0, 2 to 0, 3 to 1, 3 to 2))) // [0, 1, 2, 3]
    println(courseOrder(2, listOf(0 to 1, 1 to 0)))                 // null
}
```

**Kotlin notes.** `graph[prerequisite] += course` resolves to `plusAssign` on the `MutableList` element; it is unambiguous because `List` has no `set` operator for the alternative `graph[i] = graph[i] + course`. `--inDegree[next]` decrements the array element in place and yields the new value. In an Android context the same algorithm orders module initialisers or Gradle-style task graphs; mentioning it ties the puzzle to real work.

### Binary search

### Problem 18: Search in a rotated sorted array

A sorted array of distinct values was rotated at an unknown pivot. Return the index of `target` or `null`, in O(log n).

- `[4, 5, 6, 7, 0, 1, 2]`, target 0 returns 4.
- Same array, target 3 returns `null`.

**Approach.** Binary search. At every step at least one half, `[low, mid]` or `[mid, high]`, is sorted. Check whether the target lies inside the sorted half by comparing with its ends; if it does, search there, otherwise search the other half.

**Complexity.** O(log n) time, O(1) space.

#### Solution

```kotlin
fun searchRotated(nums: IntArray, target: Int): Int? {
    var low = 0
    var high = nums.lastIndex
    while (low <= high) {
        val mid = (low + high) ushr 1
        when {
            nums[mid] == target -> return mid
            nums[low] <= nums[mid] -> // Left half is sorted.
                if (target >= nums[low] && target < nums[mid]) high = mid - 1 else low = mid + 1
            else ->                    // Right half is sorted.
                if (target > nums[mid] && target <= nums[high]) low = mid + 1 else high = mid - 1
        }
    }
    return null
}

fun main() {
    val nums = intArrayOf(4, 5, 6, 7, 0, 1, 2)
    println(searchRotated(nums, 0)) // 4
    println(searchRotated(nums, 3)) // null
    println(searchRotated(intArrayOf(1), 1)) // 0
}
```

**Kotlin notes.** `(low + high) ushr 1` is how `java.util.Arrays.binarySearch` computes the midpoint: the unsigned shift gives the right answer even if the sum overflows. With duplicates allowed, `nums[low] == nums[mid]` gives no information and the worst case becomes O(n); interviewers often ask that as the follow-up.

### Heaps

### Problem 19: Top K frequent elements

Return the k most frequent values, most frequent first.

- `[1, 1, 1, 2, 2, 3]`, k = 2 returns `[1, 2]`.

**Approach.** Count with a map, then keep a min-heap of size k ordered by count: push every entry and pop when the heap grows past k. What remains are the k largest counts. Popping gives them smallest first, so reverse at the end. The O(n) alternative is bucket sort by count.

**Complexity.** O(n log k) time, O(n) space for the counts.

#### Solution

```kotlin
import java.util.PriorityQueue

fun topKFrequent(nums: IntArray, k: Int): List<Int> {
    val counts = HashMap<Int, Int>()
    for (n in nums) counts.merge(n, 1, Int::plus)

    val heap = PriorityQueue<Pair<Int, Int>>(compareBy { it.second }) // (value, count), min count on top.
    for ((value, count) in counts) {
        heap.add(value to count)
        if (heap.size > k) heap.poll()
    }
    return buildList { while (heap.isNotEmpty()) add(heap.poll().first) }.asReversed()
}

fun main() {
    println(topKFrequent(intArrayOf(1, 1, 1, 2, 2, 3), 2))        // [1, 2]
}
```

**Kotlin notes.** Storing `Pair`s rather than the map's `Map.Entry` objects keeps the heap independent of the map. `compareBy { it.second }` avoids the overflow-prone `a - b` comparator. Ties between equal counts come out in an arbitrary order; add `.thenBy { it.first }` if the interviewer wants a deterministic answer. The O(n) alternative puts each value in bucket `count` of an `Array(n + 1) { mutableListOf<Int>() }` and reads buckets from the highest down until it has k values.

### Dynamic programming

### Problem 20: Coin change

Return the fewest coins that make up `amount`, or `null` if it cannot be made. Each coin can be used any number of times.

- coins `[1, 2, 5]`, amount 11 returns 3 (5 + 5 + 1).
- coins `[2]`, amount 3 returns `null`.

**Approach.** Bottom-up DP: `dp[a]` is the fewest coins for amount `a`. `dp[0] = 0`, and `dp[a] = 1 + min(dp[a - c])` over coins `c <= a`. Use `amount + 1` as "impossible", because no answer can need more than `amount` coins.

**Complexity.** O(amount · coins) time, O(amount) space.

#### Solution

```kotlin
fun coinChange(coins: IntArray, amount: Int): Int? {
    val impossible = amount + 1 // Safe sentinel: Int.MAX_VALUE + 1 would wrap to Int.MIN_VALUE.
    val dp = IntArray(amount + 1) { impossible }
    dp[0] = 0
    for (a in 1..amount) {
        for (coin in coins) {
            if (coin <= a && dp[a - coin] + 1 < dp[a]) dp[a] = dp[a - coin] + 1
        }
    }
    return dp[amount].takeIf { it <= amount }
}

fun main() {
    println(coinChange(intArrayOf(1, 2, 5), 11)) // 3
    println(coinChange(intArrayOf(2), 3))        // null
    println(coinChange(intArrayOf(1), 0))        // 0
}
```

**Kotlin notes.** The sentinel is the Kotlin-specific talking point: with `Int.MAX_VALUE` as "impossible", `dp[a - coin] + 1` wraps to a negative number and becomes the minimum, so the function returns nonsense without failing. `takeIf` turns the sentinel into `null` in one expression. The greedy "largest coin first" answer is wrong in general (coins `[1, 3, 4]`, amount 6: greedy gives 3 coins, the optimum is 2) and interviewers like hearing that counterexample.

### Problem 21: Longest increasing subsequence

Return the length of the longest strictly increasing subsequence.

- `[10, 9, 2, 5, 3, 7, 101, 18]` returns 4 (for example `2, 3, 7, 18`).
- `[7, 7, 7]` returns 1.

**Approach.** Patience sorting. Keep `tails`, where `tails[i]` is the smallest possible tail of an increasing subsequence of length `i + 1`. For each value, binary-search the first tail that is not smaller and replace it, or append if there is none. The number of tails is the answer. The O(n²) DP is the first answer to give, then improve.

**Complexity.** O(n log n) time, O(n) space.

#### Solution

```kotlin
fun lengthOfLis(nums: IntArray): Int {
    val tails = IntArray(nums.size)
    var size = 0
    for (x in nums) {
        var low = 0
        var high = size
        while (low < high) { // Lower bound of x in tails[0 until size].
            val mid = (low + high) ushr 1
            if (tails[mid] < x) low = mid + 1 else high = mid
        }
        tails[low] = x
        if (low == size) size++
    }
    return size
}

fun main() {
    println(lengthOfLis(intArrayOf(10, 9, 2, 5, 3, 7, 101, 18))) // 4
    println(lengthOfLis(intArrayOf(0, 1, 0, 3, 2, 3)))           // 4
    println(lengthOfLis(intArrayOf(7, 7, 7)))                     // 1
}
```

**Kotlin notes.** `tails` is not itself a valid subsequence, only a record of the best tails; say so before the interviewer asks. Using lower bound (first tail `>= x`) gives a strictly increasing subsequence; upper bound would allow equal values. `java.util.Arrays.binarySearch(tails, 0, size, x)` works too, because the values in `tails` are strictly increasing.

### Intervals

### Problem 22: Merge overlapping intervals

Merge all overlapping intervals. Intervals that touch (`[1, 4]` and `[4, 5]`) count as overlapping.

- `[1, 3], [2, 6], [8, 10], [15, 18]` returns `[1, 6], [8, 10], [15, 18]`.

**Approach.** Sort by start. Walk the sorted list; if an interval starts at or before the end of the last merged one, extend that one, otherwise start a new one.

**Complexity.** O(n log n) time for the sort, O(n) space for the output.

#### Solution

```kotlin
data class Interval(val start: Int, val end: Int) {
    override fun toString() = "[$start, $end]"
}

fun merge(intervals: List<Interval>): List<Interval> {
    val merged = mutableListOf<Interval>()
    for (interval in intervals.sortedBy { it.start }) {
        val last = merged.lastOrNull()
        if (last != null && interval.start <= last.end) {
            merged[merged.lastIndex] = last.copy(end = maxOf(last.end, interval.end))
        } else {
            merged += interval
        }
    }
    return merged
}

fun main() {
    println(merge(listOf(Interval(1, 3), Interval(2, 6), Interval(8, 10), Interval(15, 18))))
    // [[1, 6], [8, 10], [15, 18]]
    println(merge(listOf(Interval(1, 4), Interval(4, 5)))) // [[1, 5]]
}
```

**Kotlin notes.** An interval is exactly what data classes are for: a small immutable value with structural equality and `copy`. `maxOf(last.end, interval.end)` handles an interval fully contained in the previous one (`[1, 10]` then `[2, 3]`). Returning `List<Interval>` while building a `MutableList` internally keeps the API read-only.

### Problem 23: Minimum meeting rooms

Given meetings as `[start, end)` intervals, return the minimum number of rooms needed.

- `[0, 30], [5, 10], [15, 20]` returns 2.
- `[7, 10], [2, 4]` returns 1.

**Approach.** Sort by start. Keep a min-heap of end times of meetings in progress. For each meeting, if the earliest end is at or before its start, that room is free: pop it. Push the meeting's end. The heap size at the end is the answer (it never shrinks below the peak because each meeting pops at most one).

**Complexity.** O(n log n) time, O(n) space.

#### Solution

```kotlin
import java.util.PriorityQueue

data class Interval(val start: Int, val end: Int)

fun minMeetingRooms(meetings: List<Interval>): Int {
    val endTimes = PriorityQueue<Int>()
    for (meeting in meetings.sortedBy { it.start }) {
        if (endTimes.isNotEmpty() && endTimes.peek() <= meeting.start) endTimes.poll()
        endTimes.add(meeting.end)
    }
    return endTimes.size
}

fun main() {
    val a = listOf(Interval(0, 30), Interval(5, 10), Interval(15, 20))
    println(minMeetingRooms(a))                                  // 2
    println(minMeetingRooms(listOf(Interval(7, 10), Interval(2, 4)))) // 1
}
```

**Kotlin notes.** `PriorityQueue<Int>()` with no comparator uses natural order, so it is a min-heap of boxed `Integer`s. `peek()` returns a platform type `Int!` that is `null` on an empty queue; the `isNotEmpty()` check comes first for that reason. A meeting that starts exactly when another ends reuses its room (`<=`), matching the half-open definition; ask which definition the interviewer means. The heap-free alternative sorts starts and ends into two `IntArray`s and sweeps them with two pointers.

### Design problems

### Problem 24: LRU cache

Implement a least-recently-used cache with a fixed capacity and O(1) `get` and `set`. Reading or writing a key makes it the most recently used. Adding beyond capacity evicts the least recently used key.

- Capacity 2: set `a`, set `b`, get `a`, set `c`. Now `b` is evicted and `a` is still present.

**Approach.** Two answers. The short one uses `LinkedHashMap` in access order with `removeEldestEntry`, which is exactly an LRU. The one most interviewers want is a `HashMap` from key to node plus a doubly linked list: the head is the most recent, the tail the least recent, and both moves are O(1).

**Complexity.** O(1) per operation, O(capacity) space.

#### Solution

```kotlin
/** The ten-line version: LinkedHashMap with accessOrder = true. */
class LinkedLruCache<K, V>(private val capacity: Int) {
    private val map = object : LinkedHashMap<K, V>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?): Boolean = size > capacity
    }

    operator fun get(key: K): V? = map[key] // A get moves the entry to the end.
    operator fun set(key: K, value: V) { map[key] = value }
}

/** The mechanism: a hash map plus a doubly linked list. */
class LruCache<K : Any, V : Any>(private val capacity: Int) {
    private class Node<K, V>(val key: K, var value: V) {
        var prev: Node<K, V>? = null
        var next: Node<K, V>? = null
    }

    init {
        require(capacity > 0) { "capacity must be positive, was $capacity" }
    }

    private val nodes = HashMap<K, Node<K, V>>()
    private var head: Node<K, V>? = null // Most recently used.
    private var tail: Node<K, V>? = null // Least recently used.

    val size: Int get() = nodes.size

    operator fun get(key: K): V? {
        val node = nodes[key] ?: return null
        moveToFront(node)
        return node.value
    }

    operator fun set(key: K, value: V) {
        val existing = nodes[key]
        if (existing != null) {
            existing.value = value
            moveToFront(existing)
            return
        }
        val node = Node(key, value)
        nodes[key] = node
        addFront(node)
        if (nodes.size > capacity) {
            val evicted = tail!! // Non-null: the list holds capacity + 1 nodes.
            unlink(evicted)
            nodes.remove(evicted.key)
        }
    }

    private fun addFront(node: Node<K, V>) {
        node.prev = null
        node.next = head
        head?.prev = node
        head = node
        if (tail == null) tail = node
    }

    private fun unlink(node: Node<K, V>) {
        val prev = node.prev
        val next = node.next
        if (prev != null) prev.next = next else head = next
        if (next != null) next.prev = prev else tail = prev
        node.prev = null
        node.next = null
    }

    private fun moveToFront(node: Node<K, V>) {
        if (head === node) return
        unlink(node)
        addFront(node)
    }
}

fun main() {
    val cache = LruCache<String, Int>(capacity = 2)
    cache["a"] = 1
    cache["b"] = 2
    cache["a"]          // "a" is now the most recent.
    cache["c"] = 3      // Evicts "b".
    println("${cache["b"]} ${cache["a"]} ${cache.size}") // null 1 2

    val short = LinkedLruCache<String, Int>(2)
    short["a"] = 1; short["b"] = 2; short["a"]; short["c"] = 3
    println("${short["b"]} ${short["a"]}") // null 1
}
```

**Kotlin notes.** `operator fun get` and `set` give the cache map-like syntax (`cache["a"] = 1`). `prev` and `next` are copied into locals in `unlink` so the compiler can smart-cast them; `var` properties of a class are never smart-cast. There is no ownership problem with the two-way links, because the garbage collector handles cycles. The class is not thread-safe: for shared use, mark the public methods `@Synchronized` (note that even `get` mutates the list) or guard them with one lock. Android ships `android.util.LruCache` (and `androidx.collection.LruCache`), which is thread-safe, sizes entries with `sizeOf`, and is the right answer in production for a memory cache of bitmaps.

> [!SENIOR]
> Say when you would not write this at all. For an image memory cache, `LruCache` with `sizeOf` returning the bitmap's byte count and a budget of a fraction of `ActivityManager.memoryClass` is the standard answer, and an image library such as Coil already does it. Write your own only when eviction order is part of the product behaviour (a "recently viewed" list), and then decide whether it must survive process death, which means it belongs in Room or DataStore, not in memory.

### Problem 25: Rate limiter

Implement a sliding-window limiter that allows at most `limit` calls in any rolling window, and a token bucket that allows bursts up to `capacity` and refills at a steady rate. Make both testable without waiting in real time and safe for concurrent callers. Then add a per-key limiter.

- Sliding window, limit 2 per second: calls at 0 ms, 100 ms and 200 ms return `true, true, false`; a call at 1,050 ms returns `true`.

**Approach.** Inject the clock as a `() -> Long` returning nanoseconds, so tests control time. The sliding window keeps timestamps in a deque and drops those older than the window. The token bucket stores a token count and the last refill time and adds tokens for the elapsed time on each call. A `ConcurrentHashMap` holds one limiter per key.

**Complexity.** Token bucket O(1) per call and O(1) space. Sliding window amortised O(1) per call and O(limit) space.

#### Solution

```kotlin
import java.util.concurrent.ConcurrentHashMap

class SlidingWindowLimiter(
    private val limit: Int,
    private val windowNanos: Long,
    private val nowNanos: () -> Long = System::nanoTime,
) {
    private val timestamps = ArrayDeque<Long>()

    @Synchronized
    fun tryAcquire(): Boolean {
        val now = nowNanos()
        while (timestamps.isNotEmpty() && now - timestamps.first() >= windowNanos) timestamps.removeFirst()
        if (timestamps.size >= limit) return false
        timestamps.addLast(now)
        return true
    }
}

class TokenBucket(
    private val capacity: Int,
    private val refillPerSecond: Double,
    private val nowNanos: () -> Long = System::nanoTime,
) {
    private var tokens = capacity.toDouble()
    private var lastRefill = nowNanos()

    @Synchronized
    fun tryAcquire(): Boolean {
        val now = nowNanos()
        val elapsedSeconds = (now - lastRefill) / 1_000_000_000.0
        tokens = minOf(capacity.toDouble(), tokens + elapsedSeconds * refillPerSecond)
        lastRefill = now
        if (tokens < 1.0) return false
        tokens -= 1.0
        return true
    }
}

/** One limiter per key; computeIfAbsent creates each limiter exactly once, without a global lock. */
class KeyedRateLimiter(private val newLimiter: () -> SlidingWindowLimiter) {
    private val limiters = ConcurrentHashMap<String, SlidingWindowLimiter>()
    fun tryAcquire(key: String): Boolean = limiters.computeIfAbsent(key) { newLimiter() }.tryAcquire()
}

fun main() {
    val ms = 1_000_000L
    var now = 0L // Fake clock in nanoseconds.

    val window = SlidingWindowLimiter(limit = 2, windowNanos = 1_000 * ms) { now }
    println(listOf(0L, 100L, 200L).map { now = it * ms; window.tryAcquire() }) // [true, true, false]
    now = 1_050 * ms
    println(window.tryAcquire())                                              // true

    now = 0L
    val bucket = TokenBucket(capacity = 2, refillPerSecond = 1.0) { now }
    println(List(3) { bucket.tryAcquire() }) // [true, true, false]
    now = 1_000 * ms
    println(bucket.tryAcquire())             // true

    val perUser = KeyedRateLimiter { SlidingWindowLimiter(1, 1_000 * ms) { now } }
    println(listOf(perUser.tryAcquire("ana"), perUser.tryAcquire("ana"), perUser.tryAcquire("ben")))
    // [true, false, true]
}
```

**Kotlin notes.** `System.nanoTime()` is monotonic, so changing the device clock cannot open or close the window; `System.currentTimeMillis()` can jump. On Android, `SystemClock.elapsedRealtimeNanos()` is the monotonic clock that keeps counting in deep sleep, which matters for limits measured in minutes. A trailing lambda fills the `nowNanos` parameter, which keeps the test code short. `@Synchronized` is enough because the critical sections are tiny and never suspend; for a suspending API you would use a coroutine `Mutex` and `withLock`. `computeIfAbsent` runs the factory at most once per key, so two threads cannot create two limiters for the same user.

> [!SENIOR]
> In an app, a client-side limiter protects your own backend from a bug (a retry loop, a scroll listener firing requests) and smooths analytics bursts. It never replaces the server's limit. Say what happens when a call is refused (queue it, drop it, or surface an error) and honour `Retry-After` on HTTP 429 responses, for example by retrying an idempotent call after a suspending `delay` with backoff; sleeping inside an OkHttp interceptor would block one of its threads.

## Recap

- Primitives in arrays, objects in collections: `IntArray` and `BooleanArray` for counters, DP tables and visited flags; `List<Int>` for results; say which and why.
- `mutableMapOf`, `groupBy` and `eachCount` preserve insertion order; `HashMap` does not; `TreeMap` gives sorted keys and nearest-key queries.
- Use `kotlin.collections.ArrayDeque` for queues and stacks; never `removeAt(0)` in a loop, and never `MutableList.removeFirst()` on Android with compileSdk 35+.
- Strings are immutable UTF-16: `s[i]` is O(1) but a `Char` is a code unit; build output with `buildString` or `joinToString`, never `+=` in a loop.
- Arrays have identity equality: never use them as map keys; convert to a `String` or `List` key and compare with `contentEquals`.
- Integer overflow wraps silently: use `Long`, safe sentinels such as `amount + 1`, and `(low + high) ushr 1`.
- Linked nodes are plain classes compared with `===`; data classes are for small immutable values such as intervals.
- `java.util.PriorityQueue` is the heap: `compareBy` comparators, no sorted iteration, no decrease-key.
- Offer an iterative version, `tailrec` or `DeepRecursiveFunction` when recursion depth grows with the input.
- Inject time into limiters and caches, guard shared state with `@Synchronized`, `ConcurrentHashMap` or a coroutine `Mutex`, and finish with a table-driven test or a spoken list of cases.
