---
title: Collections & Sequences
summary: Read-only vs mutable interfaces, the JVM classes behind listOf and friends, persistent collections, the operator toolbox, eager vs lazy evaluation with sequences, arrays, complexity and key hashing.
level: core
tags: [android, kotlin, collections, sequences, persistent-collections, arrays, performance]
checked: 2026-12-23
---

## Overview

Kotlin collections look simple: `listOf`, `map`, `filter`, done. Interviewers use them to find out whether you know what sits underneath. Three ideas carry most of the interview:

1. **Read-only is not immutable.** `List<T>` is an interface without mutation methods. The object behind it may be an `ArrayList` that someone else is still changing, and Java code can mutate it freely.
2. **Collections are eager, sequences are lazy.** A chain of `map` and `filter` on a `List` builds a full intermediate list per step. The same chain on a `Sequence` pushes one element at a time through every step and can stop early. Neither is always faster.
3. **Equality and hashing decide correctness.** A mutable key in a `HashSet`, an array inside a data class, or a `===` on boxed numbers all produce bugs that compile cleanly.

On Android this shows up everywhere: list state in a ViewModel, diffing feeds, Compose stability, grouping chat messages, deduplicating paginated results. A senior answer connects the API to allocation cost, thread safety and the guarantee each type actually gives.

> [!NOTE]
> Java collection internals (HashMap buckets and treeification, `LinkedHashMap` as an LRU cache, fail-fast iterators, `SparseArray`) live in Java for Android Engineers. Compose stability of collections lives in the Jetpack Compose section. This page covers the Kotlin view.

## How it works under the hood

### The interface hierarchy

Kotlin splits every collection type into a read-only interface and a mutable one that extends it.

```mermaid
flowchart TD
  IT["Iterable of out T"] --> C["Collection of out T"]
  IT --> MIT["MutableIterable of T"]
  C --> L["List of out T"]
  C --> S["Set of out T"]
  C --> MC["MutableCollection of T"]
  MIT --> MC
  L --> ML["MutableList of T"]
  MC --> ML
  S --> MS["MutableSet of T"]
  MC --> MS
  M["Map of K, out V"] --> MM["MutableMap of K, V"]
```

Two details matter in interviews:

- **Variance.** `List<out E>` is covariant, so a `List<Dog>` is a `List<Animal>`. `MutableList<E>` is invariant, because you could add a `Cat` through a `MutableList<Animal>` view. Read-only interfaces can be covariant precisely because they have no methods that take `E` as input (apart from `contains` and `indexOf`, which are annotated `@UnsafeVariance`).
- **`Map` is not a `Collection`.** It exposes `keys`, `values` and `entries` views instead.

### Mapped types: one Java interface, two Kotlin views

On the JVM there is no separate class for a read-only list. The compiler maps both `kotlin.collections.List` and `kotlin.collections.MutableList` to `java.util.List`. The read-only interface is a compile-time restriction only.

| Kotlin type | Java type at runtime | What Java sees |
| --- | --- | --- |
| `List<T>` / `MutableList<T>` | `java.util.List` | A fully mutable `List` |
| `Set<T>` / `MutableSet<T>` | `java.util.Set` | A fully mutable `Set` |
| `Map<K, V>` / `MutableMap<K, V>` | `java.util.Map` | A fully mutable `Map` |
| `Iterable<T>` | `java.lang.Iterable` | Has `remove()` on its iterator |

Consequences:

- A Java method receiving your `List<String>` can call `add`, and the call succeeds or throws depending on the real object.
- A list coming from Java has a platform type, shown as `(Mutable)List<String!>!`. Kotlin lets you treat it as either. Since Kotlin 2.3.20 the compiler recognises JetBrains `@Unmodifiable` and `@UnmodifiableView` on Java declarations and reports a type mismatch when you assign such a collection to a mutable type (a warning in 2.3.20, with an error planned for 2.5).
- You can downcast: `(list as MutableList).add(x)` compiles and may work. That is why "read-only" is a promise about *your* access, not about the object.

### What the factory functions really return (JVM)

| Call | Runtime class | Mutable through a cast? |
| --- | --- | --- |
| `emptyList()` | `kotlin.collections.EmptyList` (singleton) | No, any write throws |
| `listOf(x)` | `java.util.Collections.SingletonList` | No |
| `listOf(a, b, c)` | `java.util.Arrays.ArrayList` (from `asList`) | `set` works, `add` and `remove` throw |
| `mutableListOf()` / `arrayListOf()` | `java.util.ArrayList` | Yes |
| `setOf(a, b)` / `mutableSetOf()` | `java.util.LinkedHashSet` (insertion order) | Yes for the mutable call, and the read-only one is also a `LinkedHashSet` |
| `hashSetOf()` | `java.util.HashSet` (no order) | Yes |
| `mapOf(a to 1, b to 2)` / `mutableMapOf()` | `java.util.LinkedHashMap` (insertion order) | Yes |
| `sortedSetOf()` / `sortedMapOf()` | `java.util.TreeSet` / `TreeMap` | Yes |
| `buildList { }` | Internal `ListBuilder`, frozen after the block | No, writes throw after build |
| `someCollection.toList()` | `emptyList`, `listOf(single)` or a fresh `ArrayList` | Yes for 2+ elements |

The last row surprises people: `toList()` on a collection of two or more elements returns a new `ArrayList` typed as `List`. It is a defensive *copy*, which is what you want when exposing state, but it is not frozen.

> [!TIP]
> Ordering is part of the contract you get by default: `setOf`, `mapOf`, `groupBy`, `associate`, `distinct` and `toSet` all preserve insertion order because they are backed by `LinkedHashSet` and `LinkedHashMap`. Use `hashSetOf` and `hashMapOf` only when you want to give that up for a little memory.

### Persistent (truly immutable) collections

`kotlinx.collections.immutable` adds two families of interfaces:

- `ImmutableList`, `ImmutableSet`, `ImmutableMap`: read-only interfaces whose contract says the contents never change.
- `PersistentList`, `PersistentSet`, `PersistentMap`: immutable collections with copy-returning operations that share structure with the original.

Internally a `PersistentList` is a bit-partitioned vector trie with a branching factor of 32 plus a tail buffer, and the hash-based set and map are hash array mapped tries. An update copies only the path from the root to the changed leaf, so it costs `O(log32 n)` time and memory instead of copying the whole collection. `persistentMapOf` and `persistentSetOf` keep insertion order; `persistentHashMapOf` and `persistentHashSetOf` do not.

Version 0.5 renamed the copy-returning operations to participles, following a Kotlin naming convention for operations that return a modified copy: `adding`, `removing`, `putting`, `replacingAt`, `cleared`. The old names (`add`, `put`) still compile in 0.5.x with a deprecation warning. Builders (`builder()`, `mutate { }`) give you a temporarily mutable view for batch updates. The `+` and `-` operators also work, but you must import them from `kotlinx.collections.immutable` so they win over the standard library versions that would return a plain `List`.

Why it matters on Android: a ViewModel can hand out a `PersistentList` and know no one can mutate it, appending one chat message does not copy 5,000 messages, and the Compose compiler treats the `kotlinx.collections.immutable` types as stable (the Compose section covers what that buys you).

### Eager collections vs lazy sequences

Collection operators such as `map` and `filter` are `inline` extension functions on `Iterable`. Each call runs to completion and allocates a new list before the next call starts. A `Sequence` is a lazy, pull-based iterator chain: intermediate operators only wrap the previous sequence, and nothing runs until a terminal operator (`toList`, `first`, `sum`, `forEach`) pulls elements.

```mermaid
flowchart LR
  subgraph EAGER["List: horizontal, step by step"]
    E1["1, 2, 3, 4"] -->|"map all"| E2["new list of 4"]
    E2 -->|"filter all"| E3["new list of 2"]
    E3 -->|"first"| E4["result"]
  end
  subgraph LAZY["Sequence: vertical, element by element"]
    S1["element 1"] -->|"map"| S2["filter"]
    S2 -->|"rejected"| S3["pull element 2"]
    S3 -->|"map then filter"| S4["accepted: first returns"]
  end
```

With a sequence, `first { }` stops pulling once it has an answer, so elements 3 and 4 are never mapped at all.

Operators fall into three groups:

| Kind | Examples | Behaviour in a sequence |
| --- | --- | --- |
| Stateless intermediate | `map`, `filter`, `mapNotNull`, `onEach`, `take`, `drop`, `flatMap` | One element in, zero or more out, no buffering |
| Stateful intermediate | `sorted`, `sortedBy`, `distinct`, `windowed`, `chunked` | Must buffer some or all elements before emitting |
| Terminal | `toList`, `first`, `count`, `sum`, `fold`, `forEach`, `any` | Starts the pull; short-circuiting ones (`first`, `any`, `find`) stop early |

`distinct` buffers a `HashSet` of seen keys but still streams; `sorted` must consume everything before emitting the first element, which removes the benefit of laziness for that step.

### Why sequences can be slower

Sequence operators are not `inline`. Each step allocates a wrapper object (`TransformingSequence`, `FilteringSequence`) holding a lambda object, and every element goes through an iterator `hasNext` and `next` plus a virtual `invoke` call per stage. Collection operators inline their lambdas into a plain loop. So:

- For small collections (tens or hundreds of elements) and short chains, the list version is usually as fast or faster and is easier to debug.
- For long chains on large inputs, or when a short-circuiting terminal can skip most of the work, sequences win because they avoid intermediate lists.
- For primitives, both `List<Int>` and `Sequence<Int>` box every element. An `IntArray` with a loop does not.

Measure with a benchmark (Jetpack Microbenchmark on device) before claiming one is faster. The JIT and ART AOT profiles change the picture between a laptop and a phone.

### Building sequences

- `asSequence()` wraps an existing iterable.
- `sequenceOf(a, b, c)`.
- `generateSequence(seed) { next }` produces elements until the function returns `null`.
- `sequence { yield(x); yieldAll(list) }` is a coroutine-based builder. The block is a restricted suspend lambda (`SequenceScope` is annotated `@RestrictsSuspension`), so `yield` and `yieldAll` are the only suspend functions it can call; each `yield` suspends until the consumer asks for the next element. No threads are involved.

Some sequences can be iterated only once. `iterator.asSequence()` and `generateSequence(nextFunction)` without a seed are wrapped with `constrainOnce()`, and a second terminal operation throws `IllegalStateException`. `File.useLines { }` hands you a sequence that is valid only inside the block.

### Arrays vs lists

| | `Array<Int>` | `IntArray` | `List<Int>` |
| --- | --- | --- | --- |
| JVM type | `Integer[]` | `int[]` | `java.util.List` of `Integer` |
| Boxing | Yes | No | Yes |
| Size | Fixed | Fixed | Fixed or growable by implementation |
| `==` | Identity | Identity | Structural |
| Variance | Invariant in Kotlin | n/a | Covariant (`List<out E>`) |

Kotlin arrays are invariant, unlike Java arrays, which are covariant and fail at runtime with `ArrayStoreException`. Use `Array<out Any>` for a read-only projection. Arrays compare by identity: use `contentEquals`, `contentHashCode` and `contentToString`, and never put an array inside a data class without overriding `equals` and `hashCode` (the IDE warns you).

### Complexity of common operations

| Operation | `ArrayList` | `ArrayDeque` (Kotlin) | `LinkedHashSet` / `HashSet` | `LinkedHashMap` / `HashMap` | `TreeMap` |
| --- | --- | --- | --- | --- | --- |
| Get by index | O(1) | O(1) | n/a | n/a | n/a |
| Add at end | Amortised O(1) | Amortised O(1) | O(1) average | O(1) average | O(log n) |
| Add or remove at front | O(n) | O(1) | n/a | n/a | n/a |
| `contains` / `in` | O(n) | O(n) | O(1) average | O(1) average by key | O(log n) |
| Remove by value | O(n) | O(n) | O(1) average | O(1) average by key | O(log n) |

Operators have their own costs: `distinct` is O(n) with O(n) extra memory, `sorted` is O(n log n) and stable (Java's TimSort for objects), `groupBy` is O(n), and calling `list.contains` inside a loop over another list is O(n times m). The fix is almost always to build a `Set` or a `Map` first.

### Equality and hashing

- `List == List` compares elements in order across implementations: `listOf(1, 2) == mutableListOf(1, 2)` is `true`. A `Set` equals another `Set` with the same elements, regardless of order. A `List` never equals a `Set`.
- Hash-based collections call `hashCode` once at insertion to choose a bucket. If a key's `hashCode` changes afterwards, the entry is stranded: `contains` looks in the wrong bucket and returns `false`, yet iteration still finds it.
- Data classes generate `equals` and `hashCode` from primary constructor properties only. A `var` in the primary constructor is a mutable key waiting to happen; a property declared in the body is ignored by equality.
- `===` on boxed numbers is identity. The JVM caches `Integer` values from -128 to 127, so `===` appears to work in tests with small numbers and fails in production with large IDs.

## Code examples

### Exposing state without leaking mutability

```kotlin
class CartStore {
    // Private mutable state, never handed out directly.
    private val items = mutableListOf<CartItem>()

    // BAD: callers get a live view of the same ArrayList.
    // They can cast it back to MutableList, or see it change while iterating.
    val leakyItems: List<CartItem> get() = items

    // GOOD: a defensive copy. Costs O(n) per read, so do it at boundaries,
    // not inside tight loops.
    val snapshot: List<CartItem> get() = items.toList()

    fun add(item: CartItem) {
        items += item
    }
}

data class CartItem(val sku: String, val quantity: Int)
```

The idiomatic modern alternative is to keep state in a `StateFlow` of an immutable value and replace it on every change (the Kotlin 2.4 explicit backing field form is shown in the Modern Kotlin topic):

```kotlin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

class CartViewModelState {
    private val _items = MutableStateFlow<List<CartItem>>(emptyList())
    val items: StateFlow<List<CartItem>> = _items.asStateFlow()

    fun add(item: CartItem) {
        // `+` on a List returns a NEW list: the old one stays untouched,
        // so collectors never observe a half-updated list.
        _items.update { current -> current + item }
    }
}
```

### Persistent collections for large, frequently updated state

```kotlin
import kotlinx.collections.immutable.PersistentList
import kotlinx.collections.immutable.mutate
import kotlinx.collections.immutable.persistentListOf
import kotlinx.collections.immutable.toPersistentList

data class ChatState(
    // PersistentList: appending shares structure with the previous version.
    val messages: PersistentList<Message> = persistentListOf(),
)

data class Message(val id: String, val text: String)

fun ChatState.withIncoming(message: Message): ChatState =
    copy(messages = messages.adding(message)) // O(log32 n), not O(n)

fun ChatState.withPage(page: List<Message>): ChatState =
    copy(
        // mutate {} gives a builder for batch changes, then freezes it.
        // Inserting at the front still shifts every element: O(n), unlike an append.
        messages = messages.mutate { builder -> builder.addAll(0, page) },
    )

fun fromNetwork(raw: List<Message>): PersistentList<Message> = raw.toPersistentList()
```

### The operator toolbox on a realistic model

```kotlin
data class Order(
    val id: String,
    val customerId: String,
    val status: Status,
    val totalCents: Long,
    val items: List<String>,
)

enum class Status { PENDING, PAID, REFUNDED }

fun report(orders: List<Order>) {
    // groupBy: Map<K, List<V>>, insertion-ordered (LinkedHashMap).
    val byCustomer: Map<String, List<Order>> = orders.groupBy { it.customerId }

    // groupingBy + eachCount: counts without building the inner lists.
    val countByStatus: Map<Status, Int> = orders.groupingBy { it.status }.eachCount()

    // associateBy: key -> element. Duplicate keys: the LAST one wins.
    val byId: Map<String, Order> = orders.associateBy { it.id }

    // associateWith: element -> value.
    val itemCounts: Map<Order, Int> = orders.associateWith { it.items.size }

    // partition: one pass, two lists.
    val (paid, notPaid) = orders.partition { it.status == Status.PAID }

    // fold: accumulate with an explicit initial value (safe on empty lists).
    val revenue: Long = paid.fold(0L) { acc, order -> acc + order.totalCents }
    // sumOf is the clearer choice for this specific case.
    val revenue2: Long = paid.sumOf { it.totalCents }

    // reduce throws on an empty list. reduceOrNull does not.
    val biggest: Order? = orders.reduceOrNull { a, b -> if (a.totalCents >= b.totalCents) a else b }
    // maxByOrNull says the same thing more clearly.
    val biggest2: Order? = orders.maxByOrNull { it.totalCents }

    // flatMap: one-to-many, flattened.
    val allSkus: Set<String> = orders.flatMap { it.items }.toSet()

    // windowed and chunked.
    val movingAvg: List<Double> = orders.map { it.totalCents }.windowed(3) { it.average() }
    val batches: List<List<Order>> = orders.chunked(50) // last chunk may be smaller

    // zip: pairs up to the shorter length. zipWithNext: adjacent pairs.
    val deltas: List<Long> = orders.map { it.totalCents }.zipWithNext { a, b -> b - a }

    // Multi-key, stable sort.
    val sorted = orders.sortedWith(
        compareBy<Order> { it.status }.thenByDescending { it.totalCents },
    )

    println("$byCustomer $countByStatus $byId $itemCounts $notPaid $revenue $revenue2")
    println("$biggest $biggest2 $allSkus $movingAvg $batches $deltas $sorted")
}
```

### Eager vs lazy: watch the order

```kotlin
fun main() {
    val numbers = listOf(1, 2, 3, 4)

    println("List:")
    val fromList = numbers
        .map { println("map $it"); it * 10 }
        .filter { println("filter $it"); it > 15 }
        .first()
    println("result $fromList")

    println("Sequence:")
    val fromSequence = numbers.asSequence()
        .map { println("map $it"); it * 10 }
        .filter { println("filter $it"); it > 15 }
        .first()
    println("result $fromSequence")
}
```

Output:

```text
List:
map 1
map 2
map 3
map 4
filter 10
filter 20
filter 30
filter 40
result 20
Sequence:
map 1
filter 10
map 2
filter 20
result 20
```

The list version maps every element, then filters every element. The sequence version processes element by element and stops after the second one.

### Sequences that pay off: large or infinite input

```kotlin
import java.io.File

// Reads a large log line by line. Never loads the whole file into memory.
// The sequence is only valid INSIDE useLines; returning it would read a closed file.
fun firstCrash(logFile: File): String? =
    logFile.useLines { lines ->
        lines
            .filter { "FATAL EXCEPTION" in it }
            .map { it.substringAfter("FATAL EXCEPTION:").trim() }
            .firstOrNull()
    }

// Infinite sequence with generateSequence: exponential backoff delays.
fun backoffDelays(initialMs: Long, maxMs: Long): Sequence<Long> =
    generateSequence(initialMs) { previous -> (previous * 2).coerceAtMost(maxMs) }

// Coroutine-based builder: paginated reading expressed as a flat sequence.
fun pagedIds(pageSize: Int, fetchPage: (offset: Int) -> List<Int>): Sequence<Int> = sequence {
    var offset = 0
    while (true) {
        val page = fetchPage(offset)
        yieldAll(page)              // suspends between elements until the consumer pulls
        if (page.size < pageSize) break
        offset += pageSize
    }
}

fun demo() {
    println(backoffDelays(500, 30_000).take(8).toList())
    // [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]
}
```

### Arrays, primitive arrays and content equality

```kotlin
fun arrays() {
    val boxed: Array<Int> = arrayOf(1, 2, 3)          // Integer[]
    val primitive: IntArray = intArrayOf(1, 2, 3)     // int[], no boxing

    println(boxed == arrayOf(1, 2, 3))                // false: identity
    println(boxed contentEquals arrayOf(1, 2, 3))     // true
    println(primitive.contentToString())              // [1, 2, 3]

    // Primitive arrays avoid boxing in hot paths, for example pixel or sensor buffers.
    val samples = FloatArray(1024)
    var sum = 0f
    for (value in samples) sum += value               // compiles to an indexed loop over float[]

    // Spread operator copies the array into the vararg parameter.
    val list = listOf(*boxed)
    println(list)
}

// Data class with an array: must override equals/hashCode, or two equal
// payloads will not be equal and HashSet deduplication silently fails.
data class Frame(val id: Long, val pixels: IntArray) {
    override fun equals(other: Any?): Boolean =
        other is Frame && id == other.id && pixels.contentEquals(other.pixels)

    override fun hashCode(): Int = 31 * id.hashCode() + pixels.contentHashCode()
}
```

### The mutable key bug

```kotlin
data class Filter(var query: String, var tags: Set<String>)

fun main() {
    val active = mutableSetOf<Filter>()
    val filter = Filter("kotlin", setOf("android"))
    active += filter

    filter.query = "compose"            // hashCode changes after insertion

    println(filter in active)            // false: looks in the bucket for the NEW hash
    println(active.any { it == filter }) // true: linear scan finds it
    active -= filter                     // does nothing, the entry is stranded
    println(active.size)                 // 1
}
```

Fix: make keys immutable (`val` everywhere, read-only collections inside), or key the map by a stable ID.

## Pitfalls and interview traps

> [!TRAP]
> **"`List` is immutable in Kotlin."** It is read-only. The interface has no mutating methods, but the object may be an `ArrayList` another reference still mutates, Java can mutate it, and a cast to `MutableList` compiles. If you need immutability, copy (`toList()`), or use `kotlinx.collections.immutable`.

> [!TRAP]
> **"Sequences are always faster."** They avoid intermediate collections and can short-circuit, but their operators are not inline: each stage allocates a wrapper and a lambda object and adds virtual calls per element. For small lists and short chains, plain collection operators are often faster. `sorted()` in a sequence buffers everything anyway.

> [!TRAP]
> **Iterating a once-only sequence twice.** `iterator().asSequence()` and seedless `generateSequence` are constrained to one iteration and throw `IllegalStateException` on the second terminal call. Returning the sequence from `File.useLines` reads a closed reader. Materialise with `toList()` if you need it twice.

> [!TRAP]
> **`associateBy` silently drops duplicates.** If two elements produce the same key, the last one wins without warning. Use `groupBy` when keys can repeat, or check `size` before and after.

> [!TRAP]
> **`reduce` on an empty list throws** `UnsupportedOperationException`. `first()`, `last()`, `single()` and `max()` style calls throw `NoSuchElementException`. Prefer `fold`, `reduceOrNull`, `firstOrNull` and `maxOrNull` on data from the network or the database.

> [!TRAP]
> **`array1 == array2` is identity.** Arrays do not override `equals`. A data class with an array property gets identity-based equality for that property, so DiffUtil and `distinctUntilChanged` treat equal frames as different.

> [!WARNING]
> **`removeFirst()` and `removeLast()` on `MutableList` can crash below API 35.** Java 21 added `List.removeFirst()` and `removeLast()`, and Android exposes them from API 35. When you compile against SDK 35 or later, a Kotlin call may bind to the new Java member instead of the Kotlin extension, and older devices throw `NoSuchMethodError`. Use `removeAt(0)` and `removeAt(lastIndex)` (or `removeFirstOrNull()`), and keep lint's `NewApi` check as an error.

> [!WARNING]
> **Modifying a collection while iterating it** throws `ConcurrentModificationException` for the JDK collections, even on a single thread. Use `removeAll { }` / `retainAll { }`, iterate a copy, or use the iterator's `remove()`.

## Interview questions

### Q1. What is the difference between `List` and `MutableList`, and is a `List` immutable?

`List<T>` is a read-only interface: it has `get`, `size`, `contains` and iteration, but no `add` or `remove`. `MutableList<T>` extends it with mutation methods. Neither says anything about whether the underlying object can change.

On the JVM both map to `java.util.List`, so at runtime there is one type. `listOf(1, 2, 3)` returns an `Arrays.asList` wrapper whose `set` works and whose `add` throws. `mutableListOf()` returns an `ArrayList`. If I expose a private `ArrayList` as `List`, callers cannot mutate it through the interface, but they see every change I make and can cast it back.

So read-only is a compile-time view restriction. For a real guarantee I either take a defensive copy at the boundary or use `ImmutableList` / `PersistentList`, whose contract is that the contents never change.

### Q2. Why is `List` covariant but `MutableList` invariant?

A type can be covariant (`out`) when it only produces values of its type parameter. `List<out E>` only returns `E` from `get` and iteration, so a `List<Dog>` can safely be used as a `List<Animal>`: everything you read out is still an `Animal`.

`MutableList<E>` also consumes `E` through `add(element: E)`. If `MutableList<Dog>` were a `MutableList<Animal>`, you could add a `Cat` to a list of dogs. That is exactly the bug Java arrays have (`ArrayStoreException` at runtime). Kotlin makes the mutable interface invariant so the compiler rejects it.

`List` does have `contains(element: E)` and `indexOf(element: E)`, which take `E` as input. They are marked `@UnsafeVariance` because they do not store the element, so the variance rule can be relaxed for them safely.

### Q3. What do `listOf`, `setOf` and `mapOf` return on the JVM, and why does it matter?

| Call | Class |
| --- | --- |
| `listOf()` | `EmptyList` singleton |
| `listOf(x)` | `Collections.singletonList` |
| `listOf(a, b, ...)` | `Arrays.asList` wrapper |
| `setOf(a, b)` | `LinkedHashSet` |
| `mapOf(a to 1, b to 2)` | `LinkedHashMap` |

It matters for three reasons. Ordering: `setOf` and `mapOf` preserve insertion order, so iterating a map built from JSON keeps the server's order. Behaviour on casts: some return values are partly writable (`set` on the `asList` wrapper), others throw on any write. Memory: `LinkedHashMap` costs more per entry than `HashMap`; for a cache with millions of entries `hashMapOf` may be justified, but for UI-sized data the predictable order is worth it.

### Q4. Explain eager vs lazy evaluation with collections and sequences.

Collection operators are eager and horizontal: each operator processes the whole input and allocates a new collection before the next operator runs. `list.map { }.filter { }.first()` maps every element, filters every element, then takes the first.

Sequences are lazy and vertical: intermediate operators return wrapper sequences and do nothing. When a terminal operator pulls an element, it flows through the whole chain before the next one is pulled. `first()` stops pulling after the first match, so most elements are never touched.

The trade-off is per-element overhead. Sequence operators are not inline, so each stage is an object holding a lambda object, and each element pays iterator and virtual call costs. Lists inline everything into loops but allocate intermediate lists.

> [!SENIOR]
> A senior answer gives the decision rule rather than a slogan: use sequences for large or unbounded input, long chains, or short-circuiting terminals (`first`, `any`, `take`); use plain collections for small UI-sized lists and single operations; and benchmark on a device with Jetpack Microbenchmark before rewriting hot code. Also mention that `Flow` is the asynchronous analogue: cold, lazy and element by element, but with suspension.

### Q5. When is a sequence slower than a list?

Four common cases:

1. **Small inputs.** With 20 elements the cost of wrapper objects and virtual calls is larger than the cost of a couple of small intermediate lists.
2. **One or two operations.** `list.map { }` is a single inlined loop. `list.asSequence().map { }.toList()` adds a wrapper, an iterator and a final copy.
3. **Stateful operators.** `sorted()` or `sortedBy()` must buffer everything, so the laziness is lost and you still pay the overhead.
4. **You need the result twice.** A sequence re-runs the whole chain on every terminal operation. Materialise once with `toList()`.

Primitives are boxed in both `List<Int>` and `Sequence<Int>`; if that is the cost, the answer is `IntArray` and a loop, not sequences.

### Q6. What does this print?

```kotlin
val result = sequenceOf(3, 1, 2)
    .onEach { print("a$it ") }
    .sorted()
    .onEach { print("b$it ") }
    .first()
println("= $result")
```

`a3 a1 a2 b1 = 1`. `sorted()` is a stateful operator: to emit its first element it must pull every upstream element, so all three `a` prints happen first. After sorting it emits `1`, which passes the second `onEach`, and `first()` stops pulling. `b2` and `b3` never print. This is a good example of laziness being partially defeated by a buffering operator.

### Q7. How does the `sequence { }` builder work?

`sequence { }` takes a suspend lambda with `SequenceScope<T>` as the receiver. `SequenceScope` is annotated `@RestrictsSuspension`, so inside the block you can only call its own suspend functions, `yield` and `yieldAll`, not `delay` or arbitrary suspend functions.

Under the hood the block compiles to a coroutine state machine, like any suspend lambda. The iterator returned by the sequence starts the coroutine when you call `hasNext()`. Each `yield(value)` stores the value and suspends; `next()` returns it, and the following `hasNext()` resumes the coroutine until the next `yield` or the end. Everything runs on the caller's thread, synchronously, with no dispatcher.

That makes it ideal for generators: tree traversals, paginated reading from a synchronous source, or interleaving data. For asynchronous producers, use `flow { }` instead.

### Q8. What is the difference between `groupBy`, `associateBy`, `associate` and `groupingBy`?

| Function | Result | Duplicate keys |
| --- | --- | --- |
| `groupBy { key }` | `Map<K, List<T>>` | Collected into the list |
| `associateBy { key }` | `Map<K, T>` | Last wins |
| `associate { key to value }` | `Map<K, V>` | Last wins |
| `associateWith { value }` | `Map<T, V>` | Elements are the keys |
| `groupingBy { key }` | `Grouping<T, K>`, lazy | Aggregated by `eachCount`, `fold`, `reduce`, `aggregate` |

`groupingBy` is the efficient choice when you only want an aggregate per key: `words.groupingBy { it }.eachCount()` counts in one pass without building a list per key. All of them return a `LinkedHashMap`, so keys keep the order of first appearance.

### Q9. What are persistent collections and when would you use them on Android?

Persistent collections (`kotlinx.collections.immutable`) are immutable collections with operations that return a modified copy while sharing most of their internal structure with the original. A `PersistentList` is a 32-way vector trie: adding an element copies only the path to the changed leaf, so it is `O(log32 n)`, effectively constant for realistic sizes, instead of the `O(n)` copy of `list + element`.

I use them for large state that changes often and is shared: a chat history in a ViewModel, an undo stack in an editor, the selection set in a photo grid. Each version is safe to hand to Compose, to another thread, or to an undo history, because nobody can mutate it.

Trade-offs: reads are slower than `ArrayList` (a tree walk instead of an array index), memory per element is higher, and it is another dependency. The library is still marked Alpha (pre-1.0) and renamed its copy-returning operations to `adding`, `putting` and similar in 0.5, so pin the version and plan for migrations. For a list of 30 items replaced once per screen load, `List` plus `toList()` is simpler.

> [!SENIOR]
> Mention Compose: the Compose compiler treats the `kotlinx.collections.immutable` interfaces as stable, while `List` is an interface it cannot prove immutable. With strong skipping (the default) an unstable parameter is still compared by instance identity, so the practical difference is smaller than it used to be. The real benefit is the guarantee, not just skipping.

### Q10. How do you avoid O(n squared) in collection code?

The usual culprit is a membership test or lookup on a `List` inside a loop:

```kotlin
// O(n * m): contains is a linear scan of blockedIds for each post
val visible = posts.filter { it.authorId !in blockedIds }   // blockedIds: List<String>

// O(n + m): build the Set once
val blocked = blockedIds.toHashSet()
val visibleFast = posts.filter { it.authorId !in blocked }
```

Other patterns: replace nested `find` calls with `associateBy` to build an index, use `ArrayDeque` instead of `removeAt(0)` on an `ArrayList` for queues, and avoid `list + element` in a loop (each `+` copies the list, which is quadratic overall; use `buildList` or a `MutableList`).

### Q11. What is `buildList` and why use it?

`buildList { }` (and `buildSet`, `buildMap`, `buildString`) gives you a `MutableList` receiver inside the block and returns a read-only `List` afterwards. The returned object is frozen: writes through a cast throw.

```kotlin
fun menu(isAdmin: Boolean, hasDrafts: Boolean): List<MenuItem> = buildList {
    add(MenuItem.Home)
    if (hasDrafts) add(MenuItem.Drafts)
    if (isAdmin) {
        add(MenuItem.Users)
        add(MenuItem.Audit)
    }
}

enum class MenuItem { Home, Drafts, Users, Audit }
```

It replaces the `val list = mutableListOf(); ...; return list` pattern with one expression, keeps mutation local to the block, and gives a better guarantee than returning the `ArrayList` typed as `List`. You can pass a capacity (`buildList(expectedSize) { }`) to avoid resizing.

### Q12. Arrays vs lists: what are the differences in Kotlin?

Arrays are fixed-size, mutable, and map directly to JVM arrays. `Array<Int>` is `Integer[]` (boxed), `IntArray` is `int[]` (primitive). Lists are interfaces over growable or fixed implementations and always box primitives.

Key differences:

- **Equality**: arrays use identity; use `contentEquals`. Lists compare structurally.
- **Variance**: Kotlin arrays are invariant, so `Array<String>` is not an `Array<Any>`, which avoids Java's runtime `ArrayStoreException`.
- **Performance**: primitive arrays avoid boxing and pointer chasing. Use them for pixel buffers, audio samples, sensor data and tight numeric loops.
- **API**: arrays have most of the same operators (`map`, `filter`), which return `List`, not arrays.

In app-level code I default to lists and use primitive arrays only where profiling shows boxing or memory cost, or where an Android API needs an array.

### Q13. Why can a mutable key break a `HashMap` or `HashSet`?

A hash-based collection computes the key's `hashCode` once, when the entry is inserted, and stores the entry in the bucket for that hash. Lookups compute the hash of the probe key and look only in that bucket.

If the key's state changes after insertion and that state is part of `hashCode`, the stored entry sits in a bucket that no longer matches its hash. `contains` and `get` return false or null, `remove` does nothing, and the entry stays stuck until you restore the key's old value or clear the collection. With data classes this happens whenever a `var` in the primary constructor is mutated after the object is used as a key.

Rules: keys must be immutable for as long as they are in the collection; data classes used as keys should have only `val` properties of immutable types; or key by a stable ID such as a database primary key.

### Q14. How would you choose between `ArrayList`, `ArrayDeque` and `LinkedList` for a queue?

`kotlin.collections.ArrayDeque` (or `java.util.ArrayDeque`) is the default for queues and stacks: a circular buffer with amortised O(1) add and remove at both ends and good cache locality.

`ArrayList` is O(1) at the end but O(n) for `removeAt(0)`, because it shifts every element. Using it as a FIFO queue is quadratic over time.

`LinkedList` is O(1) at both ends in theory, but each node is a separate object with two pointers, which costs memory and cache misses. In practice `ArrayDeque` beats it in almost every Android workload. I would only pick `LinkedList` if I needed O(1) removal in the middle through a held iterator, which is rare.

### Q15. Are Kotlin collections thread-safe?

No. The standard implementations (`ArrayList`, `LinkedHashMap`, `HashSet`) are not synchronised, and a read-only interface does not make them safe: another thread may be mutating the underlying object while you iterate it, which can throw `ConcurrentModificationException` or return corrupt results.

Options, in the order I reach for them:

1. **Do not share mutable collections.** Publish immutable snapshots through a `StateFlow`; each update creates a new list. Readers never see a half-written state.
2. **Persistent collections** when snapshots are large and updates frequent.
3. **Confinement**: mutate only on one thread or a `limitedParallelism(1)` dispatcher (Concurrency section).
4. **Concurrent collections** (`ConcurrentHashMap`, `CopyOnWriteArrayList`) for caches and listener lists shared between threads.
5. **`Collections.synchronizedList`** as a last resort; iteration still needs manual locking.

### Q16. What happens if you call `toList()` twice on a sequence created from an iterator?

The second call throws `IllegalStateException: This sequence can be consumed only once`. `Iterator.asSequence()` wraps the sequence with `constrainOnce()` because an iterator cannot be rewound. Sequences built from collections (`list.asSequence()`), `sequenceOf` and `sequence { }` can be iterated repeatedly, but each iteration re-runs the whole pipeline, including side effects in `onEach` and `map`.

If I need the data twice, I materialise it with `toList()` once. If the source is expensive, such as reading a file, I also check I am inside the resource's scope (`useLines`), because the sequence is only valid while the reader is open.

### Q17. How would you model a list of items for a screen that is diffed and rendered efficiently?

I would make each item an immutable data class with a stable ID, expose the list as a read-only snapshot in a `StateFlow<UiState>`, and replace it on every change instead of mutating it:

```kotlin
data class FeedItemUi(
    val id: String,          // stable identity for DiffUtil or LazyColumn keys
    val title: String,
    val likeCount: Int,
    val isLiked: Boolean,
)

data class FeedUiState(val items: List<FeedItemUi> = emptyList())

fun FeedUiState.toggleLike(id: String): FeedUiState =
    copy(items = items.map { item ->
        if (item.id == id) {
            item.copy(
                isLiked = !item.isLiked,
                likeCount = item.likeCount + if (item.isLiked) -1 else 1,
            )
        } else {
            item // same instance: equality checks short-circuit on identity
        }
    })
```

Unchanged items keep the same instance, so `equals` is cheap and both DiffUtil and Compose see only the changed row. IDs drive DiffUtil's `areItemsTheSame` or `LazyColumn` keys; data class equality drives `areContentsTheSame`. For very large or very frequently updated lists I would switch the field to a `PersistentList`.

> [!SENIOR]
> The senior point is that collection design is part of rendering performance. Immutable items with stable IDs make diffing correct and cheap; mutating items in place breaks diffing because the "old" and "new" lists contain the same objects, so nothing appears to change.

### Q18. You see `items.filter { }.map { }.take(10)` on a list of 50,000 rows in a hot path. What would you do?

First measure: a Microbenchmark or a Perfetto trace tells me whether this line matters. If it does, the problem is that `filter` and `map` each allocate a full intermediate list of up to 50,000 elements before `take(10)` throws almost all of it away.

Two fixes:

```kotlin
// 1. Sequence: element by element, stops after 10 results.
val top = items.asSequence().filter { it.visible }.map { it.toUi() }.take(10).toList()

// 2. Plain loop with early exit: no wrappers, no lambdas, clearest cost model.
val top2 = buildList(10) {
    for (item in items) {
        if (!item.visible) continue
        add(item.toUi())
        if (size == 10) break
    }
}
```

Then I would ask why the UI layer holds 50,000 rows at all. Pushing the filter and the limit into the Room query (`WHERE visible = 1 LIMIT 10`) or into paging usually beats any in-memory optimisation.

## Problem solving

### Problem 1: Group chat messages into bubbles

Given messages sorted by time, group consecutive messages from the same sender into one bubble group, starting a new group if the gap between two messages from the same sender is more than five minutes. Return a list of groups. Each message has `senderId` and `sentAtMillis`.

#### Solution

```kotlin
data class ChatMessage(val id: String, val senderId: String, val sentAtMillis: Long, val text: String)

data class BubbleGroup(val senderId: String, val messages: List<ChatMessage>)

private const val MAX_GAP_MILLIS = 5 * 60 * 1000L

fun groupIntoBubbles(messages: List<ChatMessage>): List<BubbleGroup> {
    if (messages.isEmpty()) return emptyList()

    val groups = mutableListOf<BubbleGroup>()
    var current = mutableListOf(messages.first())

    for (message in messages.drop(1)) {
        val last = current.last()
        val sameSender = message.senderId == last.senderId
        val closeInTime = message.sentAtMillis - last.sentAtMillis <= MAX_GAP_MILLIS
        if (sameSender && closeInTime) {
            current += message
        } else {
            groups += BubbleGroup(last.senderId, current)
            current = mutableListOf(message)
        }
    }
    groups += BubbleGroup(current.last().senderId, current)
    return groups
}
```

One pass, O(n) time and O(n) output. A `fold` version is possible, but this loop is easier to read in an interview and avoids copying the accumulator. Edge cases worth saying out loud: empty input, a single message, messages from the same sender with a long gap, and unsorted input (sort with `sortedBy { it.sentAtMillis }` first, which is stable, so equal timestamps keep their server order). In a real app this runs in the ViewModel or a mapper on `Dispatchers.Default`, not in a composable.

### Problem 2: Merge a new page into a paginated feed

A feed is loaded page by page. A new page can contain items already shown (the server shifted because new posts arrived) and updated versions of existing items. Merge the page into the current list: keep the existing order, replace items that appear again with their newer version, append new items at the end, and do it in linear time.

#### Solution

```kotlin
data class Post(val id: String, val body: String, val updatedAt: Long)

fun mergePage(current: List<Post>, page: List<Post>): List<Post> {
    // Index the incoming page by id: O(m). If the page itself has duplicates,
    // keep the newest version.
    val incoming = LinkedHashMap<String, Post>(page.size)
    for (post in page) {
        val existing = incoming[post.id]
        if (existing == null || post.updatedAt > existing.updatedAt) incoming[post.id] = post
    }

    return buildList(current.size + incoming.size) {
        // Existing items keep their position, replaced if a newer version arrived: O(n).
        for (post in current) {
            val update = incoming.remove(post.id)
            add(if (update != null && update.updatedAt > post.updatedAt) update else post)
        }
        // Whatever is left in `incoming` is genuinely new, in page order.
        addAll(incoming.values)
    }
}
```

Time O(n + m), extra space O(m). The `LinkedHashMap` preserves the page order for the appended items, and removing matched entries from it means the leftovers are exactly the new posts. The naive version (`current.filter { c -> page.none { it.id == c.id } } + page`) is O(n times m) and reorders updated items. If posts are immutable data classes, the unchanged ones keep their instances and the list diff stays minimal.

### Problem 3: Predict and fix

What does this print, and what is wrong with it?

```kotlin
fun loadIds(): Sequence<Int> {
    val source = listOf(5, 3, 8, 1).iterator()
    return source.asSequence().map { println("load $it"); it * 2 }
}

fun main() {
    val ids = loadIds()
    println("count = ${ids.count()}")
    println("max = ${ids.max()}")
}
```

#### Solution

It prints `load 5`, `load 3`, `load 8`, `load 1`, `count = 4`, and then the second terminal operation throws `IllegalStateException: This sequence can be consumed only once.` because `Iterator.asSequence()` is constrained to one iteration.

Two problems: the sequence is once-only, and even if it were not, every terminal operation would re-run the `map` (and its side effect) for every element. Fix by materialising once when you need the data more than once:

```kotlin
fun main() {
    val ids = loadIds().toList()      // one pass, side effects run once
    println("count = ${ids.size}")
    println("max = ${ids.max()}")
}
```

Or, if only aggregates are needed, compute them in a single pass with `fold`, which keeps the sequence lazy and never stores the elements:

```kotlin
data class Stats(val count: Int = 0, val max: Int = Int.MIN_VALUE)

val stats = loadIds().fold(Stats()) { s, v -> Stats(s.count + 1, maxOf(s.max, v)) }
```

## Recap

- `List`, `Set` and `Map` are read-only views, not immutable objects. On the JVM they map to the same `java.util` interfaces as their mutable counterparts.
- `setOf`, `mapOf`, `groupBy` and `associate` are insertion-ordered (`LinkedHashSet`, `LinkedHashMap`). `toList()` returns a defensive copy that is an `ArrayList` for two or more elements.
- For true immutability with cheap updates, use `kotlinx.collections.immutable` (`PersistentList`, 32-way trie, `O(log32 n)` updates; 0.5 renamed operations to `adding`, `putting`).
- Collections are eager and inline; sequences are lazy, element by element, and short-circuit, but pay per-stage allocation and virtual calls. Stateful operators like `sorted` buffer everything.
- Some sequences are once-only (`iterator().asSequence()`, `useLines`); every terminal operation re-runs the pipeline.
- `fold` is safe on empty input, `reduce` and `first` throw; `associateBy` drops duplicates silently; `groupingBy` aggregates without intermediate lists.
- Arrays use identity equality and are invariant; `IntArray` and friends avoid boxing; use `contentEquals` and override `equals` in data classes with arrays.
- Hash keys must not change after insertion. Data classes used as keys should be all `val`.
- Avoid O(n squared): build a `Set` or `Map` index, use `ArrayDeque` for queues, and avoid `list + element` in loops.
- Beware `removeFirst()` and `removeLast()` when compiling against SDK 35 or later: use `removeAt(0)` on older API levels.
