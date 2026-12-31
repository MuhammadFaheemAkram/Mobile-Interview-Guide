---
title: Output Prediction Puzzles
summary: Over fifty "what does this print" and "does it compile" puzzles in Kotlin, Java and coroutines on initialisation order, data classes, equality and caches, smart casts, null safety, lazy, scope functions, extensions, inline returns, sequences, generics, delegation, coroutine ordering, cancellation and flows.
level: advanced
tags: [android, kotlin, java, puzzles, equality, initialisation, coroutines, flow, generics]
checked: 2026-12-23
---

## Overview

Output prediction is a favourite screening tool for Android roles because it is fast, hard to bluff and shows how deep your Kotlin goes. The interviewer shows ten lines and asks what prints, in what order, whether it compiles, or whether it crashes. Getting it right needs the actual rules: the order in which a JVM object is built, which equality you are calling, when the compiler will smart-cast, how extensions are resolved, what a `return` inside a lambda returns from, how sequences and flows evaluate, and how coroutines are scheduled on one thread.

Each puzzle has the code and a collapsed solution with the output and the reason. Cover the solution, say your prediction out loud with the reason, then check. The reason matters more than the output: the follow-up is always "why?" and then "how would you fix it?" or "where have you seen this in production?".

Unless a puzzle says otherwise, assume Kotlin 2.x (the K2 compiler) on the JVM, all code in one file, and coroutines from `kotlinx.coroutines`. Java puzzles assume a modern JDK. The outputs were checked by running the code; where a crash message differs between a desktop JVM and Android's ART, the solution says so.

> [!NOTE]
> Every puzzle here is deterministic. The coroutine puzzles run inside `runBlocking`, whose single-threaded event loop makes ordering predictable. On `Dispatchers.Default` the same code could interleave differently, and saying so is part of a strong answer. The companion topic on concurrency patterns has another set of coroutine puzzles on start modes, dispatchers, exception handlers and timeouts; this page avoids repeating them.

## How it works under the hood

Ten rules explain almost every puzzle on this page. Learn them before you start.

**1. Construction runs top-down, then in textual order.** Constructor arguments are evaluated, then the superclass is fully constructed (its property initialisers and `init` blocks), then this class's property initialisers and `init` blocks run interleaved **in the order they appear in the source**, and finally the body of a secondary constructor. Until a subclass's initialisers run, its fields hold JVM defaults (`null`, `0`, `false`), whatever their Kotlin types say.

```mermaid
flowchart TD
  A["Evaluate constructor arguments"] --> B["Superclass: initialisers and init blocks in source order"]
  B --> C["This class: initialisers and init blocks in source order"]
  C --> D["Secondary constructor body, if one was called"]
  B -.->|"open call from superclass"| E["Override sees subclass fields as null, 0 or false"]
```

**2. Static state is initialised on first real use.** A companion object's properties and `init` blocks run when the outer class is initialised: the first instance, or the first access to a non-constant companion member. A `const val` is copied into the caller at compile time, so reading it initialises nothing. An `object` is initialised on first access. The JVM makes class initialisation thread-safe.

**3. Equality has three flavours.** `==` calls `equals` and handles `null`. `===` compares references. For numbers, the static type decides: values typed as `Double` compare with IEEE 754 rules (`NaN != NaN`, `-0.0 == 0.0`), while values typed as `Any` or held in collections use `equals`, where `NaN` equals itself and `-0.0` differs from `0.0`.

| Expression | Result | Why |
| --- | --- | --- |
| `"kt" === "kt"` | `true` | Literals and constant expressions are interned |
| `boxed127 === other127` (both `Any`) | `true` | `Integer.valueOf` caches -128 to 127 |
| `boxed128 === other128` | `false` | Two different `Integer` objects |
| `intArrayOf(1) == intArrayOf(1)` | `false` | Arrays use identity; use `contentEquals` |
| `listOf(1) == listOf(1)` | `true` | Collections compare contents |

**4. Data classes look only at the primary constructor.** `equals`, `hashCode`, `toString`, `copy` and `componentN` use primary-constructor properties. `copy` is shallow. A data class with `var` properties changes its hash code when mutated.

**5. Smart casts need a value that cannot change between check and use.** Local `val`s, local `var`s that no concurrently running lambda can modify, and `val` properties without a custom getter declared in the same module are stable. A `var` property, an `open` property and a property from another module are not.

**6. Extensions are resolved statically, members win.** The compiler picks an extension from the declared type of the receiver, not the runtime type. If a member with the same signature exists, the member is always called.

**7. A bare `return` returns from the nearest `fun`.** Inside a lambda it is allowed only when the lambda is passed to an `inline` function, and then it returns from the enclosing function (a non-local return). `return@label` returns from the lambda only.

**8. Collections are eager, sequences are lazy and vertical.** List operators run each stage over the whole list before the next stage. Sequence operators pass each element through the whole chain before the next element, nothing runs without a terminal operation, and every terminal operation runs the chain again.

**9. Generics are erased on the JVM.** `List<String>` and `List<Int>` are the same class at runtime. You cannot check `is List<String>`, a cast to `List<String>` is unchecked and fails only when an element is used, and two functions that differ only in type arguments clash.

**10. Coroutines on `runBlocking` follow a FIFO event loop.** `launch` and `async` schedule and return. The current coroutine keeps running until it suspends or finishes; then queued coroutines run in order. Cancellation is cooperative and travels through the job tree; catching a `CancellationException` with `runCatching` or a broad `catch` does not undo the cancellation, it only hides the signal. Flows are cold and sequential: each element travels the whole operator chain before the next one is produced.

```mermaid
sequenceDiagram
  participant Body as runBlocking body
  participant Queue as Event loop queue
  participant Child as Launched child
  Body->>Queue: launch schedules child
  Body->>Body: keeps running until it suspends
  Body->>Queue: suspends at delay, join or await
  Queue->>Child: runs queued coroutines in FIFO order
  Child-->>Queue: finishes or suspends
  Queue->>Body: resumes the body when its wait is over
```

## Pitfalls and interview traps

> [!TRAP]
> **"A non-null Kotlin property can never be null."** During construction it can: an `open` function called from a superclass `init` reads the subclass's backing field before it is assigned and sees `null`. The type system cannot see it. Never call open members from constructors or `init` blocks.

> [!TRAP]
> **"`copy()` gives me an independent object."** It gives you a new object whose properties point at the same values. A `MutableList` inside a data class is shared between the original and the copy. Keep data class properties immutable.

> [!TRAP]
> **"`x?.let { ... } ?: fallback` is an if/else."** The elvis branch also runs when the lambda returns `null`. When the lambda's last expression can be `null`, both branches run. Use `if (x != null) ... else ...` when you mean if/else.

> [!TRAP]
> **"`List<T>` is immutable."** It is a read-only view. The same object may be a `MutableList` that someone else is changing, and a cast gets write access back. Use `toList()` for a snapshot or persistent collections when immutability is a guarantee you need.

> [!TRAP]
> **"`runCatching` is a neat way to handle errors in a coroutine."** It catches `CancellationException` too, so a cancelled coroutine carries on running as if nothing happened. Rethrow cancellation, or catch the specific exceptions you expect.

> [!TRAP]
> **"`==` on boxed numbers in Java compares values."** For `Integer`, `Long` and `Short`, `==` compares references; it happens to work between -128 and 127 because of the box cache and fails outside that range. Kotlin's `==` always compares values, which is one less trap when you read Java code during a migration.

> [!WARNING]
> Several puzzles compile cleanly and crash in production: an unchecked generic cast that fails far from the cast, a platform type from Java that is `null`, a lateinit read before assignment, a nullable `Integer` unboxed inside a Java ternary, and modifying a list while iterating it. Always give the fix along with the output.

> [!SENIOR]
> After the output, connect the puzzle to a real failure and the tool that prevents it. "This is why a crash said `label` was null even though it is non-null: the base `Fragment` called an open method from its constructor." "This is how a cancelled ViewModel coroutine kept writing to the database: a `runCatching` around `delay`." Naming the lint check, the compiler warning or the test that would have caught it is what separates a senior answer from a correct one.

## Interview questions

### Q1. In what order is a Kotlin object initialised?

The constructor arguments are evaluated first. Then the superclass is constructed completely: its property initialisers and `init` blocks run in source order. Then the class's own property initialisers and `init` blocks run, interleaved in the order they are written, so an `init` block can only read properties declared above it. A secondary constructor must delegate to the primary one (directly or through another secondary), and its body runs last. On the JVM all of this is one `<init>` method per constructor, and the fields start with default values. That is why an open method called from a superclass sees `null` in a subclass property, and why the IDE warns about calling non-final functions in constructors.

### Q2. What is the difference between `==`, `===` and `equals` in Kotlin?

`a == b` compiles to `a?.equals(b) ?: (b === null)`: null-safe structural equality. `===` is reference identity. For primitive types the compiler uses primitive comparison where both sides are statically primitive. Once a number is boxed (stored as `Any` or `Int?`), `===` compares `Integer` objects, which are cached only from -128 to 127; the K2 compiler warns that identity equality on `Int?` operands is prohibited for exactly this reason. Floating-point `==` follows IEEE 754 when both operands are statically `Double` or `Float` and follows `equals` otherwise. Arrays have identity `equals`, so `==` on arrays is almost always a bug; use `contentEquals`.

### Q3. What exactly do data classes generate, and what are the traps?

For properties declared in the primary constructor, the compiler generates `equals`, `hashCode`, `toString`, `componentN` functions in declaration order, and `copy`. Properties declared in the body are ignored by all of them. Traps: `copy` is shallow; `var` properties change `hashCode` and break `HashSet` and `HashMap` membership; destructuring is positional, so `val (end, start) = range` silently swaps the values (Kotlin 2.5 adds a name-based destructuring form, while the classic parenthesised form stays positional); and a data class holding an array compares the array by identity. Use data classes for immutable values, and plain classes for entities with identity.

### Q4. When can the compiler smart-cast, and when can it not?

Only when the value is stable between the check and the use. Stable: local `val`s; local `var`s that are not modified by a lambda that could run concurrently; `val` properties with no custom getter, not `open`, declared in the same module. Not stable: `var` properties (another thread could change them), `open` or custom-getter properties (each read may return something else), and properties from other modules (their implementation could change without recompiling you). K2 is smarter than K1: it smart-casts after `||` checks into a common supertype, through local `val`s that hold a check result, and in more `when` branches. The fixes for an unstable value are the same as ever: copy it to a local `val`, or use `?.let`.

### Q5. How are extension functions dispatched?

Statically. An extension is compiled to a static method that takes the receiver as its first parameter, so the compiler chooses it from the declared type at the call site. Declaring `fun Shape.name()` and `fun Circle.name()` and calling `name()` on a `val s: Shape = Circle()` calls the `Shape` version. A member with the same signature always wins over an extension, and the IDE flags the extension as shadowed; an extension with a different signature is an overload and can be chosen. Extensions can be declared on nullable receivers (`fun String?.orDash()`), which is how `isNullOrEmpty` and `orEmpty` work.

### Q6. What does `return` inside a lambda do?

A bare `return` always returns from the nearest enclosing `fun`. That is only possible when the lambda is inlined into that function, so it is allowed in lambdas passed to `inline` functions (`forEach`, `let`, `run`, `map`) and rejected elsewhere. `return@forEach` (or a custom label) returns from the lambda itself, which inside `forEach` behaves like `continue`. An anonymous function (`fun(x: Int) { return }`) has its own `return`, which returns from the anonymous function. Parameters marked `crossinline` forbid non-local returns because the lambda will run in another context, such as a `Runnable`.

### Q7. How does `lazy` behave, including when the initialiser fails?

The default `lazy` uses `LazyThreadSafetyMode.SYNCHRONIZED`: the first access runs the initialiser under a lock and stores the value, and later accesses return it without locking. If the initialiser throws, nothing is stored, the exception propagates to the caller, and the next access runs the initialiser again. `PUBLICATION` lets several threads run the initialiser and keeps the first value published; `NONE` has no synchronisation and suits single-threaded use, such as main-thread-only UI code. The delegate keeps whatever the initialiser captured until the initialiser succeeds, and the value itself for as long as the delegate lives. A `by lazy` property in a Fragment that caches a `View` therefore holds the old view after `onDestroyView`, which is a common leak.

### Q8. What is the difference between a list pipeline and a sequence pipeline?

A list pipeline is eager and horizontal: `map` builds a whole new list, then `filter` builds another, and so on. A sequence is lazy and vertical: the terminal operation pulls one element at a time through every stage, and short-circuiting terminals such as `first` stop early. Sequences avoid intermediate lists and can process infinite sources; lists are faster for small collections and single operations because they have less per-element overhead. A sequence is re-evaluated on every terminal operation, and stateful operators cost memory: `sorted` must consume the whole upstream before it emits anything, while `distinct` streams but remembers every element it has seen.

### Q9. What does type erasure mean for Kotlin code on Android?

At runtime, type arguments are gone: `List<String>` is just `java.util.List`. So `is List<String>` does not compile (use `is List<*>` and check elements), a cast `as List<String>` is unchecked and fails with `ClassCastException` only when an element is used as a `String`, and overloads that differ only in type arguments clash at the JVM level unless you rename one with `@JvmName`. `inline` functions with `reified` type parameters work around erasure because the type is substituted at each call site. Gson's `TypeToken` and Moshi's `Types.newParameterizedType` exist for the same reason: to keep type arguments that erasure would drop.

### Q10. What is the Integer cache, and how does it bite in Kotlin and Java?

`Integer.valueOf` returns cached instances for values from -128 to 127 (the upper bound can be raised on some JVMs, but the range is guaranteed). Autoboxing calls `valueOf`, so two boxed 127s are the same object and two boxed 128s are usually not. In Java, `==` between two `Integer`s compares references, so code that "works" in tests with small IDs breaks in production with large ones. In Kotlin, `==` calls `equals`, so this only shows up with `===` on boxed values, which the compiler flags when both sides are `Int?`. `Long`, `Short`, `Byte` and `Character` (0 to 127) have similar caches; `Double` and `Float` do not.

### Q11. What order do coroutines run in on `runBlocking`?

`runBlocking` runs an event loop on the current thread. `launch` and `async` with the default start add a task to that loop and return immediately; the caller keeps running until it suspends (`delay`, `join`, `await`, `yield`, a `coroutineScope` waiting for children) or finishes. Then queued tasks run in FIFO order, each until its own next suspension. `coroutineScope { }` runs its block immediately, then suspends until its children complete. `yield()` puts the current coroutine at the back of the queue. On a multi-threaded dispatcher the same code runs in parallel and only the happens-before relationships created by `join`, `await` and structured scopes are guaranteed.

### Q12. Why should you never swallow `CancellationException`?

Because cancellation is cooperative and travels as that exception. When a coroutine is cancelled, the next suspending call throws `CancellationException`; if a `catch (e: Exception)` or `runCatching` swallows it, the coroutine continues with `isActive == false`, and every later cancellable suspending call throws again immediately. The visible symptoms are work that keeps running after a screen closes, false error states, and retry loops that spin without ever waiting. Catch specific exceptions, or rethrow `CancellationException` (or call `ensureActive()`) in broad handlers. For suspending cleanup after cancellation, wrap it in `withContext(NonCancellable)`.

### Q13. How do `take`, `catch` and `onCompletion` interact in a flow?

`take(n)` collects n values and then throws an internal `AbortFlowException` into the upstream to stop it, so upstream `finally` blocks run and the downstream sees normal completion. `catch` handles exceptions from upstream operators only, never from the collector below it, and can emit fallback values. `onCompletion` runs when the flow completes, normally or exceptionally, and receives the cause; it does not handle the exception, so an upstream `onCompletion` sees the error and a downstream one placed after `catch` sees normal completion. Operator order therefore changes behaviour, which is exactly what interviewers test.

### Q14. How does `StateFlow` decide whether to emit?

`MutableStateFlow` holds one value and compares new values with the current one using `equals`. Setting an equal value does nothing, so collectors are not resumed. It is also conflated: a slow collector sees only the latest value, never a backlog. With data classes this is usually what the UI wants (no redundant renders), and it is the source of two classic bugs: mutating a list inside the state and reassigning the same instance (equal, so nothing emits), and expecting every intermediate value (`Loading` then `Success` without a suspension point in between shows only `Success`).

> [!SENIOR]
> The senior move with any puzzle is to name the rule, not recite the output. "Construction runs top-down and the override reads a field before its initialiser" generalises to every variant the interviewer can invent; memorising outputs does not.

## Problem solving

### Initialisation order

### Problem 1: Initialisers, init blocks and a secondary constructor

What does this print?

```kotlin
class Widget(name: String) {
    val first = "first: $name".also(::println)
    init { println("init 1") }
    val second = "second".also(::println)
    init { println("init 2: $second") }

    constructor() : this("default") { println("secondary") }
}

fun main() {
    Widget()
}
```

#### Solution

```text
first: default
init 1
second
init 2: second
secondary
```

The secondary constructor delegates to the primary one first, so the whole primary initialisation runs before `secondary` prints. Inside the primary initialisation, property initialisers and `init` blocks run in source order, interleaved. Move the second `init` block above `val second` and it no longer compiles, because it would read `second` before its initialiser (the compiler reports that `second` must be initialised).

### Problem 2: An open function called from the superclass

What does this print?

```kotlin
open class Base {
    init { println("Base sees ${describe()}") }
    open fun describe() = "base"
}

class Derived : Base() {
    private val label: String = "derived"
    private val count = 42
    override fun describe() = "label=$label count=$count"
}

fun main() {
    println(Derived().describe())
}
```

#### Solution

```text
Base sees label=null count=0
label=derived count=42
```

`Base`'s `init` runs before `Derived`'s initialisers, and `describe()` is dispatched virtually to the override, which reads the fields while they still hold JVM defaults: `null` for the `String` (despite its non-null type) and `0` for the `Int`. After construction the fields are set. If the override had called `label.length`, it would throw a `NullPointerException` with no `!!` in sight. The IDE flags this as a call to a non-final function in a constructor; the fix is not to make such calls. This is the real cause of "impossible" null crashes in custom Views and base Fragments that call an open `setup()` from `init`.

### Problem 3: Companion objects and const

What does this print?

```kotlin
class Config {
    companion object {
        init { println("companion init") }
        const val VERSION = 3
        val loadedAt = "now".also { println("loadedAt") }
    }
    init { println("instance init") }
}

fun main() {
    println("start")
    println(Config.VERSION)
    Config()
    Config()
    println(Config.loadedAt)
}
```

#### Solution

```text
start
3
companion init
loadedAt
instance init
instance init
now
```

A `const val` is copied into the caller at compile time, so reading `Config.VERSION` does not touch the class at all. The first `Config()` triggers class initialisation, which runs the companion's `init` and property initialisers in source order; the companion's properties are static fields of `Config` on the JVM. The second instance does not initialise the class again. Reading `loadedAt` returns the stored value without printing. The same rule explains why a heavy companion initialiser runs on whichever thread first touches the class, often the main thread during startup.

### Problem 4: lateinit

What does this print?

```kotlin
class Screen {
    lateinit var title: String
    fun show() = println(if (::title.isInitialized) title else "no title")
}

fun main() {
    val screen = Screen()
    screen.show()
    screen.title = "Home"
    screen.show()
    println(Screen().title)
}
```

#### Solution

`no title`, `Home`, then the program crashes with `UninitializedPropertyAccessException: lateinit property title has not been initialized`.

`::title.isInitialized` checks the backing field without reading it. Reading an unassigned `lateinit` property throws a specific exception that names the property, which is better than a bare `NullPointerException` but still a crash. `lateinit` fits values set by a framework before first use (injected fields, views bound in `onViewCreated`); state that is legitimately absent should be nullable or a sealed state.

### Data classes

### Problem 5: Properties declared in the body

What does this print?

```kotlin
data class User(val id: Int, val name: String) {
    var loginCount = 0
}

fun main() {
    val a = User(1, "Ana")
    val b = User(1, "Ana")
    a.loginCount = 5
    println(a == b)
    println(a)
    println(a.copy().loginCount)
}
```

#### Solution

```text
true
User(id=1, name=Ana)
0
```

Generated members only use primary-constructor properties, so `loginCount` is ignored by `equals`, `hashCode` and `toString`, and `copy` creates a new object through the primary constructor, which starts `loginCount` at 0 again. Two users with different login counts are "equal", which is either the design (identity by `id` and `name`) or a bug. Say which.

### Problem 6: copy is shallow

What does this print?

```kotlin
data class Cart(val items: MutableList<String>)

fun main() {
    val a = Cart(mutableListOf("apple"))
    val b = a.copy()
    b.items += "pear"
    println(a.items)
    println(a == b)
    println(a === b)
}
```

#### Solution

```text
[apple, pear]
true
false
```

`copy()` creates a new `Cart` whose `items` points at the same `MutableList`. Adding through `b` is visible through `a`, the two carts stay equal because their lists are the same object, and they are different instances. In a `StateFlow<UiState>`, this pattern means you mutate the old state in place, emit a "new" state equal to it, and the UI never updates. Fix: `val items: List<String>` and `copy(items = items + "pear")`.

### Problem 7: A data class mutated inside a HashSet

What does this print?

```kotlin
data class Point(var x: Int, var y: Int)

fun main() {
    val p = Point(1, 2)
    val set = hashSetOf(p)
    p.x = 10
    println(set.contains(p))
    println(set.contains(Point(1, 2)))
    println(set.size)
    println(set.first() == p)
}
```

#### Solution

```text
false
false
1
true
```

The element was stored under the hash of `Point(1, 2)`, which is `31 * 1 + 2 = 33`. After the mutation, `p` hashes to `31 * 10 + 2 = 312`, so `contains(p)` looks in another bucket and finds nothing. `contains(Point(1, 2))` finds the right bucket, but the stored object now equals `Point(10, 2)`, so `equals` fails. The element is still in the set, unreachable by lookup. Keys and set elements must be immutable, which is the strongest argument for `val`-only data classes.

### Problem 8: Destructuring is positional

What does this print?

```kotlin
data class Range(val start: Int, val end: Int)

fun main() {
    val (end, start) = Range(1, 5)
    println("start=$start end=$end")
}
```

#### Solution

`start=5 end=1`.

`val (a, b) = x` calls `x.component1()` and `x.component2()` in order; the variable names are irrelevant. Reordering the constructor parameters of a data class silently swaps every destructuring call site that relies on order. Kotlin 2.5 makes name-based destructuring stable as a separate syntax that matches by property name; the classic parenthesised form keeps its positional meaning, so existing code does not change behaviour. In code review, destructure only small, stable types such as `Pair` and map entries.

### Equality and caches

### Problem 9: String identity

What does this print?

```kotlin
fun main() {
    val a = "kotlin"
    val b = "kotlin"
    val c = String("kotlin".toCharArray())
    val d = "kot" + "lin"
    val part = "kot"
    val e = part + "lin"
    println(a == c)
    println(a === b)
    println(a === c)
    println(a === d)
    println(a === e)
    println(a === e.intern())
}
```

#### Solution

```text
true
true
false
true
false
true
```

`==` compares contents, so `a == c`. String literals are interned in the constant pool, so `a` and `b` are the same object. `c` is built at runtime and is a new object. `"kot" + "lin"` is a constant expression that the compiler folds into the literal `"kotlin"`. `part + "lin"` is concatenated at runtime because `part` is a local `val`, not a `const`, and produces a new object. `intern()` returns the pooled instance. The lesson: never use `===` for strings; the result depends on compiler folding.

### Problem 10: Boxed integers

What does this print?

```kotlin
fun main() {
    val small = 127
    val big = 128
    val a: Any = small
    val b: Any = small
    val c: Any = big
    val d: Any = big
    println(a === b)
    println(c === d)
    println(c == d)
}
```

#### Solution

```text
true
false
true
```

Assigning an `Int` to `Any` boxes it with `Integer.valueOf`, which returns cached instances from -128 to 127. The two 127 boxes are the same object; the two 128 boxes are different objects with equal values. `==` calls `equals` and compares values. With `Int?` on both sides, K2 warns that identity equality is prohibited, precisely because the result depends on this cache.

### Problem 11: Arrays and collections

What does this print?

```kotlin
fun main() {
    val a = intArrayOf(1, 2)
    val b = intArrayOf(1, 2)
    println(a == b)
    println(a.contentEquals(b))
    println(listOf(1, 2) == listOf(1, 2))
    println(setOf(a).contains(b))
    println(a.toList() == b.toList())
}
```

#### Solution

```text
false
true
true
false
true
```

Arrays are JVM arrays with `Object.equals`, so `==` is identity. `contentEquals` compares elements. Lists compare element by element. A set of arrays hashes by identity, so an equal-content array is not found. This matters in data classes too: a data class with an `IntArray` property has an `equals` that compares the array by identity, which is why the IDE suggests overriding `equals` and `hashCode` there.

### Problem 12: NaN and negative zero

What does this print?

```kotlin
fun main() {
    val x = Double.NaN
    println(x == x)
    val boxed: Any = x
    println(boxed == boxed)
    println(0.0 == -0.0)
    val zero: Any = 0.0
    val negativeZero: Any = -0.0
    println(zero == negativeZero)
    println(listOf(Double.NaN).contains(Double.NaN))
    println(listOf(Double.NaN, 0.0, -0.0).sorted())
}
```

#### Solution

```text
false
true
true
false
true
[-0.0, 0.0, NaN]
```

When both operands are statically `Double`, `==` follows IEEE 754: `NaN` is not equal to anything, itself included, and `-0.0 == 0.0`. When the static type is `Any`, `==` calls `Double.equals`, which treats `NaN` as equal to itself and distinguishes the zeros. Collections use `equals` and `compareTo`, so `contains(NaN)` is `true` and sorting puts `-0.0` before `0.0` and `NaN` last. The same value can therefore be equal in one line and not in the next, depending only on the declared type.

### Problem 13: Read-only is not immutable

What does this print?

```kotlin
fun main() {
    val source = mutableListOf(1, 2, 3)
    val view: List<Int> = source
    source += 4
    println(view)
    (view as MutableList<Int>).add(5)
    println(source)

    val fixed = listOf(1, 2)
    (fixed as MutableList<Int>)[0] = 9
    println(fixed)
    fixed.add(3)
}
```

#### Solution

```text
[1, 2, 3, 4]
[1, 2, 3, 4, 5]
[9, 2]
```

Then the program crashes with `UnsupportedOperationException`.

`List<Int>` is a read-only interface over the same `ArrayList`, so changes through `source` show through `view`, and a cast gives write access back. `listOf(1, 2)` on the JVM is currently backed by `Arrays.asList`, a fixed-size list over an array: `set` works and `add` throws. That is an implementation detail, not a contract; the contract is "do not mutate". Expose `List` from a ViewModel but hand out snapshots (`toList()`) when the caller must not see later changes.

### Smart casts and null safety

### Problem 14: Smart cast on a property

Does this compile?

```kotlin
class Session {
    var token: String? = null
}

fun printLength(session: Session) {
    if (session.token != null) {
        println(session.token.length)
    }
}
```

#### Solution

No. The compiler reports that a smart cast to `String` is impossible because `token` is a mutable property that could be changed concurrently.

Between the check and the use, another thread (or a call in between) could set `token` back to `null`, so the compiler refuses. Fixes: `session.token?.let { println(it.length) }`, or `val token = session.token` followed by the check on the local. Both read the property once, which is also the correct behaviour under concurrency. The same error appears for `open` properties and properties declared in another module.

### Problem 15: A local var captured by a lambda

Which line fails to compile?

```kotlin
fun main() {
    var name: String? = "kotlin"
    if (name != null) println(name.length)   // Line A
    val reset = { name = null }
    if (name != null) {
        reset()
        println(name.length)                 // Line B
    }
}
```

#### Solution

Line B. Line A compiles; line B fails because `name` is a local variable that is mutated in a capturing closure.

Before the lambda exists, nothing else can change `name`, so line A smart-casts. Once a lambda that writes `name` has been created, the compiler cannot prove the variable is unchanged between the check and the use (here, `reset()` really does set it to `null`). Copy it into a `val` before checking, or restructure so the lambda does not write captured state. The same rule protects you when a callback captures and mutates a local in Android code.

### Problem 16: Smart casts across when branches

What does this print?

```kotlin
fun describe(x: Any): String = when {
    x is String && x.length > 3 -> "long string ${x.uppercase()}"
    x is Int || x is Long -> "number"
    x !is List<*> -> "other"
    else -> "list of ${x.size}"
}

fun main() {
    println(describe("kotlin"))
    println(describe("kt"))
    println(describe(5L))
    println(describe(listOf(1, 2)))
}
```

#### Solution

```text
long string KOTLIN
other
number
list of 2
```

On the right of `&&`, `x` is already a `String`. `"kt"` fails the length check, is neither `Int` nor `Long`, and is not a `List`, so it lands in `other`. In the `else` branch the compiler knows the previous condition `x !is List<*>` was false, so `x` is smart-cast to `List<*>` and `x.size` compiles. The order of branches is part of the logic: a short string never reaches a "string" branch because there is none for it.

### Problem 17: let and the elvis operator

What does this print?

```kotlin
fun save(value: String): String? {
    println("saving $value")
    return null
}

fun main() {
    val input: String? = "draft"
    input?.let { save(it) } ?: println("nothing to save")
}
```

#### Solution

```text
saving draft
nothing to save
```

`input` is not null, so the lambda runs and calls `save`, which returns `null`. The whole `?.let { }` expression is therefore `null`, and the elvis branch runs too. This is the classic reason not to use `?.let ?:` as an if/else: the "else" depends on the lambda's result. Use `if (input != null) save(input) else println(...)`, or make sure the lambda ends with a non-null value.

### Problem 18: A platform type from Java

What does this print?

```kotlin
fun main() {
    val home: String? = System.getenv("SURELY_NOT_SET_VAR")
    println(home?.length)
    val raw = System.getenv("SURELY_NOT_SET_VAR")
    println("before")
    println(raw.length)
}
```

#### Solution

`null`, `before`, then a `NullPointerException` on `raw.length`.

`System.getenv` is a Java method without nullability annotations, so it returns the platform type `String!`. Declaring `home: String?` makes the compiler enforce null checks. `raw` keeps the platform type, so `raw.length` compiles with no check and fails at runtime. On a desktop JVM the message reads "Cannot invoke String.length() because raw is null"; on Android it reads "Attempt to invoke virtual method 'int java.lang.String.length()' on a null object reference". Fix: declare Java results with an explicit nullable type at the boundary, and annotate your own Java code with `@Nullable` and `@NonNull` so Kotlin sees real types.

### Lazy, properties and scope functions

### Problem 19: A lazy initialiser that fails

What does this print?

```kotlin
var attempts = 0

val token: String by lazy {
    attempts++
    println("attempt $attempts")
    if (attempts < 2) error("network down")
    "token-$attempts"
}

fun main() {
    repeat(3) {
        try {
            println(token)
        } catch (e: IllegalStateException) {
            println("failed: ${e.message}")
        }
    }
}
```

#### Solution

```text
attempt 1
failed: network down
attempt 2
token-2
token-2
```

When the initialiser throws, `lazy` stores nothing and rethrows; the next access runs the initialiser again. Once it succeeds, the value is cached and the third access does not run the lambda. That is convenient for retrying, and a trap when the initialiser has side effects (two analytics events, two file writes) or is slow and called from the main thread.

### Problem 20: Initialiser versus getter

What does this print?

```kotlin
var counter = 0

class Ids {
    val fixed = ++counter
    val computed get() = ++counter
}

fun main() {
    val ids = Ids()
    println("${ids.fixed} ${ids.fixed} ${ids.computed} ${ids.computed} ${ids.fixed}")
}
```

#### Solution

`1 1 2 3 1`.

`val fixed = ++counter` runs once, during construction, and stores 1 in a backing field. `val computed get() = ++counter` has no backing field: the getter runs on every read, so it increments each time. Both are `val`, which means "no setter", not "constant". The same distinction decides whether `val uiState get() = _state.asStateFlow()` creates a new wrapper on every read (harmless) or `val items get() = repository.load()` hits the database on every access (not harmless).

### Problem 21: What scope functions return

What does this print?

```kotlin
fun main() {
    val a = StringBuilder("k").apply { append("t") }
    val b = "kt".also { it.uppercase() }
    val c = "kt".let { it.uppercase() }
    val d = with(StringBuilder()) { append("x"); length }
    val e = "kt".run { length * 2 }
    println("$a $b $c $d $e")
}
```

#### Solution

`kt kt KT 1 4`.

`apply` and `also` return the receiver; `let`, `run` and `with` return the lambda's result. In `b`, `uppercase()` returns a new string that is thrown away, so `b` is still `"kt"`; strings are immutable, so nothing changed. `d` is the builder's length after appending one character. Choose by what you want back: the object (`apply` for configuration, `also` for side effects) or a result (`let` for null checks and transformation, `run` for a block on a receiver).

### Problem 22: Labels in nested apply

What does this print?

```kotlin
class Node(var name: String) {
    var child: Node? = null
}

fun main() {
    val root = Node("root").apply {
        child = Node("child").apply {
            name = "$name of ${this@apply.name}"
        }
    }
    println(root.name)
    println(root.child?.name)
}
```

#### Solution

```text
root
child of child
```

Inside the inner `apply`, an unqualified `name` resolves to the innermost receiver, the child. The label `this@apply` also refers to the **innermost** lambda with that label, so it is the child again, not the root. To reach the outer receiver, name it: `this@Node` does not work either (that label belongs to code inside the class), so use an explicit label (`apply outer@{ ... this@outer.name }`) or a local variable. Nested scope functions with shared property names are a readability problem before they are a bug.

### Extensions

### Problem 23: Member versus extension

What does this print?

```kotlin
class Greeter {
    fun greet() = "member"
}

fun Greeter.greet() = "extension"
fun Greeter.greet(name: String) = "extension $name"

fun main() {
    println(Greeter().greet())
    println(Greeter().greet("Ana"))
}
```

#### Solution

`member`, then `extension Ana`.

A member with the same signature always wins, so the first extension is dead code (the IDE marks it as shadowed). The second extension has a different parameter list, so it is an overload and is called. This is why adding a member to a library class can silently change behaviour in apps that had an extension with the same signature.

### Problem 24: Extensions are resolved statically

What does this print?

```kotlin
open class Shape
class Circle : Shape()

fun Shape.name() = "shape"
fun Circle.name() = "circle"

fun printName(shape: Shape) = println(shape.name())

fun main() {
    printName(Circle())
    println(Circle().name())
    val s: Shape = Circle()
    println(s.name())
}
```

#### Solution

```text
shape
circle
shape
```

An extension compiles to a static function whose first parameter is the receiver. The compiler picks the overload from the declared type: `Shape` in `printName` and for `s`, `Circle` for the direct call. The runtime type never matters. For polymorphic behaviour use an `open` member or a sealed hierarchy with `when`.

### Problem 25: Extensions on a nullable receiver

What does this print?

```kotlin
fun String?.describe() = if (this == null) "nothing" else "text of $length"

fun main() {
    val s: String? = null
    println(s.describe())
    println(s?.describe())
    println("kt".describe())
}
```

#### Solution

```text
nothing
null
text of 2
```

An extension on `String?` can be called on `null` without a safe call, and `this` can be checked inside it; after `this == null` is false, `this` is smart-cast to `String`, so `length` compiles. With `s?.describe()`, the safe call short-circuits and the function never runs, so the result is `null`. `isNullOrEmpty()` and `orEmpty()` are built exactly this way.

### Lambdas, inline functions and returns

### Problem 26: return inside forEach

What does this print?

```kotlin
fun firstEven(xs: List<Int>): Int {
    xs.forEach {
        if (it % 2 == 0) return it
        println("skip $it")
    }
    return -1
}

fun printOdds(xs: List<Int>) {
    xs.forEach {
        if (it % 2 == 0) return@forEach
        print("$it ")
    }
    println("done")
}

fun main() {
    println(firstEven(listOf(1, 3, 4, 5)))
    printOdds(listOf(1, 2, 3, 4))
}
```

#### Solution

```text
skip 1
skip 3
4
1 3 done
```

`forEach` is `inline`, so its lambda is pasted into `firstEven` and a bare `return` returns from `firstEven` itself: a non-local return. `return@forEach` returns from the lambda only, which skips to the next element like `continue`. There is no `break` for `forEach`; use a `for` loop (where `break` and `continue` work, and since Kotlin 2.2 they also work inside inline lambdas called from the loop) or `firstOrNull`.

### Problem 27: return in a non-inline lambda

Does this compile?

```kotlin
fun runLater(block: () -> Unit) = block()
inline fun runNow(block: () -> Unit) = block()

fun main() {
    runNow { return }
    runLater { return }
}
```

#### Solution

No. `runNow { return }` compiles; `runLater { return }` fails with "'return' is prohibited here".

A non-inline lambda becomes a function object that may run later, on another thread or after `main` has returned, so returning from `main` inside it is meaningless. Inside an inline function's lambda, the code is inlined, so the return is a plain return from `main`. Use `return@runLater` to leave the lambda. The same reasoning is behind `crossinline`: an inline function that passes its lambda to another context, such as a `Runnable` or a `Handler.post`, must forbid non-local returns.

### Problem 28: finally and return values

What does this print?

```kotlin
fun value(): Int {
    try {
        return 1
    } finally {
        println("finally")
    }
}

fun tricky(): Int {
    try {
        return 1
    } finally {
        return 2
    }
}

fun main() {
    println(value())
    println(tricky())
    val x = try { 10 } finally { 20 }
    println(x)
}
```

#### Solution

```text
finally
1
2
10
```

`finally` runs before the function returns, after the return value has been computed. A `return` inside `finally` replaces the pending return value, and it would also discard a pending exception, which is why linters flag it. As an expression, `try` evaluates to the last expression of `try` (or of a `catch`); the value of `finally` is ignored.

### Collections and sequences

### Problem 29: List versus sequence

What does this print?

```kotlin
fun main() {
    val r1 = listOf(1, 2, 3)
        .map { println("map $it"); it * 2 }
        .filter { println("filter $it"); it > 2 }
        .first()
    println(r1)
    println("--")
    val r2 = sequenceOf(1, 2, 3)
        .map { println("map $it"); it * 2 }
        .filter { println("filter $it"); it > 2 }
        .first()
    println(r2)
}
```

#### Solution

```text
map 1
map 2
map 3
filter 2
filter 4
filter 6
4
--
map 1
filter 2
map 2
filter 4
4
```

The list version is horizontal: `map` processes all three elements into a new list, then `filter` processes all of that list, then `first` takes the head. The sequence version is vertical: `first` pulls one element through `map` and `filter`, and stops at the first that passes, so element 3 is never mapped. With three elements it does not matter; with a large list and an early exit, the sequence does less work and allocates no intermediate lists.

### Problem 30: A sequence runs on every terminal operation

What does this print?

```kotlin
fun main() {
    val seq = sequenceOf(1, 2, 3).map { println("map $it"); it * 10 }
    println("built")
    println(seq.first())
    println(seq.toList())
}
```

#### Solution

```text
built
map 1
10
map 1
map 2
map 3
[10, 20, 30]
```

Building a sequence pipeline runs nothing. Each terminal operation runs the pipeline from the start: `first()` maps only the first element, and `toList()` maps all three again, including the first. If the lambda is expensive or has side effects, store the result with `toList()` once. Cold flows behave the same way: each `collect` runs the producer again.

### Problem 31: Removing while iterating

What does this print?

```kotlin
fun main() {
    val names = mutableListOf("a", "b", "c")
    for (n in names) if (n == "b") names.remove(n)
    println(names)

    val more = mutableListOf("a", "b", "c")
    for (n in more) if (n == "a") more.remove(n)
    println(more)
}
```

#### Solution

`[a, c]`, then a crash with `ConcurrentModificationException`.

`ArrayList`'s iterator checks for concurrent modification in `next()`, not in `hasNext()`. Removing `"b"` (the second-to-last element) shrinks the list to two elements while the cursor is at 2, so `hasNext()` returns `false` and the loop ends without calling `next()` again: no exception, and `"c"` is never visited. Removing `"a"` leaves the cursor at 1 with size 2, so `next()` runs, detects the change and throws. "It worked in my test" is exactly how this bug ships. Use `removeAll { it == "a" }`, `removeIf`, an explicit `iterator.remove()`, or build a filtered copy.

### Generics and type erasure

### Problem 32: Checking a generic type

Does this compile?

```kotlin
fun check(x: Any) {
    if (x is List<String>) println("strings")
}
```

#### Solution

No: "cannot check for instance of erased type 'List<String>'".

At runtime, the JVM only knows that `x` is a `java.util.List`; the element type was erased. Use `x is List<*>` and check the elements (`x.all { it is String }`), or `filterIsInstance<String>()`. If the type is known statically, the check is allowed: given a `Collection<String>`, `is List<String>` compiles because only the `List` part needs checking. Inline functions with `reified` type parameters can check `is T` because the real type is substituted at each call site.

### Problem 33: An unchecked cast

What does this print?

```kotlin
fun main() {
    val numbers: Any = listOf(1, 2, 3)
    @Suppress("UNCHECKED_CAST")
    val strings = numbers as List<String>
    println("cast ok, size ${strings.size}")
    println(strings[0].length)
}
```

#### Solution

`cast ok, size 3`, then a `ClassCastException`: `Integer` cannot be cast to `String`.

The cast only checks `List`, so it succeeds. The failure comes later, where the compiler inserted a cast to `String` because the code uses an element as a `String`. In a real app that line may be in another module, far from the cast, which makes these crashes hard to trace. The usual source is deserialisation with an erased type (a Gson `List<User>` that is really a list of `LinkedTreeMap`); use a library that keeps the type argument, such as kotlinx.serialization or a `TypeToken`.

### Problem 34: Overloads that differ only in type arguments

Does this compile?

```kotlin
fun printAll(values: List<Int>) = values.forEach(::println)
fun printAll(values: List<String>) = values.forEach(::println)
```

#### Solution

No: "platform declaration clash: The following declarations have the same JVM signature (printAll(Ljava/util/List;)V)".

After erasure both functions are `printAll(List): void`. Kotlin's overload resolution could tell them apart, but the JVM cannot hold both. Rename one with `@JvmName("printAllStrings")`, or give them different names in Kotlin too. A detail worth knowing: had the return types differed (`Int` and `Double`), the JVM descriptors would differ and the pair would compile, because JVM method descriptors include the return type.

### Classes and interfaces

### Problem 35: Delegation is not inheritance

What does this print?

```kotlin
interface Logger {
    fun log(msg: String)
    fun logTwice(msg: String) {
        log(msg)
        log(msg)
    }
}

class ConsoleLogger : Logger {
    override fun log(msg: String) = println("console: $msg")
}

class PrefixLogger(inner: Logger) : Logger by inner {
    override fun log(msg: String) = println("prefix: $msg")
}

fun main() {
    val logger = PrefixLogger(ConsoleLogger())
    logger.logTwice("hi")
    logger.log("once")
}
```

#### Solution

```text
console: hi
console: hi
prefix: once
```

`Logger by inner` generates forwarding methods for every member that `PrefixLogger` does not override, including `logTwice`. The forwarded call runs on `inner`, and inside it `this` is the `ConsoleLogger`, so its `log` calls `ConsoleLogger.log`. The override in `PrefixLogger` is only reached by calls made on the `PrefixLogger` itself. Delegation is composition: unlike inheritance, the delegate never calls back into the wrapper. If `logTwice` should use the prefix, override it too.

### Problem 36: Two interfaces with the same default

Does this compile?

```kotlin
interface A { fun hello() = "A" }
interface B { fun hello() = "B" }

class C : A, B
```

#### Solution

No: "class 'C' must override 'hello' because it inherits multiple interface methods for it".

The compiler refuses to pick one. Override it and choose explicitly, with qualified `super` calls if you want either or both behaviours:

```kotlin
class C : A, B {
    override fun hello() = super<A>.hello() + super<B>.hello() // "AB"
}
```

### Numbers and strings

### Problem 37: Arithmetic and string concatenation

What does this print?

```kotlin
fun main() {
    println(Int.MAX_VALUE + 1)
    println(-7 / 2)
    println(-7 % 3)
    println((-7).mod(3))
    println(kotlin.math.abs(Int.MIN_VALUE))
    println(1 / 2 * 2.0)
    println(0.1 + 0.2 == 0.3)
    println("a" + 1 + 2)
    println('a' + 1)
}
```

#### Solution

```text
-2147483648
-3
-1
2
-2147483648
0.0
false
a12
b
```

`Int` overflow wraps silently. Integer division truncates toward zero, and `%` takes the sign of the dividend, while `mod` takes the sign of the divisor. `abs(Int.MIN_VALUE)` has no positive `Int` representation, so it returns itself. `1 / 2` is integer division (0) before the multiplication by `2.0`. Binary floating point cannot represent 0.1 exactly. `"a" + 1 + 2` is `String.plus` twice. `'a' + 1` is `Char.plus(Int)`, which returns a `Char`, unlike Java where `'a' + 1` is the `int` 98. And the reverse order, `1 + 2 + "a"`, does not compile in Kotlin, because `Int` has no `plus(String)`; in Java it prints `3a`.

### Coroutines

### Problem 38: launch next to coroutineScope

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking {
    launch { println("1") }
    coroutineScope {
        launch { println("2") }
        println("3")
    }
    println("4")
}
```

#### Solution

`3 1 2 4`, one per line.

The first `launch` is queued. `coroutineScope` runs its block immediately: it queues the second `launch` and prints `3`. Then it suspends until its child finishes, which hands the thread to the event loop. The loop runs queued coroutines in order: `1`, then `2`. The scope's only child has finished, so `coroutineScope` returns and `4` prints. `coroutineScope` waits for its own children only; it is a coincidence of FIFO order that the outer `launch` ran before it returned.

### Problem 39: Cancelling a parent with a running child

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking {
    val parent = launch {
        launch {
            try {
                delay(1_000)
                println("child done")
            } finally {
                println("child finally")
            }
        }
        delay(10)
        println("parent body done")
    }
    delay(50)
    println("cancelling")
    parent.cancelAndJoin()
    println("end")
}
```

#### Solution

```text
parent body done
cancelling
child finally
end
```

At 10 ms the parent's body finishes, but the parent job is not complete: it waits for its child, which is in `delay(1_000)`. At 50 ms, cancelling the parent cancels the child, whose `delay` throws `CancellationException`, so `finally` runs and `child done` never prints. `cancelAndJoin` returns once the whole tree has completed. This is what happens to `viewModelScope` when the ViewModel is cleared: one cancel, and every child's `finally` runs.

### Problem 40: Passing a Job to launch

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() {
    runBlocking {
        launch(Job()) {
            delay(100)
            println("orphan")
        }
        launch {
            delay(50)
            println("child")
        }
        println("body done")
    }
    println("main done")
}
```

#### Solution

```text
body done
child
main done
```

`orphan` never prints.

A `Job` in the context argument replaces the parent: the first coroutine's parent is the new `Job()`, not `runBlocking`. `runBlocking` therefore waits only for the second coroutine, returns after 50 ms, and `main` finishes. On the JVM the program exits before the orphan's timer fires; in an Android process, which stays alive, it would print later, after the screen that started it may be gone. This breaks structured concurrency: cancelling the scope does not cancel the orphan, and its failure does not reach the scope. kotlinx.coroutines 1.11 marks passing a `Job` directly to a coroutine builder as deprecated, so the compiler warns about this line. Use `scope.launch`, a `supervisorScope`, or `withContext(NonCancellable)` for the rare work that must outlive cancellation.

### Problem 41: yield and fairness

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking<Unit> {
    launch { repeat(3) { println("A$it"); yield() } }
    launch { repeat(3) { println("B$it"); yield() } }
}
```

#### Solution

`A0 B0 A1 B1 A2 B2`, one per line.

Both coroutines are queued. `A` prints `A0` and yields, which puts it at the back of the queue behind `B`; `B` prints `B0` and yields, and so on. Without the `yield()` calls, `A` would print all three values before `B` started, because a coroutine keeps the thread until it suspends. Note `runBlocking<Unit>`: with plain `runBlocking { ... }`, the last expression is a `launch`, so `main` would return a `Job` and the JVM would not recognise it as an entry point. That is its own small puzzle.

### Problem 42: Catching an async failure at await

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking {
    val result = runCatching {
        coroutineScope {
            val deferred = async {
                delay(10)
                throw IllegalStateException("boom")
            }
            try {
                deferred.await()
            } catch (e: IllegalStateException) {
                println("caught at await")
            }
            println("after await")
            "ok"
        }
    }
    println(result)
}
```

#### Solution

```text
caught at await
after await
Failure(java.lang.IllegalStateException: boom)
```

Catching the exception at `await()` does not stop it from failing the parent. When the `async` child fails, it immediately cancels its parent, the `coroutineScope`, and stores the exception. `await()` rethrows it, the `catch` prints, and the block continues with non-suspending code, so `after await` prints. But the scope is already failing: when the block finishes, `coroutineScope` rethrows the child's exception instead of returning `"ok"`. To contain one child's failure, use `supervisorScope` (then the `catch` at `await` is enough) or catch inside the `async` block.

### Problem 43: runCatching around a suspending call

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking {
    val job = launch {
        println("start")
        val result = runCatching { delay(100) }
        println("runCatching: ${result.exceptionOrNull()?.javaClass?.simpleName}")
        println("isActive=$isActive")
        delay(100)
        println("never")
    }
    delay(10)
    job.cancelAndJoin()
    println("done")
}
```

#### Solution

```text
start
runCatching: JobCancellationException
isActive=false
done
```

Cancelling at 10 ms makes `delay(100)` throw `CancellationException` (the concrete class is `JobCancellationException`). `runCatching` catches every `Throwable`, so the coroutine carries on as if the delay had failed normally. It is still cancelled, so `isActive` is `false` and the next `delay` throws immediately; that one is not caught, so `never` does not print. In real code the non-suspending work after the swallowed exception (writing a stale result to the UI, logging a false error) is the bug. Rethrow: `.onFailure { if (it is CancellationException) throw it }`, or catch specific exception types.

### Problem 44: A lazy async awaited first

What does this print?

```kotlin
import kotlinx.coroutines.*

fun main() = runBlocking {
    val a = async { println("a"); 1 }
    val b = async(start = CoroutineStart.LAZY) { println("b"); 2 }
    println("sum ${b.await() + a.await()}")
}
```

#### Solution

```text
a
b
sum 3
```

`a` is queued immediately. `b` is lazy, so nothing is queued until `b.await()` starts it, which queues it **behind** `a`. The body then suspends in `await`, and the event loop runs `a` first, then `b`. Starting a coroutine does not mean running it now; it means joining the back of the dispatcher's queue.

### Flows

### Problem 45: Operators interleave per element

What does this print?

```kotlin
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    flowOf(1, 2, 3)
        .map { println("map $it"); it * 2 }
        .filter { println("filter $it"); it > 2 }
        .take(1)
        .collect { println("got $it") }
}
```

#### Solution

```text
map 1
filter 2
map 2
filter 4
got 4
```

A flow without buffering is sequential and per element, like a sequence: each value goes through `map`, `filter`, `take` and the collector before the next value is emitted. `take(1)` stops the flow after the first value reaches it, so `3` is never emitted.

### Problem 46: take cancels the upstream

What does this print?

```kotlin
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    flow {
        try {
            emit(1)
            emit(2)
            println("never")
        } finally {
            println("upstream finally")
        }
    }.take(1).collect { println("got $it") }
    println("done")
}
```

#### Solution

```text
got 1
upstream finally
done
```

Once the collector has handled the first value, `take(1)` throws an internal `AbortFlowException` out of that same `emit(1)` call, so `emit(2)` is never reached. The producer's `finally` runs, `take` recognises its own exception and completes normally, and `collect` returns. This is why resources opened in a `flow { }` builder must be closed in `finally` (or with `onCompletion`), and why a broad `catch (e: Exception)` around `emit` breaks `take`, `first` and `collectLatest`: it swallows the abort signal, and the next `emit` then fails with an exception transparency violation.

### Problem 47: StateFlow and equal values

What does this print?

```kotlin
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

data class UiState(val count: Int)

fun main() = runBlocking {
    val state = MutableStateFlow(UiState(0))
    val job = launch { state.collect { println("ui $it") } }
    yield()
    state.value = UiState(0)
    yield()
    state.value = UiState(1)
    yield()
    job.cancel()
}
```

#### Solution

```text
ui UiState(count=0)
ui UiState(count=1)
```

The first `yield()` lets the collector start; it receives the current value and suspends. Assigning `UiState(0)` is a new object but equal to the current value, so `StateFlow` ignores it and the collector is not resumed. `UiState(1)` differs, so the collector is resumed and prints it at the next `yield()`. With data classes this conflation by `equals` removes redundant renders; with a mutable list inside the state, it hides real changes.

### Problem 48: catch and onCompletion order

What does this print?

```kotlin
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    flow {
        emit(1)
        throw IllegalStateException("x")
    }
        .onCompletion { cause -> println("completed: ${cause?.message}") }
        .catch { println("caught ${it.message}"); emit(-1) }
        .onCompletion { cause -> println("outer completed: $cause") }
        .collect { println("got $it") }
}
```

#### Solution

```text
got 1
completed: x
caught x
got -1
outer completed: null
```

`1` flows to the collector. The producer then throws. The first `onCompletion` sits upstream of `catch`, so it sees the failure as its cause but does not handle it. `catch` handles it and emits a fallback value, which reaches the collector. From the point of view of everything below `catch`, the flow completed normally, so the second `onCompletion` gets `null`. Moving an operator above or below `catch` changes what it sees; that is the whole puzzle.

### Java

The Java puzzles show only the body of `main` where the classes are trivial.

### Problem 49: The Integer cache

What does this print?

```java
Integer a = 127, b = 127;
Integer c = 128, d = 128;
int primitive = 128;
Long e = 127L, f = 127L;
System.out.println(a == b);
System.out.println(c == d);
System.out.println(c.equals(d));
System.out.println(c == primitive);
System.out.println(e == f);
System.out.println(e.equals(127));
```

#### Solution

```text
true
false
true
true
true
false
```

Autoboxing calls `Integer.valueOf`, which caches -128 to 127, so `a` and `b` are one object and `c` and `d` are two. `==` between two `Integer`s compares references. `c == primitive` unboxes `c` and compares values. `Long` has the same cache. `e.equals(127)` boxes `127` as an `Integer`, and `Long.equals` returns `false` for any non-`Long`, so a value comparison across box types fails silently. In Kotlin, `e == 127` with `e: Long` does not compile, which catches this at build time.

### Problem 50: The String pool

What does this print?

```java
String a = "hello";
String b = "hel" + "lo";
String part = "hel";
String c = part + "lo";
final String finalPart = "hel";
String d = finalPart + "lo";
String e = new String("hello");
System.out.println(a == b);
System.out.println(a == c);
System.out.println(a == d);
System.out.println(a == e);
System.out.println(a == e.intern());
System.out.println(a.equals(e));
```

#### Solution

```text
true
false
true
false
true
true
```

`"hel" + "lo"` is a compile-time constant, folded and interned. `part + "lo"` is computed at runtime because `part` is not a constant variable. `finalPart` is `final` and initialised with a constant, so it is a constant variable and `finalPart + "lo"` is folded too. `new String` always creates a new object. `intern()` returns the pooled instance. Use `equals` for strings in Java and `==` in Kotlin, which calls `equals`.

### Problem 51: Static and instance initialisation in Java

What does this print?

```java
class Parent {
    static { System.out.println("Parent static"); }
    { System.out.println("Parent instance"); }
    Parent() { System.out.println("Parent constructor"); }
}

class Child extends Parent {
    static { System.out.println("Child static"); }
    { System.out.println("Child instance"); }
    Child() { System.out.println("Child constructor"); }
}

// In main:
new Child();
System.out.println("--");
new Child();
```

#### Solution

```text
Parent static
Child static
Parent instance
Parent constructor
Child instance
Child constructor
--
Parent instance
Parent constructor
Child instance
Child constructor
```

Before the first `Child` is created, its class is initialised, and initialising a class first initialises its superclass: the static blocks run once, parent first. Each construction then runs the parent's instance initialisers and constructor body, then the child's. Instance initialiser blocks run after the `super()` call and before the rest of the constructor body. The second `new Child()` skips the static blocks.

### Problem 52: A Java override called from the constructor

What does this print?

```java
class Base {
    Base() { describe(); }
    void describe() { }
}

class Sub extends Base {
    private String name = "sub";
    private final int size = 3;
    private final Integer boxed = 3;

    @Override
    void describe() { System.out.println(name + " " + size + " " + boxed); }
}

// In main:
new Sub().describe();
```

#### Solution

```text
null 3 null
sub 3 3
```

As in Kotlin, the override runs before `Sub`'s field initialisers, so `name` and `boxed` are still `null`. But `size` prints `3`: a `final` primitive (or `String`) field initialised with a constant expression is a constant variable, and the compiler inlines its value at every use. `boxed` is `final` too, but an `Integer` is not a constant type, so it is read from the field. Kotlin does not inline `private val count = 42` this way (only `const val` is a compile-time constant), which is why Problem 2 printed `count=0`.

### Problem 53: finally and the returned value

What does this print?

```java
static int f() {
    int x = 1;
    try { return x; } finally { x = 2; }
}

static int g() {
    try { throw new RuntimeException("lost"); } finally { return 3; }
}

static StringBuilder h() {
    StringBuilder sb = new StringBuilder("a");
    try { return sb; } finally { sb.append("b"); }
}

// In main:
System.out.println(f());
System.out.println(g());
System.out.println(h());
```

#### Solution

```text
1
3
ab
```

`return x` evaluates and saves the value 1 before `finally` runs; assigning `x = 2` changes the local, not the saved value. In `g`, the `return` in `finally` discards the pending exception entirely, which is why compilers and linters warn about it. In `h`, the saved value is a reference, and `finally` mutates the object it points to, so the caller sees `ab`. Same rule, different result, because of value versus reference.

### Problem 54: Increments, compound assignment and char arithmetic

What does this print?

```java
int i = 0;
i = i++;
i = i++;
System.out.println(i);
short s = 1;
s += 70000;
System.out.println(s);
System.out.println('a' + 'b');
System.out.println("" + 'a' + 'b');
System.out.println('a' + 1);
System.out.println((char) ('a' + 1));
System.out.println(1 + 2 + "3" + 4 + 5);
```

#### Solution

```text
0
4465
195
ab
98
b
3345
```

`i = i++` saves the old value (0), increments `i`, then assigns the saved 0 back. Compound assignment includes a hidden cast, so `s += 70000` compiles and truncates 70,001 to 16 bits: 70,001 - 65,536 = 4,465 (while `s = s + 70000` would not compile). `'a' + 'b'` promotes both chars to `int`: 97 + 98. Once a `String` is on the left, `+` concatenates. `1 + 2` is evaluated first as numbers, then everything after `"3"` is concatenation.

### Problem 55: remove(int) versus remove(Object)

What does this print?

```java
List<Integer> list = new ArrayList<>(List.of(10, 20, 30));
list.remove(1);
System.out.println(list);
list.remove(Integer.valueOf(10));
System.out.println(list);

Set<Short> set = new HashSet<>();
for (short n = 0; n < 5; n++) {
    set.add(n);
    set.remove(n - 1);
}
System.out.println(set.size());
```

#### Solution

```text
[10, 30]
[30]
5
```

`remove(1)` with an `int` argument picks `remove(int index)` over `remove(Object)`, so it removes the element at index 1. Passing a boxed `Integer` picks `remove(Object)`. In the set loop, `n - 1` is an `int` expression, so it boxes to `Integer`, and `Set<Short>.remove(Object)` accepts it, finds no equal `Short`, and removes nothing. In Kotlin, `MutableList<Int>` exposes `removeAt(index)` and `remove(element)` as different names, and `Set<Short>.remove(n - 1)` does not compile, so both traps disappear; you meet them when reading or migrating Java.

### Problem 56: Arrays.asList

What does this print?

```java
int[] primitives = {1, 2, 3};
System.out.println(Arrays.asList(primitives).size());

Integer[] boxed = {1, 2, 3};
List<Integer> view = Arrays.asList(boxed);
boxed[0] = 99;
System.out.println(view);
view.set(1, 42);
System.out.println(boxed[1]);
view.add(4);
```

#### Solution

`1`, `[99, 2, 3]`, `42`, then `UnsupportedOperationException`.

`Arrays.asList(T...)` takes objects. An `int[]` is one object, so the result is a `List<int[]>` with one element. With `Integer[]`, the list is a fixed-size view backed by the array: writes go both ways, and `add` or `remove` throw. Kotlin's `intArrayOf(1, 2, 3).asList()` is also a view, and `toList()` is a copy; know which one you return.

### Problem 57: A null Integer in a ternary

What does this print?

```java
Map<String, Integer> stock = new HashMap<>();
Integer fromMap = stock.get("apple");
System.out.println(fromMap);
Integer safe = fromMap != null ? fromMap : 0;
System.out.println(safe);
boolean useMap = true;
Integer surprising = useMap ? stock.get("apple") : 0;
System.out.println(surprising);
```

#### Solution

`null`, `0`, then a `NullPointerException` on the `surprising` line.

When one branch of a conditional expression is `Integer` and the other is the primitive `int` 0, the whole expression has type `int`, so the `Integer` branch is unboxed, and unboxing `null` throws, even though the result is assigned to an `Integer`. The second line works only because `fromMap` is checked first. Kotlin's `stock["apple"] ?: 0` has none of this: the type is `Int`, and there is no hidden unboxing of a `null`.

## Recap

- Construction runs superclass first, then initialisers and `init` blocks in source order; an override called from a superclass constructor sees `null` and `0`, whatever the declared types.
- `const val` is inlined and initialises nothing; companion and `object` state initialises on first real use.
- `==` is `equals`, `===` is identity; boxed integers are cached from -128 to 127, string constants are folded and interned, arrays compare by identity, and floating-point equality depends on the static type.
- Data classes use only primary-constructor properties; `copy` is shallow; mutable keys get lost in hash sets; destructuring is positional.
- Smart casts need stable values: copy `var` properties to a local `val`; beware `?.let { } ?:` when the lambda can return `null`.
- Extensions are static and members win; a bare `return` in a lambda is legal only when the function is inline, and then it leaves the enclosing function.
- Lists are eager and horizontal, sequences and flows lazy and vertical; each terminal operation or `collect` runs the pipeline again.
- Erasure makes `is List<String>` illegal, makes generic casts unchecked, and makes `List<Int>` and `List<String>` overloads clash.
- On `runBlocking`, `launch` queues and the current coroutine runs until it suspends; a `Job` argument breaks the parent-child link; `runCatching` swallows cancellation.
- Flows: `take` aborts the upstream with an exception, `catch` sees only upstream errors, `onCompletion` sees the cause from its position, and `StateFlow` drops values equal to the current one.
