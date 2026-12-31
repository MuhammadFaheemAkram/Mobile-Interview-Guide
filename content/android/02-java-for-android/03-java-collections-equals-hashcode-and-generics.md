---
title: Java Collections, equals/hashCode & Generics
summary: "The Java collections framework as Android and Kotlin use it: ArrayList and LinkedList, HashMap internals, LinkedHashMap LRU, TreeMap, ConcurrentHashMap, the equals/hashCode contract, Comparable and Comparator, fail-fast iterators, wildcards and PECS, type erasure, and SparseArray and ArrayMap."
level: advanced
tags: [android, java, kotlin, collections, hashmap, equals, hashcode, generics, type-erasure, sparsearray]
checked: 2026-12-23
---

## Overview

Kotlin collections are Java collections. `mutableListOf()` is a `java.util.ArrayList`, `mutableMapOf()` is a `java.util.LinkedHashMap`, `hashMapOf()` is a `java.util.HashMap`, and Kotlin's read-only `List` is a compile-time view over a `java.util.List`. So when an interviewer asks how a `HashMap` resizes, why a key "disappears" from a set, or why `Gson` cannot deserialise a `List<User>` without a `TypeToken`, the answer is the same in both languages.

This topic is a favourite in Android interviews because it mixes data-structure knowledge with real bugs: mutable keys in sets, `ConcurrentModificationException` while removing items, comparators that overflow, R8 stripping generic signatures that Retrofit needs, and choosing between `HashMap`, `SparseArray` and `ArrayMap` for memory.

Scope: the Java side of collections, the `equals`/`hashCode` contract, ordering, iterators, Java generics and erasure, and Android's own collections. Kotlin's collection operators and sequences are in **Collections & Sequences**; declaration-site variance and `reified` are in **Generics, Variance & Reified Types**; thread-safety primitives beyond the concurrent collections are in **Java Threads, Executors & the Memory Model**.

## How it works under the hood

### The framework at a glance

```mermaid
flowchart TD
  IT["Iterable"] --> C["Collection"]
  C --> L["List: ArrayList, LinkedList, CopyOnWriteArrayList"]
  C --> S["Set: HashSet, LinkedHashSet, TreeSet"]
  C --> Q["Queue and Deque: ArrayDeque, PriorityQueue, LinkedList"]
  M["Map, not a Collection"] --> HM["HashMap, LinkedHashMap"]
  M --> TM["TreeMap via SortedMap and NavigableMap"]
  M --> CM["ConcurrentHashMap"]
```

`Map` does not extend `Collection`; its views (`keySet()`, `values()`, `entrySet()`) do. Every `HashSet` is a `HashMap` whose values are a shared dummy object, and every `TreeSet` is a `TreeMap`, so understanding the maps explains the sets.

| Structure | get or contains | add or put | remove | Notes |
| --- | --- | --- | --- | --- |
| `ArrayList` | O(1) by index, O(n) contains | O(1) amortised at the end, O(n) in the middle | O(n) | Contiguous `Object[]`, cache friendly |
| `LinkedList` | O(n) by index | O(1) at the ends | O(1) with an iterator | A node per element, poor locality |
| `ArrayDeque` | O(1) at the ends | O(1) amortised at the ends | O(1) at the ends | Best stack and queue; no `null` elements |
| `HashMap` / `HashSet` | O(1) average | O(1) average | O(1) average | Worst case O(log n) per bin once treeified |
| `LinkedHashMap` | O(1) average | O(1) average | O(1) average | Insertion or access order |
| `TreeMap` / `TreeSet` | O(log n) | O(log n) | O(log n) | Red-black tree, sorted, range queries |
| `PriorityQueue` | O(1) peek | O(log n) | O(log n) poll, O(n) remove(Object) | Binary heap; iteration is not sorted |

### ArrayList versus LinkedList

An `ArrayList` holds an `Object[]` and a size. The default constructor shares an empty array and allocates a capacity of 10 on the first `add`. When full it grows by about 1.5 times (`old + (old >> 1)`) and copies the elements with `System.arraycopy`. Appending is amortised O(1); inserting or removing in the middle shifts the tail, O(n), but `arraycopy` is a fast memory move.

A `LinkedList` is a doubly linked list of `Node` objects (element, next, previous). It wins on paper for inserts at known positions, but in practice an `ArrayList` is faster for almost every workload: each node is a separate allocation with a header and two references, nodes are scattered across the heap, and `get(i)` walks the list. Use `ArrayDeque` when you need a queue or stack. On Android, where allocation churn costs GC time, `LinkedList` is almost never the right choice.

### HashMap internals

A `HashMap` (Android's `libcore` has used OpenJDK's implementation since Android 7.0) is an array of buckets (`table`), each holding a chain of `Node`s, or a red-black tree once the chain is long.

```mermaid
flowchart LR
  K["key.hashCode"] --> H["spread: h XOR h shifted right 16"]
  H --> I["index = hash AND table length minus 1"]
  I --> B["bucket at index"]
  B --> CH["empty: insert node"]
  B --> LL["chain: walk, compare hash then equals"]
  B --> TR["tree bin: red-black tree search"]
```

The parts interviewers probe:

- **Capacity is a power of two** (default 16, the table is allocated lazily on the first `put`). The index is `hash & (n - 1)`, a cheap mask instead of a modulo.
- **Hash spreading.** Because the mask only uses the low bits, `HashMap` XORs the high 16 bits of `hashCode()` into the low 16 bits. That stops keys whose hash codes differ only in high bits from all landing in the same bucket.
- **Lookup** goes to the bucket, then compares the stored hash first (a cheap `int` comparison) and calls `equals` only on matching hashes.
- **Load factor and resize.** The default load factor is 0.75, so a table of 16 resizes when the 13th entry is added (threshold 12). Resizing doubles the table and moves each node either to the same index or to `index + oldCapacity`, depending on one extra hash bit, so chains are split without recomputing hashes. Resizing is O(n) and allocates a new array, which is why you pre-size maps when you know the count.
- **Treeification.** When an entry is added to a bucket that already has 8 nodes, the bucket is converted to a red-black tree, but only if the table has at least 64 buckets; with a smaller table, the map resizes instead. A tree bin shrinks back to a list at 6 nodes. Trees bound the worst case at O(log n) per bin, which protects against many keys with colliding hash codes (deliberate hash flooding or a bad `hashCode`). Tree ordering works best when keys implement `Comparable`.
- **`null`** is allowed as one key (hash 0) and as values. `get` returning `null` is therefore ambiguous; use `containsKey` or `getOrDefault`.
- **Iteration order** is bucket order: unspecified, and it can change after a resize. Code that relied on `HashMap` order "working in tests" breaks when the map grows.

To pre-size for `n` entries without a resize, the capacity must be at least `n / 0.75`. `new HashMap<>(n)` is a common mistake: the capacity is `n` rounded up to a power of two, and the map resizes once it holds more than 75% of that, often before `n` entries. In Kotlin, `HashMap<K, V>(capacity)` has the same semantics; `buildMap(capacity) { ... }` takes the expected size.

### LinkedHashMap and LRU

`LinkedHashMap` extends `HashMap` and threads a doubly linked list through all entries. In the default **insertion order** mode, iteration follows the order keys were first put. With the constructor flag `accessOrder = true`, every `get` or `put` moves the entry to the tail, so the head is the least recently used entry. Overriding `removeEldestEntry` to return `true` above a size limit evicts the head after each insertion: a complete LRU cache in a few lines.

`android.util.LruCache` is built on an access-ordered `LinkedHashMap` and adds a size function (`sizeOf`, for example bytes of a `Bitmap`), hit and miss counts, `entryRemoved` callbacks and synchronisation.

Kotlin's `mutableMapOf()` and `mutableSetOf()` return `LinkedHashMap` and `LinkedHashSet`, so Kotlin code gets predictable insertion order by default at the cost of two extra references per entry.

### TreeMap

A `TreeMap` is a red-black tree ordered by the keys' `compareTo` or by a `Comparator`. Every operation is O(log n), and it offers what hash maps cannot: sorted iteration and navigation (`floorKey`, `ceilingKey`, `headMap`, `tailMap`, `subMap`, `firstEntry`, `pollFirstEntry`). Typical uses are time-indexed data ("the latest config version at or before this timestamp"), leaderboards and interval lookups.

A `TreeMap` never calls `equals` or `hashCode` on its keys. Two keys with `compare(a, b) == 0` are the same key. That is why a comparator inconsistent with `equals` makes a `TreeSet` silently drop elements.

### ConcurrentHashMap

`ConcurrentHashMap` (Java 8 design, used on Android) gives thread-safe access without one global lock:

- An insert into an empty bin uses a CAS (compare-and-swap), no lock.
- An insert into a non-empty bin locks only that bin's first node with `synchronized`.
- Reads take no lock and see a recent value through volatile reads.
- `size()` is maintained with striped counters, so it is an estimate under concurrent updates.
- Iterators are **weakly consistent**: they never throw `ConcurrentModificationException` and may or may not reflect concurrent changes.
- `null` keys and values are rejected, because `get` returning `null` must mean "absent" when you cannot lock and then call `containsKey`.
- `computeIfAbsent`, `compute`, `merge` and `putIfAbsent` are atomic per key. The function in `computeIfAbsent` runs at most once per absent key, while other updates to the same bin wait, so it must be short and must not modify the same map.

The older Java 7 design split the map into 16 segments with a lock each. It is history, but the question still comes up.

Other thread-safe options: `Collections.synchronizedMap` wraps every call in one lock (and iteration must be synchronised manually by the caller); `CopyOnWriteArrayList` copies the array on every write, which is ideal for listener lists on Android (rare writes, frequent iteration, iteration never throws). For coroutine code, the usual answer is to confine state rather than share a concurrent map; see **Shared Mutable State & Mutex**.

### The equals and hashCode contract

`equals` must be:

- **Reflexive**: `x.equals(x)` is true.
- **Symmetric**: `x.equals(y)` if and only if `y.equals(x)`.
- **Transitive**: if `x` equals `y` and `y` equals `z`, then `x` equals `z`.
- **Consistent**: repeated calls give the same answer while the objects are unchanged.
- **Non-null**: `x.equals(null)` is false.

`hashCode` must return equal values for equal objects. Unequal objects may share a hash code (collisions are legal, only slow). Overriding one without the other breaks every hash-based collection:

| What you override | `HashSet` behaviour |
| --- | --- |
| Neither | Identity semantics: two equal-looking objects are both stored |
| `equals` only | Equal objects usually land in different buckets, so `contains` returns false and duplicates appear |
| `hashCode` only | Same bucket, but `equals` is identity, so duplicates are still stored |
| Both, consistently | Value semantics, as intended |

The most common production bug is a **mutable key**: an object is put in a `HashSet` or used as a `HashMap` key, then a field used by `hashCode` changes. The entry stays in the bucket of its old hash. `contains` looks in the new bucket and returns false, `remove` fails, and iteration still shows the object. In Kotlin this happens with a `data class` whose properties are `var`. Keys should be immutable.

Inheritance makes symmetry hard. A `ColorPoint` that extends `Point` and adds a colour cannot have an `equals` that is both symmetric and transitive with `Point` while using `instanceof`. The pragmatic options are `getClass() != o.getClass()` checks (no subclass is ever equal to its parent), or composition instead of inheritance for value types. Kotlin data classes cannot be open, which sidesteps the problem.

Other contract traps:

- **`BigDecimal`**: `equals` compares value and scale, so `1.0` and `1.00` are not equal, while `compareTo` returns 0. A `HashSet` keeps both, a `TreeSet` keeps one.
- **Floating point**: `Double.equals` treats `NaN` as equal to itself and distinguishes `0.0` from `-0.0`, unlike the `==` operator on primitives. In Kotlin, `==` on values statically typed as `Double` or `Double?` follows IEEE 754, while the same values typed as `Any`, `Comparable` or a type parameter, or stored in a collection or data class, use `equals`.
- **Arrays**: arrays use identity `equals`. A Kotlin data class with an `Array` or `IntArray` property gets identity comparison for that property, and the IDE warns. Use `List` or override with `contentEquals` and `contentHashCode`.

### Comparable versus Comparator

`Comparable<T>` gives a class its **natural order** (`String`, `Integer`, `LocalDate`). `Comparator<T>` is an external strategy, so one class can be sorted in several ways without changing it. A comparator is **consistent with equals** when `compare(a, b) == 0` exactly when `a.equals(b)`; sorted collections rely on it.

The classic broken comparator is `(a, b) -> a.score - b.score`: subtraction overflows for large or negative values and flips the sign. Use `Integer.compare(a.score, b.score)` or `Comparator.comparingInt`. In Kotlin, `compareBy({ it.score }, { it.name })` and `thenBy` build the same thing and work on any API level (Java's `Comparator` default methods such as `thenComparing` are platform APIs from API 24).

`Collections.sort` and `List.sort` use TimSort: stable, O(n log n), and close to O(n) on partially sorted input. A comparator that violates the contract can make TimSort throw "Comparison method violates its general contract!", usually only with certain inputs, which makes it a production crash rather than a test failure.

### Fail-fast iterators

`ArrayList`, `HashMap` and most non-concurrent collections keep a `modCount` that every structural change increments. An iterator records the count when it is created and checks it on each `next()`. A mismatch throws `ConcurrentModificationException`.

The name misleads: the usual cause is a **single thread** modifying a collection while iterating it, typically `for (item : list) if (...) list.remove(item);`. The fixes are `Iterator.remove()`, `removeIf` (a platform API from API 24; Kotlin: `removeAll { }` on a `MutableList`), iterating a copy, or building a new list (`filter`).

Fail-fast is best effort, not a guarantee. One famous case: removing the **second-to-last** element inside a for-each loop does not throw. After the removal the size drops so that `hasNext()` returns false, the loop ends quietly, and the last element is never visited. With real concurrent modification from two threads, the iterator may or may not detect it; the collection can simply be corrupted.

Concurrent collections (`ConcurrentHashMap`, `CopyOnWriteArrayList`) use weakly consistent or snapshot iterators and never throw it.

### Generics: invariance, wildcards and PECS

Java generics are **invariant**: `List<Integer>` is not a `List<Number>`, even though `Integer` is a `Number`. If it were, you could add a `Double` to a list of integers through the `List<Number>` reference. Wildcards restore flexibility at the use site:

- `List<? extends Number>`: a list of some unknown subtype of `Number`. You can read `Number`s out, but you cannot add anything except `null`. It is a **producer**.
- `List<? super Integer>`: a list of `Integer` or some supertype. You can add `Integer`s, but reads give you only `Object`. It is a **consumer**.
- `List<?>`: a list of something unknown; read as `Object`, add nothing.

**PECS**, "Producer Extends, Consumer Super", is the rule for API parameters. `Collections.copy(List<? super T> dest, List<? extends T> src)` reads from `src` and writes to `dest`. `Collections.max(Collection<? extends T> coll)` with `<T extends Comparable<? super T>>` accepts a class that inherits its `compareTo` from a parent.

| Java (use site) | Kotlin | Meaning |
| --- | --- | --- |
| `List<? extends T>` | `List<out T>` (and Kotlin's `List<T>`, declared `out`) | Producer, read only |
| `Comparator<? super T>` | `Comparator<in T>` | Consumer, write only |
| `List<?>` | `List<*>` | Unknown type argument |
| `<T extends Comparable<? super T>>` | `<T : Comparable<T>>` (`Comparable` is declared `in T`) | Bounded type parameter |

Kotlin moves most variance to the **declaration site** (`interface List<out E>`), so callers rarely write wildcards. The interop topic shows how Kotlin turns declaration-site variance back into Java wildcards.

### Type erasure

Java generics are a compile-time feature. The compiler checks types, inserts casts at the use sites, and erases type arguments: at run time a `List<String>` and a `List<User>` are both `List`. Erasure was chosen for compatibility with pre-generics bytecode.

Consequences you can be asked to list:

- No `new T()`, no `new T[n]`, no `instanceof List<String>`, no `T.class`. Pass a `Class<T>` token instead.
- Two overloads that differ only in type arguments (`process(List<String>)` and `process(List<Integer>)`) clash: same erased signature.
- A `static` field of a generic class is shared by all parameterisations.
- The compiler generates **bridge methods**: when `Name implements Comparable<Name>`, the class also gets `compareTo(Object)` that casts and calls `compareTo(Name)`, so polymorphism works after erasure.
- **Heap pollution**: a generic varargs parameter (`List<String>... lists`) is really a `List[]`, so unchecked writes are possible. `@SafeVarargs` asserts the method does not do that.
- **Raw types** (`List` without type arguments) exist for legacy code. They disable generic checks entirely and spread unchecked warnings; never use them in new code.

Erasure is not total. The **Signature attribute** in class files keeps the generic types of declarations: fields, method parameters and return types, and superclasses. Reflection can read them (`Method.getGenericReturnType()`). That is how Retrofit knows a method returns `Call<List<User>>`, and how Gson's `TypeToken` works: `new TypeToken<List<User>>() {}` creates an anonymous subclass whose superclass signature records `List<User>`.

On Android this ties into R8. R8 can strip `Signature` attributes, and in full mode (the default since AGP 8 and strict under AGP 9) it keeps them only for classes that keep rules cover. If a reflective library loses the generic signature, it fails at run time with errors such as "Unable to create converter" or a `ClassCastException` from a `LinkedTreeMap`. Libraries such as Retrofit and Gson ship consumer keep rules for their own types, but your own models and `TypeToken` subclasses used reflectively need rules too, or a code-generated adapter (Moshi codegen, kotlinx.serialization) that does not depend on reflection.

Kotlin offers `reified` type parameters on `inline` functions to keep a type at the call site (`inline fun <reified T> Gson.fromJson(json: String): T`), which removes most token boilerplate; that is covered in the Kotlin generics topic.

### Android's own collections

Android adds collections that trade CPU for memory, designed for the constrained devices of early Android but still useful:

| Class | Replaces | Structure | Good for |
| --- | --- | --- | --- |
| `SparseArray<E>` | `HashMap<Integer, E>` | Sorted `int[]` keys plus `Object[]` values, binary search | Small to medium maps keyed by int IDs |
| `SparseIntArray`, `SparseBooleanArray`, `SparseLongArray` | `HashMap<Integer, Integer>` and so on | Two primitive arrays | No boxing of keys or values |
| `LongSparseArray<E>` | `HashMap<Long, E>` | Sorted `long[]` keys | IDs from databases |
| `ArrayMap<K, V>` / `ArraySet<E>` | `HashMap` / `HashSet` with few entries | Sorted `int[]` of hashes plus an interleaved key and value `Object[]` | Many small maps (bundles, per-item metadata) |

How they save memory: a `HashMap` entry is a `Node` object (header, hash, key, value, next) plus a boxed `Integer` key for int-keyed maps. `SparseArray` stores keys as primitives in one array and values in another, with no per-entry objects. `ArrayMap` keeps hashes in a sorted `int[]` and keys and values side by side in one array, and caches small arrays (sizes 4 and 8) for reuse.

The cost is time: lookups are binary searches, O(log n), and inserts and removes shift arrays, O(n). The documentation describes them as intended for containers of up to hundreds of items, where the difference from `HashMap` is not significant; for thousands of entries with frequent inserts, use a `HashMap`. `SparseArray.remove` marks entries as deleted and compacts lazily, which makes repeated remove and re-add cheap.

Prefer the `androidx.collection` versions (`androidx.collection.SparseArrayCompat`, `ArrayMap`, `LruCache`): same behaviour on every API level and Kotlin-friendly. Recent `androidx.collection` releases also add `ScatterMap`, `MutableScatterMap` and primitive collections (`IntIntMap`, `IntList`, `ObjectList`) with open addressing and no boxing, which Compose uses internally for hot paths. They are worth knowing for performance-sensitive code, not as a default replacement.

## Code examples

### An LRU cache with LinkedHashMap

```java
public final class LruMemoryCache<K, V> {
    private final int maxEntries;
    private final LinkedHashMap<K, V> map;

    public LruMemoryCache(int maxEntries) {
        this.maxEntries = maxEntries;
        // accessOrder = true: get() and put() move the entry to the tail (most recent).
        this.map = new LinkedHashMap<K, V>(16, 0.75f, true) {
            @Override
            protected boolean removeEldestEntry(Map.Entry<K, V> eldest) {
                return size() > LruMemoryCache.this.maxEntries;   // evict the head after insert
            }
        };
    }

    public synchronized V get(K key) { return map.get(key); }       // also updates recency
    public synchronized void put(K key, V value) { map.put(key, value); }
    public synchronized int size() { return map.size(); }
}
```

```kotlin
// Kotlin: same idea; androidx.collection.LruCache adds sizeOf() for byte-based limits.
class LruMemoryCache<K : Any, V : Any>(private val maxEntries: Int) {
    private val map = object : LinkedHashMap<K, V>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>): Boolean =
            size > maxEntries
    }

    @Synchronized fun get(key: K): V? = map[key]
    @Synchronized fun put(key: K, value: V) { map[key] = value }
}

// Bitmap cache sized in kilobytes, the common Android case.
val bitmapCache = object : androidx.collection.LruCache<String, Bitmap>(
    (Runtime.getRuntime().maxMemory() / 1024 / 8).toInt(),   // an eighth of the heap, in KB
) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount / 1024
}
```

The anonymous subclass in the Java version holds a reference to the outer cache, which is harmless here because both have the same lifetime.

### The mutable key bug

```java
final class Filter {
    String query;                       // mutable and used in hashCode: the bug
    Filter(String query) { this.query = query; }

    @Override public boolean equals(Object o) {
        return o instanceof Filter && Objects.equals(((Filter) o).query, query);
    }
    @Override public int hashCode() { return Objects.hashCode(query); }
}

Set<Filter> applied = new HashSet<>();
Filter f = new Filter("shoes");
applied.add(f);
f.query = "boots";                      // hash changes, entry stays in the "shoes" bucket

applied.contains(f);                    // false: looks in the "boots" bucket
applied.remove(f);                      // false: cannot find it, so it can never be removed
applied.size();                         // 1, and iteration still shows the object
```

```kotlin
// Kotlin data class with var properties has exactly the same problem.
data class FilterBad(var query: String)

// Fix: immutable keys. Changing a filter means replacing it.
data class Filter(val query: String)

val applied = mutableSetOf(Filter("shoes"))
applied -= Filter("shoes")
applied += Filter("boots")
```

### A correct equals and hashCode in Java, and the Kotlin equivalent

```java
public final class Money {                  // final: no subclass can break symmetry
    private final long amountMinor;
    private final String currency;

    public Money(long amountMinor, String currency) {
        this.amountMinor = amountMinor;
        this.currency = Objects.requireNonNull(currency);
    }

    @Override
    public boolean equals(Object o) {
        if (this == o) return true;                         // fast path, reflexive
        if (o == null || getClass() != o.getClass()) return false;
        Money other = (Money) o;
        return amountMinor == other.amountMinor && currency.equals(other.currency);
    }

    @Override
    public int hashCode() {
        return Objects.hash(amountMinor, currency);         // same fields as equals
        // In a hot path, avoid the varargs array and boxing:
        // return 31 * Long.hashCode(amountMinor) + currency.hashCode();
    }

    @Override
    public String toString() { return currency + " " + amountMinor; }
}
```

```kotlin
// The data class generates equals, hashCode, toString, copy and componentN
// from the primary constructor properties only.
data class Money(val amountMinor: Long, val currency: String) {
    // Not part of equals or hashCode: declared in the body.
    var formattedCache: String? = null
}
```

### ConcurrentModificationException and its fixes

```java
List<String> names = new ArrayList<>(List.of("ana", "bo", "cy"));

for (String n : names) {
    if (n.startsWith("a")) names.remove(n);   // ConcurrentModificationException on next()
}

// The quiet variant: removing the second-to-last element ends the loop early.
for (String n : names) {
    if (n.equals("bo")) names.remove(n);      // no exception, and "cy" is never visited
}

// Fixes
names.removeIf(n -> n.startsWith("a"));                 // single pass, O(n)

Iterator<String> it = names.iterator();
while (it.hasNext()) {
    if (it.next().startsWith("a")) it.remove();         // the iterator keeps modCount in sync
}
```

```kotlin
val names = mutableListOf("ana", "bo", "cy")
names.removeAll { it.startsWith("a") }        // MutableList extension, single pass
val kept = names.filterNot { it.startsWith("a") }   // or build a new list, the idiomatic default
```

### PECS in practice

```java
public final class Lists {
    // Reads Ts from src (producer: extends), writes Ts into dst (consumer: super).
    public static <T> void copyInto(List<? super T> dst, List<? extends T> src) {
        for (T item : src) dst.add(item);
    }

    // Works for a class that inherits compareTo from its parent, thanks to ? super T.
    public static <T extends Comparable<? super T>> T maxOf(Collection<? extends T> items) {
        Iterator<? extends T> it = items.iterator();
        T best = it.next();
        while (it.hasNext()) {
            T next = it.next();
            if (next.compareTo(best) > 0) best = next;
        }
        return best;
    }
}

List<Integer> ints = List.of(3, 1, 2);
List<Number> numbers = new ArrayList<>();
Lists.copyInto(numbers, ints);      // List<Integer> as producer, List<Number> as consumer
```

```kotlin
// Kotlin: use-site variance with out and in, or rely on declaration-site variance.
fun <T> copyInto(dst: MutableList<in T>, src: List<T>) {   // List is already declared out
    dst.addAll(src)
}

fun <T : Comparable<T>> maxOf(items: Collection<T>): T = items.max()
```

### Erasure, Signature attributes and type tokens

```java
// Fails: at run time Gson only knows "List", so elements become LinkedTreeMap.
List<User> users = gson.fromJson(json, List.class);
User first = users.get(0);          // ClassCastException: LinkedTreeMap cannot be cast to User

// Works: the anonymous subclass records List<User> in its superclass Signature attribute.
Type type = new TypeToken<List<User>>() {}.getType();
List<User> typed = gson.fromJson(json, type);
```

```kotlin
// Kotlin: a reified inline function captures the type at the call site.
inline fun <reified T> Gson.fromJsonTyped(json: String): T =
    fromJson(json, object : TypeToken<T>() {}.type)

val users: List<User> = gson.fromJsonTyped(json)
```

```text
# proguard-rules.pro: keep what reflective deserialisation reads at run time.
-keepattributes Signature, InnerClasses, EnclosingMethod
-keep,allowobfuscation,allowshrinking class com.google.gson.reflect.TypeToken
-keep,allowobfuscation,allowshrinking class * extends com.google.gson.reflect.TypeToken
-keepclassmembers class com.example.api.model.** { <fields>; }
```

The rules are an example of the shape; the exact rules depend on the library version, and current Gson and Retrofit releases bundle most of them as consumer rules. The cleaner long-term fix is a code-generated serialiser that needs no reflection.

### SparseArray, ArrayMap and the androidx primitive maps

```kotlin
import androidx.collection.ArrayMap
import androidx.collection.MutableIntObjectMap
import androidx.collection.SparseArrayCompat

// Int-keyed: no Integer boxing, no Node objects.
val viewStates = SparseArrayCompat<Parcelable>()
viewStates.put(R.id.list, listState)
val restored: Parcelable? = viewStates.get(R.id.list)

// Many small String-keyed maps, for example per-item metadata.
val extras = ArrayMap<String, String>(4).apply {
    put("source", "feed")
    put("position", "3")
}

// Open-addressing primitive map from androidx.collection, used for hot paths.
val positionsById = MutableIntObjectMap<String>()
positionsById.put(42, "header")
```

`androidx.core` adds Kotlin extensions (`set`, `contains`, `forEach`) for the platform `SparseArray`, so it reads like a map in Kotlin code.

## Pitfalls and interview traps

> [!TRAP]
> **"`new HashMap<>(100)` holds 100 entries without resizing."** The argument is the initial capacity (rounded up to 128), and the map resizes at 75% load, so when the 97th entry is added. Size it as `expected / 0.75 + 1`, or use `buildMap(expected)` in Kotlin, when the count is known.

> [!TRAP]
> **"Overriding `equals` is enough for a `HashSet`."** Without a matching `hashCode`, equal objects go to different buckets, `contains` returns false and duplicates appear. Always override both, from the same fields.

> [!WARNING]
> Mutating a field used in `hashCode` after the object is in a `HashSet` or used as a `HashMap` key makes the entry unreachable: it cannot be found or removed, yet it is still iterated. Kotlin data classes with `var` properties are the usual source. Use immutable keys.

> [!TRAP]
> **"`ConcurrentModificationException` means two threads."** The usual cause is one thread removing from a list inside a for-each loop. Use `removeIf`, `Iterator.remove`, or build a new list. And removing the second-to-last element does not throw at all; it silently skips the last one.

> [!TRAP]
> **"A comparator can return `a - b`."** Integer subtraction overflows for large magnitudes and inverts the order. Use `Integer.compare`, `Comparator.comparingInt` or Kotlin's `compareBy`. Broken comparators can also make TimSort throw "Comparison method violates its general contract!" in production.

> [!TRAP]
> **"`TreeSet` uses `equals` to detect duplicates."** It uses `compareTo` or the comparator. Two different users with the same score are one element in a `TreeSet` ordered by score. Add a tie-breaker (for example the ID) so the comparator is consistent with equals.

> [!TRAP]
> **"`List<Object>` accepts any list."** Generics are invariant: a `List<String>` cannot be passed as `List<Object>`. Use `List<?>` or `List<? extends Object>` for read-only parameters. In Kotlin, `List<Any>` does accept `List<String>` because `List` is declared `out`.

> [!WARNING]
> Release-only crashes from reflective JSON parsing (`ClassCastException` on `LinkedTreeMap`, "Unable to create converter") often mean R8 stripped `Signature` attributes or model fields. Check keep rules whenever minification settings or AGP versions change, and prefer codegen serialisers.

> [!TRAP]
> **"`SparseArray` is always better than `HashMap<Integer, ...>` on Android."** It saves memory but costs O(log n) lookups and O(n) inserts. It fits maps of up to hundreds of entries. For large, frequently modified maps, `HashMap` is faster, and for hot paths the androidx primitive maps avoid both boxing and array shifting.

> [!TRAP]
> **"`ConcurrentHashMap.size()` is exact."** Under concurrent updates it is an estimate, and its iterators are weakly consistent. Also, it rejects `null` keys and values, so code ported from `HashMap` that stores `null` throws `NullPointerException`.

## Interview questions

### Q1. When would you choose ArrayList, LinkedList or ArrayDeque?

`ArrayList` by default: O(1) indexed access, amortised O(1) appends, and a contiguous array that the CPU cache and the GC both like. Middle inserts and removes are O(n), but a fast memory copy.

`ArrayDeque` for stacks and queues: O(1) at both ends, no per-element nodes. It replaces both `Stack` (synchronised, extends `Vector`) and `LinkedList` used as a queue.

`LinkedList` almost never. Its theoretical advantage, O(1) insert at a known position, is outweighed by a node allocation per element and pointer chasing on every traversal. On Android that also means more GC work. The only case I would consider it is frequent removal through an iterator in the middle of a very long list, and even then I would measure first.

### Q2. Walk me through what happens on `HashMap.put(key, value)`.

1. If the table is not allocated yet, allocate it (16 buckets by default).
2. Compute `h = key.hashCode()` and spread it: `h ^ (h >>> 16)`, so high bits affect the bucket.
3. Index is `hash & (capacity - 1)`.
4. Empty bucket: create a node there. Non-empty: walk the chain (or search the tree), comparing the stored hash and then `equals`. If the key exists, replace the value and return the old one.
5. Otherwise append the node. If the chain already had 8 nodes, treeify the bucket, unless the table is smaller than 64, in which case resize instead.
6. Increment size and `modCount`. If size exceeds `capacity * loadFactor` (12 for the default), resize: double the table and split each bucket into "stays at index" and "moves to index plus old capacity" using one hash bit.

`get` follows the same path without modification. Average O(1); worst case O(log n) per bucket thanks to treeification.

### Q3. Why is the HashMap capacity a power of two, and what is hash spreading?

A power of two lets the index be computed with a bit mask, `hash & (n - 1)`, instead of a slower modulo, and makes resizing elegant: each entry either keeps its index or moves by exactly the old capacity, decided by a single bit.

The downside of masking is that only the low bits of the hash choose the bucket. A `hashCode` that varies mainly in high bits (for example some floating-point keys) would collide heavily. Spreading XORs the upper 16 bits into the lower 16 so they contribute. It is a cheap defence against poor hash functions, not a substitute for a good `hashCode`.

### Q4. What is treeification and why was it added?

Since Java 8, a bucket that already holds 8 entries is converted into a red-black tree when another is added, as long as the table has at least 64 buckets (otherwise the map just resizes). The tree turns back into a list when a resize or removals leave it small (6 entries or fewer on a resize).

It bounds the worst case for a bucket at O(log n) instead of O(n). That matters for bad `hashCode` implementations and for hash-flooding attacks where an attacker sends many keys with the same hash (a JSON body of crafted strings, for example) so that inserting n keys costs O(n²). Trees order entries by `compareTo` when keys are `Comparable`, which is why `Comparable` keys degrade most gracefully. With a reasonable hash function, trees are rare because a chain of 8 is statistically very unlikely.

### Q5. State the equals and hashCode contract and what breaks if you violate it.

`equals` must be reflexive, symmetric, transitive, consistent and return false for `null`. `hashCode` must be consistent and equal for equal objects; unequal objects may collide.

Violations break hash collections in specific ways. Overriding `equals` without `hashCode` puts equal objects in different buckets, so `contains` fails and duplicates appear. A mutable field in `hashCode` changed after insertion strands the entry in the wrong bucket. A non-symmetric `equals` (a subclass comparing differently from its parent) makes `list.contains` depend on which object's `equals` is called. In Android code these show up as duplicate rows from a `Set`, DiffUtil treating unchanged items as changed, or caches that never hit.

### Q6. How would you write equals for a class hierarchy, and how does Kotlin avoid the problem?

Using `instanceof` in `equals` with subclasses that add state breaks symmetry or transitivity: a `Point` equals a `ColorPoint` but not the other way round, or two `ColorPoint`s of different colours both equal one `Point`. There is no way to extend an instantiable class with a value component and keep the contract, as Effective Java explains.

Options: compare `getClass()` so only same-class objects are equal (breaks substitutability, but is correct); make value classes `final` and use composition (a `ColorPoint` has a `Point`); or define equality only at an abstract level where every subclass agrees.

Kotlin data classes cannot be `open`, so one data class can never extend another. Sealed hierarchies of data classes give each subclass its own `equals`, and instances of different subclasses are never equal.

### Q7. Why does a HashSet lose an element that is clearly in it?

Because the element was mutated after insertion in a way that changed its `hashCode`. The set stored it in the bucket for the old hash. `contains` and `remove` compute the new hash, look in a different bucket, and do not find it. Iteration walks all buckets, so the element still appears. It cannot be removed except by clearing or rebuilding the set.

The fix is immutable keys: Kotlin `data class` with `val` properties, Java final fields. If an object must change, remove it, change it, and add it back, or key the collection by a stable ID instead of the whole object.

### Q8. Explain LinkedHashMap and how to build an LRU cache with it.

`LinkedHashMap` is a `HashMap` plus a doubly linked list through all entries. In insertion-order mode (the default), iteration follows first insertion. In access-order mode (third constructor argument `true`), each `get` and `put` moves the entry to the tail. Overriding `removeEldestEntry` to return `true` when `size()` exceeds the limit evicts the head, the least recently used entry, after each insert. Everything is O(1).

On Android I would usually use `androidx.collection.LruCache` instead: it is synchronised, counts hits and misses, and supports `sizeOf` so the limit can be bytes (essential for Bitmaps) rather than entry count. Writing the LinkedHashMap version, or the HashMap plus doubly linked list version from scratch, is still a common live-coding exercise.

### Q9. How does ConcurrentHashMap achieve thread safety, and when would you use it on Android?

In the Java 8 design, there is no global lock. Inserting into an empty bin uses CAS; updating a non-empty bin synchronises on that bin's head node; reads are lock-free volatile reads. Resizing is cooperative, with threads helping to transfer bins. Size is kept in striped counters. Iterators are weakly consistent and never throw `ConcurrentModificationException`. Null keys and values are forbidden, so that `get` returning `null` unambiguously means absent.

On Android I use it for process-wide caches touched by several threads, such as an in-memory cache inside an OkHttp interceptor or an image loader, usually with `computeIfAbsent` for atomic get-or-create. In coroutine code I more often avoid shared maps: a single-threaded dispatcher via `limitedParallelism(1)`, a `Mutex`, or a `StateFlow` with `update {}` keeps the state confined.

> [!SENIOR]
> Point out the `computeIfAbsent` contract: the mapping function runs while the bin is locked, so it must be fast and must not touch the same map (Java 9+ can throw `IllegalStateException: Recursive update`). For an in-flight request cache, store a `Deferred` or `CompletableFuture` as the value so the expensive work runs outside the lock.

### Q10. What is the difference between Comparable and Comparator, and what does "consistent with equals" mean?

`Comparable` defines a class's natural order through `compareTo`; a class has one. `Comparator` is an external ordering, so you can sort the same class by name, then by date, without touching it.

Consistent with equals means `compare(a, b) == 0` exactly when `a.equals(b)`. Sorted collections (`TreeSet`, `TreeMap`) use only the comparator to detect duplicates, so an inconsistent comparator silently drops elements. `BigDecimal` is the standard example: `1.0` and `1.00` compare equal but are not `equals`, so a `HashSet` and a `TreeSet` disagree on their size. Fix comparators by adding a tie-breaker on a unique field.

### Q11. Why does ConcurrentModificationException happen in single-threaded code?

Non-concurrent collections keep a `modCount` that increments on every structural change. An iterator snapshots it and checks it on each `next()`. Removing from the list directly inside a for-each loop changes `modCount` behind the iterator's back, and the next `next()` throws.

Fixes: `removeIf` (one pass, and the cleanest), `Iterator.remove()`, iterating over a copy, or building a new filtered list, which is what idiomatic Kotlin does with `filter`. Also know the corner case: removing the second-to-last element ends the loop without an exception and skips the last element. Fail-fast detection is best effort, never a guarantee.

### Q12. Explain wildcards and PECS with an example.

Generics are invariant, so `List<Integer>` is not a `List<Number>`. Wildcards add use-site variance. `? extends T` means "some subtype of T": you can read `T`s but not add, so the parameter is a producer. `? super T` means "some supertype of T": you can add `T`s but reads give `Object`, so it is a consumer. PECS: Producer Extends, Consumer Super.

`Collections.copy(List<? super T> dest, List<? extends T> src)` lets you copy a `List<Integer>` into a `List<Number>`. `<T extends Comparable<? super T>> T max(Collection<? extends T>)` lets `max` work on a class that inherits `compareTo` from its parent. Kotlin expresses the same with `out` and `in`, mostly at the declaration site, so `List<Int>` is already a `List<Number>`.

### Q13. What is type erasure and what can you not do because of it?

The compiler checks generic types, inserts casts at use sites and then removes type arguments, so at run time `List<String>` and `List<User>` are the same class. It was done for backward compatibility with pre-generics bytecode.

So you cannot write `new T()`, `new T[n]`, `instanceof List<String>` or `T.class`; overloads differing only by type argument clash; static fields are shared across parameterisations; and generic varargs cause heap pollution. The compiler also generates bridge methods so that overriding works after erasure.

The workarounds are `Class<T>` tokens, super type tokens that capture a type in a subclass's generic signature, and in Kotlin, `inline` functions with `reified` type parameters, which substitute the real type at each call site.

### Q14. If generics are erased, how does Retrofit know a method returns `Call<List<User>>`?

Erasure removes type arguments from the objects, not from the declarations. Class files keep a `Signature` attribute for fields, method parameters, return types and superclasses, and reflection exposes it (`Method.getGenericReturnType()` returns a `ParameterizedType`). Retrofit reads its interface methods that way, and Gson's `TypeToken` reads the generic superclass of an anonymous subclass.

The Android catch is R8. If `Signature` attributes or the relevant classes are stripped, the generic information is gone and the app fails in release only. Libraries ship consumer rules for their own types, but your models and type tokens may need `-keepattributes Signature` and keep rules, especially under full mode, which is the default and stricter under AGP 9. I prefer codegen-based serialisation such as kotlinx.serialization or Moshi codegen so correctness does not depend on keep rules.

### Q15. What are SparseArray and ArrayMap, and when do they matter?

They are Android collections that trade CPU for memory. `SparseArray` maps `int` keys to objects using a sorted `int[]` of keys and a parallel `Object[]` of values: no boxed `Integer` keys and no per-entry `Node` objects. `ArrayMap` stores a sorted `int[]` of hashes and an interleaved array of keys and values, and recycles small arrays. Both use binary search, so lookups are O(log n), and inserts and removes shift arrays, O(n).

They matter when you have many small maps or int-keyed maps in memory-sensitive code: view state keyed by view ID, per-item metadata, framework internals such as `Bundle` (backed by an `ArrayMap`). They do not matter for a single map of a few entries, and they are the wrong choice for large maps with frequent inserts. I use the `androidx.collection` versions for consistent behaviour across API levels, and the newer androidx primitive maps for hot paths.

### Q16. What do Kotlin's collection builders create on the JVM, and does it matter?

`listOf()` returns a read-only implementation (a fixed-size list backed by an array for several elements, a singleton list for one, an empty object for none), `mutableListOf()` an `ArrayList`, `mutableMapOf()` and `mutableSetOf()` a `LinkedHashMap` and `LinkedHashSet`, `hashMapOf()` a `HashMap`, `sortedMapOf()` a `TreeMap`.

It matters in three ways. Order: Kotlin's default maps and sets preserve insertion order, unlike a Java `HashMap`, so converted code may change iteration order (usually for the better). Memory: linked variants add two references per entry. And mutability across the boundary: Kotlin's read-only `List` is a `java.util.List` at run time, so Java code or a cast can mutate it, and "read-only" is not "immutable". For truly immutable data across layers, copy defensively or use `kotlinx.collections.immutable`.

### Q17. Design an in-memory cache for a feed screen in a large app. Which collections and why?

I would start from what the cache must guarantee: bounded memory, thread safety, and predictable eviction.

- **Item models by ID**: an `androidx.collection.LruCache<String, FeedItem>` bounded by entry count, since items are small. Access-order eviction matches scrolling behaviour.
- **Thumbnails**: an `LruCache` bounded by bytes via `sizeOf` (`bitmap.allocationByteCount`), sized as a fraction of `maxMemory()`, cleared or trimmed in `onTrimMemory`. In practice Coil or Glide already provide this, and I would use theirs.
- **In-flight requests**: a `ConcurrentHashMap<String, Deferred<FeedPage>>` with `computeIfAbsent`, or a coroutine `Mutex` around a plain map, so concurrent requests for the same page share one network call and the entry is removed on completion.
- **Keys**: immutable data classes or plain strings, never mutable objects.

Persistence belongs in Room, not in memory; the memory cache only removes repeated decoding and network calls within a session.

> [!SENIOR]
> Add the measurement and failure angles: cache hit rate in debug overlays or analytics, behaviour on process death (memory caches vanish, so UI state must come from the database), and memory pressure (respond to `onTrimMemory`, where apps get only `UI_HIDDEN` and `BACKGROUND` since Android 14, and Android 17's stricter per-app memory limits rather than holding large caches indefinitely).

### Q18. A release build crashes with `ClassCastException: LinkedTreeMap cannot be cast to User`, but debug works. How do you investigate?

That exception means Gson deserialised JSON objects into its generic map type because it did not know the element type, so the generic type information was lost. In a debug-only-works situation the prime suspect is R8: release builds minify, and `Signature` attributes or the `TypeToken` subclass were removed. (Renamed model fields show up differently: as `null` values, not this exception.)

Steps: check the mapping file and R8 configuration (`-printconfiguration`) for `-keepattributes Signature` and rules for the model package; reproduce with a minified debug variant; inspect the APK with the APK Analyzer to see whether the class's generic signature survived. Fix with the correct keep rules or, better, move to a codegen serialiser (kotlinx.serialization, Moshi with codegen) whose adapters are generated at compile time and survive shrinking. Then add a release-variant instrumentation or smoke test on the parsing path, since the class of bug is invisible in debug.

## Problem solving

### Problem 1: Implement an O(1) LRU cache without LinkedHashMap

Implement `get(key)` and `put(key, value)` with a fixed capacity; both must run in O(1). When the cache is full, `put` evicts the least recently used entry.

#### Solution

A `HashMap` gives O(1) lookup from key to node; a doubly linked list gives O(1) move-to-front and remove-from-tail. Sentinel head and tail nodes remove null checks.

```kotlin
class LruCache<K : Any, V : Any>(private val capacity: Int) {

    init { require(capacity > 0) }

    private class Node<K, V>(val key: K?, var value: V?) {
        var prev: Node<K, V>? = null
        var next: Node<K, V>? = null
    }

    private val map = HashMap<K, Node<K, V>>((capacity / 0.75f).toInt() + 1)  // never resizes
    private val head = Node<K, V>(null, null)   // most recent side
    private val tail = Node<K, V>(null, null)   // least recent side

    init {
        head.next = tail
        tail.prev = head
    }

    fun get(key: K): V? {
        val node = map[key] ?: return null
        moveToFront(node)
        return node.value
    }

    fun put(key: K, value: V) {
        val existing = map[key]
        if (existing != null) {
            existing.value = value
            moveToFront(existing)
            return
        }
        if (map.size == capacity) {
            val lru = tail.prev!!                 // never the head sentinel when size > 0
            unlink(lru)
            map.remove(lru.key)
        }
        val node = Node(key, value)
        map[key] = node
        insertAfterHead(node)
    }

    private fun moveToFront(node: Node<K, V>) {
        unlink(node)
        insertAfterHead(node)
    }

    private fun unlink(node: Node<K, V>) {
        node.prev!!.next = node.next
        node.next!!.prev = node.prev
    }

    private fun insertAfterHead(node: Node<K, V>) {
        node.next = head.next
        node.prev = head
        head.next!!.prev = node
        head.next = node
    }
}
```

Both operations are O(1); memory is O(capacity). Pre-sizing the `HashMap` to `capacity / 0.75` avoids resizes. For thread safety, wrap the public methods in a lock (`@Synchronized`), because even `get` mutates the list. This is exactly what `LinkedHashMap` in access-order mode does internally, which is the follow-up point to make.

### Problem 2: Find the bugs

```java
public class CartSorter {
    static final class Item implements Comparable<Item> {
        String sku;
        int priceCents;
        Item(String sku, int priceCents) { this.sku = sku; this.priceCents = priceCents; }

        @Override public boolean equals(Object o) {
            return o instanceof Item && ((Item) o).sku.equals(sku);
        }
        // no hashCode

        @Override public int compareTo(Item other) {
            return priceCents - other.priceCents;
        }
    }

    static Set<Item> uniqueByPrice(List<Item> items) {
        Set<Item> sorted = new TreeSet<>(items);
        for (Item i : sorted) {
            if (i.priceCents == 0) sorted.remove(i);
        }
        return sorted;
    }
}
```

#### Solution

1. **`equals` without `hashCode`.** Any `HashSet` or `HashMap` of `Item` will hold duplicates and fail lookups. Add `hashCode` from the same fields as `equals`.
2. **Mutable fields used in equality.** `sku` and `priceCents` are non-final, so items can change while in a set. Make them `final`.
3. **Overflowing comparator.** `priceCents - other.priceCents` overflows for large opposite-signed values. Use `Integer.compare`.
4. **Comparator inconsistent with equals.** The `TreeSet` treats two different SKUs with the same price as duplicates and keeps only one. Unless "unique by price" is truly intended, add a tie-breaker on `sku`, and make `equals` cover the price too: otherwise the same SKU at two prices is equal but does not compare as 0.
5. **Removing while iterating.** `sorted.remove(i)` inside the for-each throws `ConcurrentModificationException` (unless the removed item happens to be the last one). Use `removeIf`.

```java
public class CartSorter {
    static final class Item implements Comparable<Item> {
        final String sku;
        final int priceCents;
        Item(String sku, int priceCents) { this.sku = sku; this.priceCents = priceCents; }

        @Override public boolean equals(Object o) {
            if (this == o) return true;
            if (!(o instanceof Item)) return false;
            Item other = (Item) o;
            return priceCents == other.priceCents && sku.equals(other.sku);
        }
        @Override public int hashCode() { return 31 * sku.hashCode() + priceCents; }

        @Override public int compareTo(Item other) {
            int byPrice = Integer.compare(priceCents, other.priceCents);
            return byPrice != 0 ? byPrice : sku.compareTo(other.sku);   // consistent with equals
        }
    }

    static Set<Item> sortedPaidItems(List<Item> items) {
        TreeSet<Item> sorted = new TreeSet<>(items);
        sorted.removeIf(i -> i.priceCents == 0);
        return sorted;
    }
}
```

In Kotlin the whole class becomes `data class Item(val sku: String, val priceCents: Int)` with `compareBy<Item>({ it.priceCents }, { it.sku })`, and the method becomes `items.filter { it.priceCents != 0 }.toSortedSet(comparator)`.

### Problem 3: Top K most frequent event names

Analytics events arrive as a list of names (possibly millions). Return the `k` most frequent names, most frequent first, ties broken alphabetically.

#### Solution

Count with a hash map, then keep a min-heap of size `k`, so memory for the selection is O(k) and time is O(n + m log k) for `m` distinct names, rather than O(m log m) for sorting them all.

```kotlin
fun topK(events: List<String>, k: Int): List<String> {
    require(k > 0)
    val counts = HashMap<String, Int>()
    for (e in events) counts[e] = (counts[e] ?: 0) + 1         // O(n)

    // Heap ordered so the weakest candidate is on top: lowest count, then alphabetically last.
    val weakestFirst = compareBy<Map.Entry<String, Int>> { it.value }
        .thenByDescending { it.key }
    val heap = java.util.PriorityQueue(k + 1, weakestFirst)

    for (entry in counts.entries) {                          // O(m log k), m distinct names
        heap.offer(entry)
        if (heap.size > k) heap.poll()                       // drop the weakest
    }

    // Polling gives weakest first, so reverse for the answer.
    return buildList { while (heap.isNotEmpty()) add(heap.poll().key) }.asReversed()
}
```

Points to discuss: `PriorityQueue` iteration order is not sorted, so the result must be produced by polling; the comparator uses `compareBy` rather than subtraction, so it cannot overflow; and the counting loop uses plain Kotlin operators rather than `Map.merge`, a platform API only from API 24 (with `minSdk` 24 or higher, `merge` is fine and avoids a second lookup). If `m` is small, sorting all entries with `sortedWith` is simpler and fast enough; the heap matters when distinct names are many and `k` is small. For a stream that does not fit in memory, the follow-up is an approximate algorithm such as Count-Min Sketch with a heap, which trades exactness for bounded memory.

## Recap

- Kotlin collections are Java collections at run time: `mutableListOf` is `ArrayList`, `mutableMapOf` is `LinkedHashMap`, read-only `List` is a view over `java.util.List`, not an immutable list.
- `ArrayList` and `ArrayDeque` beat `LinkedList` for nearly every workload; allocation and locality matter more than big-O on Android.
- `HashMap`: power-of-two table, spread hash, chains that become red-black trees past 8 nodes (table at least 64), load factor 0.75, resize by doubling. Pre-size with `expected / 0.75`.
- `LinkedHashMap` in access order plus `removeEldestEntry` is an LRU cache; `LruCache` adds byte sizing. `TreeMap` gives sorted navigation in O(log n) and uses only `compareTo`.
- `ConcurrentHashMap`: CAS and per-bin locks, weakly consistent iterators, no nulls, atomic `computeIfAbsent` that must stay short.
- Override `equals` and `hashCode` together from the same immutable fields; mutable keys strand entries. Watch `BigDecimal` scale, `Double` NaN and arrays in data classes.
- Comparators: never subtract; add tie-breakers to stay consistent with equals.
- `ConcurrentModificationException` is usually single-threaded; use `removeIf` or `Iterator.remove`.
- Generics are invariant; PECS: producer `extends`, consumer `super` (Kotlin `out` and `in`). Erasure removes type arguments from objects but `Signature` attributes keep them on declarations, which reflection and R8 keep rules depend on.
- `SparseArray` and `ArrayMap` save memory for small, int-keyed or numerous maps at O(log n) cost; prefer the `androidx.collection` versions and the androidx primitive maps for hot paths.
