---
title: Kotlin Fundamentals & Null Safety
summary: val and var, inference, if, when and try as expressions, smart casts and when they fail, nullable types and the null-safety operators, lateinit vs lazy, Any, Unit and Nothing, equality, string templates, guard conditions, boxing on the JVM and const.
level: core
tags: [android, kotlin, null-safety, smart-casts, when, equality, boxing, lateinit, lazy]
checked: 2026-12-23
---

## Overview

Kotlin's basics look simple, and that is why interviewers use them as a filter. "What is the difference between `val` and `var`?" has a one-line answer, but the follow-ups ("is a `val` immutable?", "why does this smart cast fail?", "what does `!!` compile to?", "why is `a === b` true for 100 and false for 1000?") separate engineers who write Kotlin from engineers who understand what the compiler and the JVM do with it.

Null safety is the headline feature. Kotlin moves the billion-dollar mistake from runtime to compile time by splitting every type into a non-null and a nullable version. On Android this matters twice: `NullPointerException` was one of the most common crashes in Java codebases, and Kotlin code still calls a huge Java surface (the Android framework, older libraries) where nullability is not always declared.

This page covers the core language model you are expected to reason about without an IDE:

- `val` and `var`, inference, and the fact that `if`, `when` and `try` are expressions.
- The type hierarchy: `Any`, `Any?`, `Unit` and `Nothing`.
- Nullable types, `?.`, `?:`, `!!`, and what the compiler inserts to enforce them.
- Smart casts and the exact conditions under which they fail.
- `lateinit` vs `lazy`.
- Equality, boxing of primitives on the JVM, string templates and `const val`.
- `when`, including guard conditions (stable since Kotlin 2.2).

Java interop in depth (platform types, nullability annotations, `@JvmStatic` and friends) belongs to the Java for Android section. Classes, functions and generics have their own topics in this section.

## How it works under the hood

### `val`, `var` and what "read-only" means

`val` declares a **read-only reference**: it can be assigned once. `var` declares a mutable reference. Neither says anything about the object the reference points to.

```kotlin
val items = mutableListOf(1, 2)
items.add(3)            // fine: the reference is read-only, the list is mutable
// items = mutableListOf() // compile error: val cannot be reassigned
```

A `val` property is not even guaranteed to return the same value twice. A property with a custom getter is recomputed on every access:

```kotlin
class Clock {
    val now: Long get() = System.currentTimeMillis() // a val, but a different value each time
}
```

On the JVM, a class property compiles to a private field plus accessor methods: `val` produces a getter only, `var` a getter and a setter, and a `val` with a backing field makes that field `final`. A local `val` compiles to an ordinary local variable; the compiler simply refuses a second assignment.

| Declaration | Bytecode (class member) | Reassignable | Object immutable |
| --- | --- | --- | --- |
| `val x = 1` | `private final int x` + `getX()` | No | Depends on the type |
| `var x = 1` | `private int x` + `getX()`, `setX()` | Yes | Depends on the type |
| `val x get() = ...` | `getX()` only, no field | No | Recomputed each read |
| `const val X = 1` | `public static final int X`, inlined at call sites | No | Yes, compile-time constant |

The practical rule: prefer `val` everywhere, use `var` only for state that genuinely changes, and use immutable types (data classes with `val` properties, read-only collections from immutable sources) when you need real immutability.

### Type inference

Kotlin infers types for local variables, for property initialisers and for functions with an expression body. It does **not** infer parameter types or the return type of a block-bodied function (that is `Unit` unless declared).

```kotlin
val count = 42                 // Int
val ratio = 42 / 5.0           // Double
val name = user?.name          // String?
fun square(x: Int) = x * x     // return type inferred as Int
fun log(msg: String) { }       // block body: return type is Unit
```

Inference is local and deterministic, but it is not always what you meant. `val ids = listOf(1, 2, null)` is `List<Int?>`, and a local `val x = if (flag) 1 else "one"` is the closest common supertype, `Comparable<*> & java.io.Serializable`, which is rarely useful. Public and library APIs should declare types explicitly so that a change in the body cannot silently change the signature. Kotlin's explicit API mode (`explicitApi()` in Gradle) enforces this for libraries.

### Everything that can be an expression is one

`if`, `when` and `try` are expressions in Kotlin: they produce a value. This removes the ternary operator and most temporary `var`s.

```kotlin
val label = if (count == 0) "Empty" else "$count items"

val colour = when (status) {
    Status.Ok -> Color.Green
    Status.Warning -> Color.Yellow
    Status.Error -> Color.Red
}

val port = try { config.getValue("port").toInt() } catch (e: NumberFormatException) { 8080 }
```

Rules worth stating in an interview:

- An `if` used as an expression must have an `else`.
- A `when` used as an expression must be **exhaustive**: either an `else` branch or full coverage of an enum, a sealed type or `Boolean`. Since Kotlin 1.7, a non-exhaustive `when` **statement** on a sealed type, enum or `Boolean` is also an error.
- The value of a block is its last expression.
- In `try` as an expression, the value is the last expression of the `try` block or of the `catch` block that ran. The `finally` block never contributes a value.
- Assignments are **not** expressions in Kotlin, so `if (x = 5)` does not compile and `a = b = c` is not allowed.

### The type hierarchy: `Any`, `Unit` and `Nothing`

```mermaid
flowchart TD
  A["Any? : top of every type"] --> B["Any : top of every non-null type"]
  A --> C["String?"]
  B --> D["String"]
  C --> D
  B --> E["Int, Unit, user classes"]
  D --> F["Nothing : subtype of every type"]
  E --> F
  C --> G["Nothing? : the type of null"]
  G --> F
```

- **`Any`** is the root of all non-null types, with three members: `equals`, `hashCode` and `toString`. It maps to `java.lang.Object`. `Any?` is the true top type.
- **`Unit`** is a type with exactly one value, the object `Unit`. A function that "returns nothing" returns `Unit`. On the JVM such a function compiles to `void`; the `Unit` instance only appears where a real value is required, such as a generic `() -> Unit` lambda or `Deferred<Unit>`. Because `Unit` is a real type, generic code does not need a special `void` case the way Java's `Callable<Void>` does.
- **`Nothing`** is the bottom type: it has **no values** and is a subtype of every type. An expression of type `Nothing` never completes normally. `throw` is an expression of type `Nothing`, and so are calls to `TODO()`, `error()` and any function you declare as returning `Nothing`. The compiler uses it for flow analysis: code after a `Nothing` call is unreachable, and `x ?: return` or `x ?: throw ...` has a non-null type.
- **`Nothing?`** has exactly one value, `null`. That is why `val x = null` infers `Nothing?`, and why `null` can be assigned to any nullable type.

```kotlin
fun fail(message: String): Nothing = throw IllegalStateException(message)

val user = repository.find(id) ?: fail("User $id not found")
// user has the non-null type User here, because fail() returns Nothing
```

### Nullable types and what the compiler generates

Every Kotlin type `T` has a nullable counterpart `T?`. A value of type `T` can never hold `null`; a value of type `T?` must be checked before you use members that need a non-null receiver.

On the JVM, `String` and `String?` are both `java.lang.String`. Nullability is a compile-time property, recorded in metadata and in `@NotNull` / `@Nullable` annotations so that Java tools and the Kotlin compiler of another module can read it. To protect Kotlin code from Java callers that pass `null` anyway, the compiler inserts checks at the boundaries:

| Situation | Inserted check | Failure |
| --- | --- | --- |
| Public function with non-null parameter | `Intrinsics.checkNotNullParameter(p, "p")` at entry | `NullPointerException: Parameter specified as non-null is null` |
| Java method result assigned to a non-null Kotlin type | `Intrinsics.checkNotNullExpressionValue(...)` | `NullPointerException: ... must not be null` |
| `x!!` | `Intrinsics.checkNotNull(x)` | `NullPointerException` (since Kotlin 1.4; before it was `KotlinNullPointerException`) |
| `lateinit` read before assignment | `Intrinsics.throwUninitializedPropertyAccessException` | `UninitializedPropertyAccessException` |

The operators:

| Operator | Meaning | Compiles to |
| --- | --- | --- |
| `a?.b` | `b` if `a` is non-null, otherwise `null` | A null check and a branch |
| `a ?: b` | `a` if non-null, otherwise evaluate `b` | A null check; `b` is evaluated lazily |
| `a!!` | Assert non-null | A check that throws `NullPointerException` |
| `a as? T` | Cast or `null` | `instanceof` check, no exception |
| `a?.let { }` | Run a block only when non-null | A null check plus an inlined lambda |

Safe calls chain and short-circuit: `order?.customer?.address?.city` is `null` as soon as any link is `null`, and the rest of the chain is not evaluated. The right-hand side of `?:` is only evaluated when needed, and because `return` and `throw` are expressions, `?: return` and `?: throw` are the idiomatic early exits.

> [!NOTE]
> Platform types (shown as `String!` in the IDE) are what Kotlin sees for Java values without nullability annotations. The compiler lets you treat them as either nullable or non-null and inserts no check until you use them where a non-null type is expected (a declared type, a parameter). The Java for Android section covers them in depth with the annotation families Kotlin understands.

### Smart casts: how they work and when they fail

After a type check (`is`) or a null check, the compiler treats the variable as the narrower type, **if it can prove the value cannot change between the check and the use**. This is data-flow analysis, not a runtime feature: the bytecode still contains a `checkcast` where needed.

```kotlin
fun describe(x: Any?): String {
    if (x == null) return "null"
    // x is Any here
    if (x is String && x.isNotEmpty()) return "text of length ${x.length}" // x is String
    return when (x) {
        is Int -> "int ${x + 1}"       // x is Int in this branch
        is List<*> -> "list of ${x.size}"
        else -> x.toString()
    }
}
```

A smart cast requires a **stable** value. The compiler refuses when another piece of code could change the value between the check and the use:

| Candidate | Smart cast? | Why |
| --- | --- | --- |
| Local `val` | Yes | Assigned once |
| Local `var` not modified between check and use, not captured by a lambda that modifies it | Yes | Data flow proves it unchanged |
| Local `var` captured and modified by a lambda | No | The lambda could run concurrently or later |
| `val` property of any visibility, not `open`, without a custom getter, same module | Yes | Final field read |
| `val` property that is `open`, has a custom getter, or is delegated | No | Each read may return a different value |
| `val` property declared in **another module** | No | Its implementation could change without recompiling you |
| Mutable `var` property of a class | No | Another thread or call could reassign it |

The fix is always the same: copy the value into a local `val` (or use `?.let`), then work with the local.

```kotlin
class ProfileScreen {
    var user: User? = null

    fun render() {
        // if (user != null) show(user.name)  // error: smart cast impossible, 'user' is a mutable property
        val current = user ?: return          // read once into a stable local
        show(current.name)
    }

    private fun show(name: String) = println(name)
}
```

The K2 compiler (default since Kotlin 2.0, and the only one since 2.4 removed K1) extended smart casts in Kotlin 2.0. The cases interviewers might mention:

- A type check stored in a local `val` is remembered: `val isCat = animal is Cat; if (isCat) animal.purr()` works.
- `if (a is B || a is C)` smart casts to the closest common supertype of `B` and `C`.
- Inside the lambda of an `inline` function, the compiler knows the lambda runs in place, so smart casts on local variables survive.
- Smart casts are kept through `try`/`catch`/`finally` and increment or decrement operators where they are provably safe.

Kotlin 2.3 also made data-flow-based exhaustiveness checks for `when` stable: after `if (state is Loading) return`, a `when (state)` that covers the remaining sealed subtypes is exhaustive without `else`.

### `lateinit` vs `lazy`

Both defer initialisation. They solve different problems.

| | `lateinit var` | `val by lazy { }` |
| --- | --- | --- |
| Mutability | `var`: can be assigned, and reassigned | `val`: computed once |
| Who initialises | External code (DI, `onCreate`, test setup) | The lambda, on first access |
| Types allowed | Non-null, non-primitive types only | Any type, including nullable and primitives |
| Thread safety | None | `SYNCHRONIZED` by default; `PUBLICATION` and `NONE` available |
| Reading too early | `UninitializedPropertyAccessException` | Not possible: first read runs the initialiser |
| Check | `this::prop.isInitialized` | `lazyValue.isInitialized()` on the `Lazy` instance |
| Cost | A plain field plus a null check on read | A `Lazy` object, plus a lock in the default mode |

`lateinit` exists because frameworks create objects first and fill them later: dependency injection field injection (`@Inject lateinit var`), views bound in `onCreate`, test fixtures in `@Before`. It works by storing `null` in the field and checking for `null` on every read. That is why primitives are not allowed: an `int` field has no `null` to use as the sentinel.

`lazy` is a delegate: the property getter calls `Lazy.getValue()`, which runs the initialiser once and caches the result. The default `LazyThreadSafetyMode.SYNCHRONIZED` uses double-checked locking. On the main thread for UI-only values, `LazyThreadSafetyMode.NONE` removes the lock. The Delegation topic in this section covers the modes and how delegates compile.

### Equality: `==` and `===`

- `a == b` is **structural equality**. It compiles to a null-safe call of `equals`: conceptually `a?.equals(b) ?: (b === null)`, emitted as `Intrinsics.areEqual(a, b)` for references.
- `a === b` is **referential equality**: the same object. For primitive types at runtime, `===` is the same as `==`, and the compiler warns or errors on identity checks of value types because the result depends on boxing.
- `a != b` and `a !== b` are the negations.

Floating point has a subtle rule. When the operands are **statically typed** as `Float` or `Double` (nullable or not), `==` follows IEEE 754: `Double.NaN == Double.NaN` is `false` and `-0.0 == 0.0` is `true`. When the static type is not a floating-point type (`Any`, `Comparable<*>`, a type parameter), `equals` is used, which follows a total order: `NaN` equals itself and `-0.0` is less than `0.0`.

```kotlin
val nan = Double.NaN
println(nan == nan)                 // false: IEEE 754
val boxed: Any = Double.NaN
println(boxed == boxed)             // true: Double.equals
println(listOf(Double.NaN) == listOf(Double.NaN)) // true: List.equals uses element equals
```

### Primitive types and boxing on the JVM

Kotlin has no primitive types in the language: `Int`, `Long`, `Double`, `Boolean` and `Char` are classes. The compiler maps them to JVM primitives whenever it can and boxes them only when it must:

| Kotlin declaration | JVM representation |
| --- | --- |
| `val x: Int` | `int` |
| `val x: Int?` | `java.lang.Integer` (boxed, to hold `null`) |
| `List<Int>`, `T` where `T` is `Int` | `Integer` objects (generics are erased to objects) |
| `Array<Int>` | `Integer[]` |
| `IntArray` | `int[]` |
| `val x: Any = 1` | `Integer` |

Boxing has two consequences that interviewers like:

1. **Identity of boxed numbers.** `Integer.valueOf` caches the values -128 to 127. Two boxed `Int?` values of 100 are usually the same object; two boxed values of 1000 are two objects. `==` compares values and is always right; `===` on boxed numbers is unreliable, which is why the compiler flags it.
2. **Allocation in hot paths.** A `List<Int>` of a million elements is a million `Integer` objects plus an array of references. Use `IntArray` (or a primitive collection library) for large numeric data, and watch for nullable or generic numbers in tight loops.

```kotlin
val a: Int = 1000
val boxedA: Int? = a
val anotherBoxedA: Int? = a
println(boxedA == anotherBoxedA)  // true: compares values
println(boxedA === anotherBoxedA) // false: two Integer objects (the compiler warns about this check)
```

### `const val` and compile-time constants

`const val` marks a **compile-time constant**. It is allowed only at the top level, in an `object` or in a companion object; the type must be a primitive or `String`; and the initialiser must itself be a compile-time constant expression.

The compiler **inlines** the value at every use site, and on the JVM the declaration becomes a `public static final` field. Two consequences:

- `const` values can be used in annotations (`@Database(version = DB_VERSION)`), which accept only constants. (`when` branches do not need them: any expression works there, unlike Java's `switch`.)
- If a library changes a `const val` and a dependent module is not recompiled, the dependent module keeps the **old** value. Within one Gradle build this is handled by incremental compilation; across published binaries it is a real versioning hazard.

A plain `val` at the top level is read through a getter (or a static field access) at runtime, so changes are seen without recompiling callers. Kotlin 2.5 made improved compile-time constants stable (experimental in 2.4): more standard library calls, such as `trim()` and `uppercase()` on constant strings, and unsigned arithmetic are allowed in a constant expression.

### String templates and raw strings

`"Hello, $name"` and `"Total: ${items.sumOf { it.price }}"` are templates. The compiler builds them with a `StringBuilder`, or, for JVM target 9 and above, with an `invokedynamic` call to `StringConcatFactory`, which D8 turns back into `StringBuilder` code for Android. A template inside a loop still allocates a new string each time, so use `buildString { }` to assemble large text.

Raw strings (`"""..."""`) do not process escapes and can span lines; `trimIndent()` and `trimMargin()` remove the source indentation. Because `$` starts a template, writing JSON schemas or shell snippets used to need `${'$'}`. **Multi-dollar interpolation**, stable since Kotlin 2.2, fixes that: prefix the literal with `$$` and only `$$` starts a template, while a single `$` is literal text.

```kotlin
val title = "Order"
val schema = $$"""
    {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "title": "$$title"
    }
""".trimIndent()
// "$schema" stays literal, "$$title" is interpolated
```

### `when` in full, including guard conditions

`when` replaces `switch` and long `if`/`else if` chains. Branch conditions can be constants, comma-separated lists, ranges (`in 1..9`), type checks (`is`), or arbitrary Boolean expressions when there is no subject. The subject can be bound to a variable scoped to the `when`:

```kotlin
when (val response = api.fetch()) {
    is Response.Success -> render(response.body)
    is Response.Failure -> showError(response.code)
}
```

**Guard conditions** (preview in 2.1, stable since Kotlin 2.2) add an `if` to a branch of a `when` with a subject. The branch matches only when both the primary condition and the guard are true, and the smart cast from the primary condition is available inside the guard:

```kotlin
sealed interface UiState {
    data object Loading : UiState
    data class Content(val items: List<String>) : UiState
    data class Error(val message: String, val retryable: Boolean) : UiState
}

fun render(state: UiState): String = when (state) {
    UiState.Loading -> "Spinner"
    is UiState.Content if state.items.isEmpty() -> "Empty view"
    is UiState.Content -> "List of ${state.items.size}"
    is UiState.Error if state.retryable -> "Error with retry: ${state.message}"
    is UiState.Error -> "Fatal error: ${state.message}"
}
```

Guards keep exhaustiveness checking intact: the compiler still requires an unguarded branch (or `else`) for every subtype, so a guarded branch never makes a `when` exhaustive by itself. Guards cannot be combined with comma-separated conditions in the same branch, and `else if` is allowed as a guarded `else`.

```mermaid
flowchart TD
  S["when with subject"] --> B1{"Primary condition matches?"}
  B1 -->|"no"| N["Try next branch"]
  B1 -->|"yes"| G{"Has guard?"}
  G -->|"no"| R["Run branch"]
  G -->|"yes"| G2{"Guard true? smart cast available"}
  G2 -->|"yes"| R
  G2 -->|"no"| N
  N --> B1
```

## Code examples

### Expressions instead of temporary variables

```kotlin
// Java habit: a var assigned in branches
fun httpStatusTextOld(code: Int): String {
    var text: String
    if (code in 200..299) {
        text = "Success"
    } else if (code == 404) {
        text = "Not found"
    } else {
        text = "Error $code"
    }
    return text
}

// Kotlin: when is an expression, the result is a val, and the compiler checks every path
fun httpStatusText(code: Int): String = when (code) {
    in 200..299 -> "Success"
    404 -> "Not found"
    in 500..599 -> "Server error $code"
    else -> "Error $code"
}

// try as an expression: the value of the block that ran
fun parsePort(raw: String?): Int =
    try {
        raw?.toInt() ?: 8080
    } catch (e: NumberFormatException) {
        8080
    }
```

### Null-safety operators in a realistic flow

```kotlin
data class Address(val city: String?)
data class Customer(val name: String, val address: Address?)
data class Order(val id: String, val customer: Customer?)

fun shippingLabel(order: Order?): String {
    // Safe-call chain: null as soon as any link is null
    val city = order?.customer?.address?.city

    // Elvis with an expression of type Nothing for an early exit
    val customer = order?.customer ?: return "Order has no customer"

    // customer has the non-null type Customer from here on
    return buildString {
        append(customer.name)
        append(", ")
        append(city ?: "Unknown city")   // default value
    }
}

// let for "do something only if non-null", and the result of let is the lambda's value
fun greet(nickname: String?) {
    nickname?.let { println("Hi, $it") } ?: println("Hi, guest")
}
```

`?.let { } ?: other` is a known trap: if the lambda itself returns `null`, the elvis branch also runs. Use `if (x != null) ... else ...` when the lambda can produce `null`.

### Smart casts that work and smart casts that fail

```kotlin
open class Base { open val tag: String? = "base" }

class Screen(private val base: Base) {
    private val title: String? = "Home"   // private val, same module, no custom getter
    var subtitle: String? = null           // mutable property

    fun render() {
        if (title != null) println(title.length)        // OK: stable value

        // if (subtitle != null) println(subtitle.length) // Error: 'subtitle' is a mutable property
        subtitle?.let { println(it.length) }            // OK: 'it' is a stable local

        // if (base.tag != null) println(base.tag.length) // Error: 'tag' is open and could be overridden by a getter
        val tag = base.tag
        if (tag != null) println(tag.length)            // OK: local copy
    }
}

fun countdown() {
    var value: Int? = 3
    val action = { value = null }      // the lambda captures and modifies 'value'
    if (value != null) {
        // println(value + 1)          // Error: captured and modified in a lambda
    }
    action()
}
```

### `lateinit` and `lazy` in an Android class

```kotlin
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

@AndroidEntryPoint
class CheckoutActivity : AppCompatActivity() {

    // Set by Hilt during super.onCreate(): the framework, not the constructor, initialises it
    @Inject lateinit var analytics: Analytics

    // Computed on first access, only on the main thread, so no lock is needed
    private val priceFormatter by lazy(LazyThreadSafetyMode.NONE) {
        java.text.NumberFormat.getCurrencyInstance()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        analytics.track("checkout_opened")
        title = priceFormatter.format(19.99)
    }

    fun flushIfReady() {
        // Rarely needed; a sign that the lifecycle is unclear if you use it often
        if (this::analytics.isInitialized) analytics.flush()
    }
}

interface Analytics {
    fun track(event: String)
    fun flush()
}
```

### `Nothing` for exhaustive helpers and preconditions

```kotlin
// A function that never returns lets the compiler narrow types after the call
fun unreachable(reason: String): Nothing = throw AssertionError(reason)

fun parseDirection(raw: String): Direction = when (raw.lowercase()) {
    "n" -> Direction.North
    "s" -> Direction.South
    else -> unreachable("Unknown direction $raw") // type Nothing fits the Direction slot
}

enum class Direction { North, South }

fun loadToken(prefs: Map<String, String>): String {
    val token = prefs["token"] ?: error("Token missing") // error() returns Nothing
    check(token.isNotBlank()) { "Token is blank" }       // IllegalStateException on failure
    return token
}
```

### Equality, boxing and the Integer cache

```kotlin
fun main() {
    val small: Int? = 127
    val smallAgain: Int? = 127
    println(small === smallAgain)   // true in practice: Integer.valueOf caches -128..127

    val big: Int? = 1000
    val bigAgain: Int? = 1000
    println(big === bigAgain)       // false: two Integer objects
    println(big == bigAgain)        // true: value comparison

    val s1 = "Kotlin"
    val s2 = StringBuilder("Kot").append("lin").toString()
    println(s1 == s2)               // true: equals
    println(s1 === s2)              // false: different String objects

    // Prefer primitive arrays for large numeric data
    val boxed: List<Int> = List(1_000) { it }   // 1,000 Integer objects (minus cached ones)
    val primitive = IntArray(1_000) { it }       // one int[] allocation
    println(boxed.sum() == primitive.sum())
}
```

### Guard conditions replacing nested `if`

```kotlin
sealed interface PaymentResult {
    data class Approved(val amountMinor: Long) : PaymentResult
    data class Declined(val code: String) : PaymentResult
    data object Cancelled : PaymentResult
}

// Before Kotlin 2.2: nested if inside a branch
fun messageOld(result: PaymentResult): String = when (result) {
    is PaymentResult.Approved -> if (result.amountMinor == 0L) "Card verified" else "Paid"
    is PaymentResult.Declined -> if (result.code == "insufficient_funds") "Top up and retry" else "Declined"
    PaymentResult.Cancelled -> "Cancelled"
}

// Kotlin 2.2+: each case is a flat branch, still checked for exhaustiveness
fun message(result: PaymentResult): String = when (result) {
    is PaymentResult.Approved if result.amountMinor == 0L -> "Card verified"
    is PaymentResult.Approved -> "Paid"
    is PaymentResult.Declined if result.code == "insufficient_funds" -> "Top up and retry"
    is PaymentResult.Declined -> "Declined"
    PaymentResult.Cancelled -> "Cancelled"
}
```

### `const val` vs `val` in a companion object

```kotlin
import androidx.room.Database
import androidx.room.RoomDatabase

object DbConfig {
    const val VERSION = 7                  // inlined into every caller, usable in annotations
    val buildTime = System.currentTimeMillis() // runtime value, read through the object
}

@Database(entities = [NoteEntity::class], version = DbConfig.VERSION) // requires a const
abstract class NotesDatabase : RoomDatabase()
```

## Pitfalls and interview traps

> [!TRAP]
> **"`val` means immutable."** `val` means the reference cannot be reassigned. A `val` can point to a `MutableList`, and a `val` property with a custom getter can return a different value on every read. Real immutability needs immutable types all the way down.

> [!TRAP]
> **"`!!` is fine when I know it is not null."** It moves a compile-time guarantee to a runtime crash with a generic `NullPointerException` at that line. In review, each `!!` should be replaceable by `?: return`, `?: error("why")`, `requireNotNull(x) { "message" }` or a change of type. The message alone makes the crash report actionable.

> [!TRAP]
> **`x?.let { ... } ?: fallback` as an if/else.** If the lambda returns `null`, the fallback also runs, so both branches execute. It also hides a smart cast that a plain `if (x != null)` gives you. Use it only when the lambda returns non-null.

> [!TRAP]
> **Smart cast on a class property.** `if (user != null) user.name` fails for a `var` property, an `open` property, a property with a custom getter or a property from another module. The answer is not `!!`: read the property once into a local `val`.

> [!TRAP]
> **`lateinit` on a primitive or nullable type.** Neither compiles. `lateinit` uses `null` in the field as the "not initialised" sentinel, so the type must be a non-null reference type. For an `Int`, use `by Delegates.notNull<Int>()` or a nullable `var`.

> [!TRAP]
> **Comparing boxed numbers with `===`.** `127 === 127` on `Int?` is usually `true` and `1000 === 1000` is `false`, because of the `Integer` cache. Use `==`. The same applies to `Long`, `Short` and `Byte`, and to `Char` up to 127.

> [!TRAP]
> **NaN and `-0.0`.** `Double.NaN == Double.NaN` is `false` when statically typed as `Double`, but `true` once the values are stored as `Any` or in a list. Sorting, `distinct()` and map keys use `equals`, not IEEE comparison.

> [!WARNING]
> **Java values assigned to non-null types.** `val name: String = javaUser.getName()` compiles when `getName()` has no nullability annotation, and throws `NullPointerException` at that line in production when Java returns `null`. Keep values from unannotated Java code nullable at the boundary, or check them explicitly.

> [!WARNING]
> **`const val` across published modules.** A library's `const val` is copied into the consumer's bytecode. If you publish a new version of the library and the consumer is not recompiled (or a plug-in loads two versions), the old value is still used. Do not use `const` for values that may change between releases, such as feature flags or endpoints.

## Interview questions

### Q1. What is the difference between `val` and `var`, and is a `val` immutable?

`val` is a read-only reference: it is assigned once. `var` can be reassigned. Neither makes the object immutable.

A `val` holding a `MutableList` can still be mutated through `add`. A `val` property with a custom getter, such as `val isEmpty get() = items.isEmpty()`, can return different values on each read. On the JVM, a `val` class property with a backing field compiles to a `private final` field with only a getter; a `var` gets a setter as well.

Immutability is a property of the type: a data class with only `val` properties of immutable types, or a read-only collection that nobody else holds a mutable reference to. My default is `val` everywhere and `var` only where state really changes, because fewer reassignments mean fewer paths to reason about and more smart casts.

### Q2. Which Kotlin constructs are expressions, and why does it matter?

`if`, `when`, `try`, `throw`, `return`, `break` and `continue` are all expressions. `if`, `when` and `try` produce the value of the branch that ran; `throw`, `return`, `break` and `continue` have type `Nothing`. Assignment is **not** an expression.

This matters because it lets you write `val x = when (...) { ... }` instead of declaring a `var` and assigning in each branch. The compiler then proves that `x` is assigned on every path and, for `when` over sealed types, that every case is handled. It also makes `?: return` and `?: throw` possible, because `return` and `throw` are expressions that fit into the right-hand side of the elvis operator.

### Q3. Explain `Any`, `Unit` and `Nothing`.

`Any` is the root of all non-null types and maps to `java.lang.Object`; `Any?` is the root of every type. It declares `equals`, `hashCode` and `toString`.

`Unit` is a type with a single value, the `Unit` object. It is the return type of functions that return no useful value. On the JVM those functions compile to `void`, and `Unit` appears only where a real object is needed, such as a generic `() -> Unit` lambda. Unlike Java's `Void`, you never need a special case in generic code.

`Nothing` has no values and is a subtype of every type. It is the type of an expression that never completes normally: `throw`, `return`, `TODO()` or `error()`. The compiler uses it for flow analysis: code after it is unreachable, and `val user = find() ?: throw ...` gives `user` a non-null type. `Nothing?` has one value, `null`, which is why `null` fits every nullable type.

### Q4. How does Kotlin's null safety work at compile time and at runtime?

At compile time, every type has a non-null and a nullable form. The compiler rejects member access on a nullable value until you check it, use `?.`, `?:` or `!!`, or narrow it with a smart cast.

At runtime there is no separate nullable type: `String` and `String?` are both `java.lang.String`. The compiler records nullability in metadata and in `@NotNull`/`@Nullable` annotations, and inserts checks where untrusted values can enter Kotlin code: `Intrinsics.checkNotNullParameter` at the start of public functions (so a Java caller passing `null` fails immediately with the parameter name), `checkNotNullExpressionValue` when a Java result is assigned to a non-null type, and a null check for every `!!`.

The trade-off is a few cheap checks in public entry points. In release builds, R8 processes them with `-processkotlinnullchecks`: the AGP 9 default, `remove_message`, keeps the check but drops the message, so the parameter name appears only in debug builds; `remove` strips the checks. The value is that a null crashes at the boundary where it entered, not five calls later.

### Q5. What does this print?

```kotlin
fun title(name: String?): String? = name?.let { if (it.isBlank()) null else it.trim() }

fun main() {
    val a = title("  Kotlin ") ?: "Untitled"
    val b = title("   ")?.let { "[$it]" } ?: "Untitled"
    val c = title(null)?.length ?: -1
    println("$a|$b|$c")
}
```

It prints `Kotlin|Untitled|-1`.

`title("  Kotlin ")` trims to `"Kotlin"`. `title("   ")` returns `null` because the string is blank, so the safe call skips the second `let` and the elvis supplies `"Untitled"`. `title(null)` short-circuits at the first `?.`, so `?.length` is `null` and the elvis supplies `-1`. The pattern to name: safe-call chains stop at the first `null`, and the elvis right-hand side is evaluated only then.

### Q6. When does a smart cast fail, and how do you fix it?

A smart cast needs the compiler to prove the value cannot change between the check and the use. It fails for:

- a mutable (`var`) class property, because another thread or a called function could reassign it;
- an `open` property or one with a custom getter, because each read may compute a new value;
- a property declared in another module, because its implementation can change without recompiling you;
- a delegated property;
- a local `var` captured and modified by a lambda.

The fix is to read the value once into a local `val`, or use `?.let { }`, `?: return` or `when (val x = ...)`. With K2, more cases work: type checks stored in local vals, `||` of type checks (cast to the common supertype) and locals inside inline lambdas.

> [!SENIOR]
> I treat a smart-cast error on a property as a design signal, not a syntax annoyance. If code checks a mutable `var` and then uses it, there is a real race in multithreaded code. Reading the value once into a local fixes the race, not just the compiler error. In ViewModels, the better fix is often to expose immutable state (`StateFlow<UiState>`) and read one snapshot per render.

### Q7. `lateinit` or `lazy`: how do you choose?

`lateinit var` is for a non-null reference property that **something outside** the class sets after construction: DI field injection, `onCreate`, test setup. Reading it early throws `UninitializedPropertyAccessException`. It has no thread-safety and cannot be used with primitives or nullable types, because it uses `null` as the "not yet set" sentinel.

`val by lazy { }` is for a value the class **computes itself** on first access and never changes. The default mode is synchronised; `PUBLICATION` allows racing initialisers but publishes one result; `NONE` has no lock and suits main-thread-only values.

Rule of thumb: if you are waiting for someone to give you the value, `lateinit`. If you can compute it but want to defer the cost, `lazy`. If you find yourself calling `::x.isInitialized` often, the lifecycle is unclear and a nullable type or a constructor parameter would be more honest.

### Q8. What is the difference between `==` and `===` in Kotlin?

`==` is structural equality. It compiles to a null-safe `equals` call: `a == b` is `true` if both are `null`, or `a.equals(b)` is `true`. `===` is referential equality: both references point to the same object.

For data classes, `==` compares the primary-constructor properties; for strings it compares content. For numbers, `===` depends on boxing and the `Integer` cache, so it is not meaningful, and the compiler warns. Floating point adds a twist: `==` on values statically typed as `Double` follows IEEE 754 (`NaN != NaN`), but through `Any` or a collection it uses `Double.equals`, where `NaN` equals itself.

### Q9. What does this print, and why?

```kotlin
fun main() {
    val a: Int = 128
    val b: Int? = a
    val c: Int? = a
    val d: Int? = 127
    val e: Int? = 127
    println(b == c)
    println(b === c)
    println(d === e)
}
```

It prints `true`, `false`, `true`.

`a` is a primitive `int`. Assigning it to `Int?` boxes it with `Integer.valueOf`. That method returns cached instances for -128 to 127 and allocates new objects outside that range. `b` and `c` hold two different `Integer(128)` objects, so `==` (equals) is `true` and `===` (identity) is `false`. `d` and `e` share the cached `Integer(127)`, so `===` is `true`.

The lesson for production code: never compare boxed numbers by identity, and be aware that nullable and generic numbers allocate. The compiler reports a warning for identity checks on these types for exactly this reason.

### Q10. How are Kotlin's numeric types represented on the JVM?

Kotlin has no separate primitive types in the language, but the compiler uses JVM primitives wherever possible. A non-null `Int` local, parameter or field is an `int`. It becomes a boxed `Integer` when it is nullable (`Int?`), when it is a type argument (`List<Int>`, `T`), when it is stored as `Any`, or in `Array<Int>`. `IntArray`, `LongArray` and friends map to primitive arrays.

The practical guidance: use `IntArray` or primitive collections for large numeric data, avoid nullable numbers in hot loops, and remember that a `Map<Int, Int>` allocates a box for every key and value outside the cache. On Android, `SparseIntArray` and friends exist for small maps with `int` keys; the Java collections topic covers when they are worth it.

### Q11. What is `const val`, and how is it different from `val`?

`const val` is a compile-time constant: a primitive or `String` initialised with a constant expression, declared at the top level, in an `object` or in a companion object. The compiler inlines the value at every use site and emits a `public static final` field.

A plain `val` is read at runtime through a getter or field access. Use `const` for values needed in annotations (`@Database(version = ...)`) and for true constants such as keys and limits. Do not use it for values that might change between library versions: consumers compiled against the old version keep the old value.

### Q12. What are guard conditions in `when`?

Guard conditions, stable since Kotlin 2.2, let a branch of a `when` with a subject add an extra condition with `if`: `is Error if error.retryable -> ...`. The branch runs only when the primary condition matches and the guard is true, and smart casts from the primary condition are available in the guard and the body.

They replace nested `if` statements inside branches, which made code harder to read and could hide missing cases. Exhaustiveness is still checked: a guarded branch never covers its type alone, so you still need an unguarded branch or `else`. Guards are only allowed in a `when` with a subject, cannot be combined with a comma-separated list in the same branch, and `else if` acts as a guarded `else`.

### Q13. How does exhaustiveness checking for `when` work?

A `when` used as an expression must cover every possible value of its subject: through an `else` branch, or by covering every constant of an enum, every direct subtype of a sealed class or interface, or both `true` and `false`. Since Kotlin 1.7, the same is required for `when` **statements** over sealed types, enums and `Boolean`.

The value of this is in maintenance: add a new subtype to a sealed `UiState` and every `when` without `else` stops compiling, pointing at every place that needs to handle it. That is why I avoid `else` in `when` over sealed types in app code. Since Kotlin 2.3, data-flow-based exhaustiveness is stable, so subtypes already ruled out by an earlier `return` do not need branches.

### Q14. What are the costs of null safety and of the operators at runtime?

Very small. `?.` and `?:` compile to a null check and a branch; `!!` to a null check that throws; `?.let { }` inlines the lambda, so it is a null check plus the body. Public functions get a parameter null check, which is one static call per non-null reference parameter.

The real costs are elsewhere: boxing when you make numbers nullable, and the extra allocations of `lazy` delegates in hot objects. If profiling shows parameter checks in a tight loop (rare), they can be stripped in release with R8's `-processkotlinnullchecks remove`, at the price of losing the early failure (the AGP 9 default already drops only the message).

### Q15. What happens when Kotlin calls a Java method without nullability annotations?

Its return type is a **platform type**, shown as `String!`. The compiler lets you use it as nullable or as non-null and does not force a check. If you assign it to a non-null type, the compiler inserts a check that throws `NullPointerException` with a message naming the expression, at that line. If you keep it as a platform type and call a member, you get an ordinary `NullPointerException` there.

My practice: at boundaries with unannotated Java (older SDKs, legacy modules), declare the Kotlin variable as nullable unless the documentation guarantees non-null, and push for `@Nullable`/`@NonNull` annotations in Java code we own, since the Kotlin compiler reads the AndroidX, JSpecify and JetBrains families. The Java interop topic covers the details.

### Q16. You inherit a module with hundreds of `!!`. How do you clean it up?

I do not start with a search-and-replace, because many `!!`s hide a real modelling problem.

First, I classify them. Some guard values that are truly required, such as an argument from an intent extra: those become `requireNotNull(x) { "Missing extra ORDER_ID" }` or a validated constructor, so the crash message explains itself. Some exist because a property is nullable only for lifecycle reasons: those become `lateinit`, a constructor parameter, or a non-null value created earlier. Some are after a check the compiler could not use for a smart cast: those become a local `val`. And some are genuinely optional values where `!!` is a bug waiting to happen: those get proper `?:` handling and a UI state.

Then I stop the bleeding: a detekt rule (`UnsafeCallOnNullableType`) that fails new code, a baseline for the existing ones, and crash dashboards grouped by the `!!` lines to fix the ones users actually hit first.

> [!SENIOR]
> The senior part is prioritisation and prevention: fix by crash impact, not by count, add the lint gate so the number only goes down, and use each fix to improve the types (a non-null domain model behind a validated mapper) rather than sprinkling `?.` everywhere, which only turns crashes into silent blank screens.

### Q17. How would you model "not loaded yet", "loaded but empty" and "failed" without nulls?

Nullable types express one extra state: absent. As soon as there are more states, `null` becomes ambiguous: does `null` mean loading, empty or error? I model the states explicitly with a sealed interface:

```kotlin
sealed interface ProfileState {
    data object Loading : ProfileState
    data class Loaded(val profile: Profile) : ProfileState
    data object Empty : ProfileState
    data class Failed(val reason: String, val retryable: Boolean) : ProfileState
}
data class Profile(val name: String)
```

The UI renders with an exhaustive `when`, guard conditions handle sub-cases such as retryable errors, and adding a state breaks the build where it must be handled. I keep `null` for values that are genuinely optional, such as a middle name or an optional avatar URL.

> [!SENIOR]
> I would mention where this lives architecturally: the repository returns a result type, the ViewModel maps it into the sealed UI state and exposes a `StateFlow<ProfileState>`, and the composable is a pure function of that state. Nullability is a data-layer detail; the UI never sees an ambiguous `null`.

### Q18. What do K2's smart-cast improvements change for a large codebase?

K2, the default since Kotlin 2.0 and the only compiler since 2.4, rewrote the frontend with a single data-flow analysis. In daily code, the visible changes are smart casts that used to fail: type checks remembered through local Boolean vals, `||` of type checks narrowing to the common supertype, locals inside inline lambdas (because the compiler knows `inline` lambdas run in place), and better handling inside `try`/`catch`/`finally`. Kotlin 2.3 added stable data-flow exhaustiveness for `when`.

For a large codebase, the effect is that many `!!`s, `as` casts and local copies added only to satisfy the old compiler can be removed, and IDE inspections suggest it. The risk side is small: K2 is stricter in a few places (some previously accepted code now errors), so a migration should run the full build with warnings visible and fix new diagnostics module by module. The Modern Kotlin 2.x topic covers the migration in detail.

## Problem solving

### Problem 1: Remove `!!` from a crash-prone function

This function crashes in production with `NullPointerException` and no useful message. Rewrite it so that every failure is either handled or explained, without changing the happy-path result.

```kotlin
fun deliveryEta(order: Order?, now: Long): String {
    val minutes = (order!!.courier!!.etaMillis!! - now) / 60_000
    return "Arrives in ${minutes} min at ${order.address!!.street}"
}
data class Courier(val etaMillis: Long?)
data class OrderAddress(val street: String?)
data class Order(val courier: Courier?, val address: OrderAddress?)
```

#### Solution

First decide which nulls are **expected states** and which are **programming errors**. An order without a courier yet is a normal state (not dispatched). A missing street is bad data that should be reported, not shown.

```kotlin
sealed interface EtaText {
    data class Ready(val text: String) : EtaText
    data object NotDispatched : EtaText
    data object Unavailable : EtaText
}

fun deliveryEta(order: Order?, now: Long): EtaText {
    // A null order is a caller bug: fail fast with a message
    requireNotNull(order) { "deliveryEta called without an order" }

    // No courier or no ETA yet: an expected state, not a crash
    val eta = order.courier?.etaMillis ?: return EtaText.NotDispatched

    // Bad data: degrade gracefully, and log it so the backend can fix it
    val street = order.address?.street
    if (street.isNullOrBlank()) {
        logWarning("Order without street")
        return EtaText.Unavailable
    }

    val minutes = ((eta - now) / 60_000).coerceAtLeast(0)
    return EtaText.Ready("Arrives in $minutes min at $street")
}

fun logWarning(message: String) = println("WARN: $message")
```

What changed:

- `requireNotNull` keeps the fail-fast behaviour for a true contract violation, but with a message.
- `?: return` turns an expected missing value into a state the UI can render.
- `isNullOrBlank()` has a Kotlin contract (`returns(false) implies (this@isNullOrBlank != null)`), so `street` is smart cast to `String` afterwards.
- `coerceAtLeast(0)` fixes a hidden bug: a late courier produced negative minutes.

Complexity is unchanged (constant time). The trade-off is a wider return type; that is the point, because the UI now has to handle every state, and the compiler checks it with an exhaustive `when`.

### Problem 2: A thread-safe "set once" property

Implement a property delegate `setOnce<T>()` that behaves like `lateinit` but (a) works for any type including `Int` and nullable types, (b) throws a clear error if read before it is set, and (c) throws if set twice. It must be safe when set and read from different threads.

#### Solution

```kotlin
import java.util.concurrent.atomic.AtomicReference
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

private object Unset // sentinel that can never be a user value, so T may be nullable

class SetOnce<T> : ReadWriteProperty<Any?, T> {
    private val ref = AtomicReference<Any?>(Unset)

    @Suppress("UNCHECKED_CAST")
    override fun getValue(thisRef: Any?, property: KProperty<*>): T {
        val current = ref.get()
        check(current !== Unset) { "Property '${property.name}' read before it was set" }
        return current as T
    }

    override fun setValue(thisRef: Any?, property: KProperty<*>, value: T) {
        // compareAndSet makes "check then set" atomic: only one writer can win
        check(ref.compareAndSet(Unset, value)) { "Property '${property.name}' was already set" }
    }
}

fun <T> setOnce(): ReadWriteProperty<Any?, T> = SetOnce()

class Session {
    var userId: Long by setOnce()        // a primitive type, impossible with lateinit
    var referrer: String? by setOnce()   // a nullable type, also impossible with lateinit
}

fun main() {
    val session = Session()
    session.userId = 42L
    session.referrer = null
    println(session.userId)              // 42
    println(session.referrer)            // null
    // session.userId = 7L               // IllegalStateException: already set
}
```

Why it works:

- A private sentinel object replaces `null` as "not set", so `null` is a legal value and the type parameter can be nullable or a primitive (boxed inside the `AtomicReference`).
- `AtomicReference` gives visibility across threads (its field is volatile) and `compareAndSet` makes the "set only if unset" step atomic without a lock.
- Reads and writes are O(1). The cost compared to `lateinit` is one delegate object per property and boxing for primitives, which is fine for configuration-like values but not for a hot field.

### Problem 3: Normalise an untyped payload with `when`

A push message arrives as `Map<String, Any?>`. Write `parsePush` that returns a sealed `PushEvent`: `OrderUpdate(orderId, status)` when `type == "order"` and both fields are present strings, `Chat(threadId, unread)` when `type == "chat"` and `unread` is a non-negative number, and `Unknown(reason)` otherwise. Do not use `!!` or unchecked casts.

#### Solution

```kotlin
sealed interface PushEvent {
    data class OrderUpdate(val orderId: String, val status: String) : PushEvent
    data class Chat(val threadId: String, val unread: Int) : PushEvent
    data class Unknown(val reason: String) : PushEvent
}

fun parsePush(data: Map<String, Any?>): PushEvent {
    val type = data["type"] as? String ?: return PushEvent.Unknown("missing type")

    return when (type) {
        "order" -> {
            val id = data["orderId"] as? String
            val status = data["status"] as? String
            if (id != null && status != null) PushEvent.OrderUpdate(id, status)
            else PushEvent.Unknown("order without id or status")
        }
        "chat" -> {
            val thread = data["threadId"] as? String ?: return PushEvent.Unknown("chat without thread")
            when (val unread = data["unread"]) {
                is Number if unread.toInt() >= 0 -> PushEvent.Chat(thread, unread.toInt())
                is String if unread.toIntOrNull()?.let { it >= 0 } == true ->
                    PushEvent.Chat(thread, unread.toInt())
                else -> PushEvent.Unknown("chat with invalid unread count")
            }
        }
        else -> PushEvent.Unknown("unsupported type $type")
    }
}
```

Points to explain:

- `as?` is a safe cast: it returns `null` instead of throwing `ClassCastException`, and combined with `?: return` it gives early exits without `!!`.
- `when (val unread = ...)` binds the subject, and the guard conditions narrow it further while keeping each case on one line. FCM data payloads arrive as strings, so accepting both numbers and numeric strings is a realistic defensive choice.
- Every path returns a typed event, so callers handle `Unknown` explicitly (log it, ignore it) instead of crashing on a malformed push.

Time is O(1) per field lookup on a `HashMap`. In a real app I would use kotlinx.serialization with a polymorphic sealed class for structured payloads; manual parsing like this fits small, loosely typed sources such as FCM data messages.

## Recap

- `val` is a read-only reference, not an immutable object; a `val` with a custom getter can change on every read.
- `if`, `when` and `try` are expressions; `throw` and `return` have type `Nothing`, which enables `?: return` and `?: throw`.
- `Any` maps to `Object`, `Unit` is a single-value type compiled to `void` where possible, `Nothing` has no values and marks code that never returns.
- Nullability is compile-time; the compiler inserts `Intrinsics` checks at public parameters, at Java-to-Kotlin assignments and for `!!`.
- Smart casts need stable values: they fail on `var`, `open`, custom-getter, delegated and cross-module properties. Copy into a local `val`.
- `lateinit` is for externally set non-null references; `lazy` for self-computed values, synchronised by default.
- `==` is null-safe `equals`, `===` is identity; boxed numbers are cached only from -128 to 127, and floating-point `==` differs from `equals` for `NaN` and `-0.0`.
- `Int?`, generics and `Array<Int>` box; `IntArray` and non-null `Int` do not.
- `const val` is inlined into callers and usable in annotations; changing it needs consumers to recompile.
- Guard conditions (`is X if cond ->`) and multi-dollar interpolation are stable since Kotlin 2.2; data-flow exhaustiveness since 2.3.
