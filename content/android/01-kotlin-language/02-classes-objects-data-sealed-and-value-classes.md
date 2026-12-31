---
title: Classes, Objects, Data, Sealed & Value Classes
summary: Constructors and initialisation order, final by default, abstract classes vs interfaces, object and companion objects, data classes and their generated members, sealed classes vs sealed interfaces vs enums, value classes and their boxing rules, visibility, and nested vs inner classes.
level: core
tags: [android, kotlin, classes, data-class, sealed, value-class, enum, companion-object, visibility]
checked: 2026-12-23
---

## Overview

An interviewer writes five lines and asks what the last one prints.

```kotlin
data class Photo(val id: Long, var caption: String)

val photo = Photo(7, "")
val selected = hashSetOf(photo)
photo.caption = "Beach"
println(photo in selected)
```

"`true`, it is the same object." It prints `false`. The word `data` generated a `hashCode` from both properties. The set filed the photo under the old hash, and now looks for it under the new one. In a gallery app, this is the photo that you tick, give a caption, and then cannot untick.

Kotlin gives you more kinds of class than Java did, and each one encodes a design decision: `data class` for values compared by content, `sealed` for a closed set of alternatives, `enum` for a fixed set of instances, `object` for a single instance, `value class` for a type-safe wrapper with no allocation. Choosing the right one is most of domain modelling in an Android app: UI state, events, API results, IDs, money.

Interviewers ask about classes for three reasons:

- **Generated code.** What does `data` not generate? Why is `copy` shallow? When is a value class boxed? Where does a companion object live in bytecode?
- **Correctness traps.** Initialisation order with open members, `toString` leaking secrets, persisting enum ordinals.
- **Modelling.** Sealed interface or enum? Abstract class or interface? Why are classes final by default? A senior candidate is expected to defend a choice with trade-offs.

Functions and lambdas, extensions, generics and delegation have their own topics in this section. The Java interop annotations (`@JvmStatic`, `@JvmField`, `@JvmOverloads`) belong to the Java for Android section and only appear here where they explain the bytecode.

## How it works under the hood

### Constructors and initialisation order

A Kotlin class has at most one **primary constructor**, declared in the header, and any number of **secondary constructors**. Primary constructor parameters marked `val` or `var` become properties.

```kotlin
class Account(
    val id: String,                 // property
    initialBalance: Long,           // plain parameter, visible only in initialisers
) {
    var balance: Long = initialBalance   // property initialiser
        private set

    init {                          // runs as part of the primary constructor
        require(id.isNotBlank()) { "id must not be blank" }
    }

    constructor(id: String) : this(id, 0L) {   // must delegate to the primary constructor
        println("secondary constructor body runs last")
    }
}
```

The order is fixed, and it is the basis of several interview puzzles:

```mermaid
sequenceDiagram
  participant Caller
  participant Sub as Subclass
  participant Base as Superclass
  Caller->>Sub: secondary constructor called
  Sub->>Sub: delegate to primary constructor
  Sub->>Base: superclass constructor runs first
  Base->>Base: superclass initialisers and init blocks in source order
  Base-->>Sub: return
  Sub->>Sub: assign constructor properties
  Sub->>Sub: property initialisers and init blocks in source order
  Sub->>Sub: secondary constructor body
  Sub-->>Caller: object ready
```

1. Arguments are evaluated and the secondary constructor delegates to the primary one (if any).
2. The **superclass** constructor runs completely, including its own initialisers.
3. The class's primary constructor properties are assigned.
4. Property initialisers and `init` blocks run **in the order they appear in the source**, interleaved.
5. The secondary constructor body runs.

Two consequences:

- An initialiser that reads a property declared **below** it sees the default value (`null`, `0`, `false`), even for a non-null type. The compiler catches the obvious direct cases but not reads through functions.
- If a superclass constructor calls an **open** function that a subclass overrides, the override runs before the subclass's properties are assigned. It can see `null` in a non-null property and crash with a `NullPointerException` that "cannot happen". The IDE warns about "calling non-final function in constructor" for this reason.

### Final by default, and `open`

Classes and members are **final by default**. You must write `open` to allow subclassing or overriding, and `override` to override (an `override` is itself open unless marked `final override`).

The reason is the fragile base class problem: in Java, every public non-final method is an extension point, and changing its implementation can break subclasses you have never seen. Kotlin makes inheritance a deliberate decision. It also helps performance and analysis: final members are statically resolvable, and smart casts work on final properties.

The friction point on Android is frameworks that subclass or proxy your classes at runtime (Mockito's older inline-less mocking, Spring, some ORMs). The answers are mockito-inline (the default mock maker since Mockito 5), MockK, interfaces for test seams, or the `all-open` compiler plugin for framework-annotated classes.

### Abstract classes vs interfaces

| | Abstract class | Interface |
| --- | --- | --- |
| State (backing fields) | Yes | No: properties are abstract or computed |
| Constructor | Yes | No |
| Multiple inheritance | No, one superclass | Yes, many interfaces |
| Default implementations | Yes | Yes, for functions and property getters |
| Visibility of members | Any | Public, or `private` for helper bodies |
| Typical use | Shared state and template methods | Capabilities and contracts, test seams |

Interfaces can declare properties, but without backing fields: `val name: String` is abstract, or `val displayName: String get() = name.uppercase()` is computed. If two interfaces provide the same default method, the implementing class must override it and can call `super<A>.method()`.

On the JVM, interface default methods used to compile into a static `DefaultImpls` nested class, because Kotlin targeted Java 6. Since Kotlin 2.2, the stable `-jvm-default` option defaults to `enable`: interface functions with bodies become real JVM default methods, and compatibility bridges plus `DefaultImpls` are still generated for binary compatibility. `no-compatibility` drops the bridges for new code. This matters to Java callers and to library authors who care about binary compatibility.

### `object`: singletons and anonymous objects

An `object` declaration is a class with exactly one instance.

```kotlin
object Clock {
    fun now(): Long = System.currentTimeMillis()
}
```

On the JVM, it compiles to a final class with a private constructor and a `public static final INSTANCE` field created in the class's static initialiser. JVM class initialisation is lazy (it happens on first use) and guaranteed by the JVM to be thread-safe, so an `object` is a lazily created, thread-safe singleton with no locking code in your source.

An **object expression** (`object : TextWatcher { ... }`) creates an anonymous class, and a **new instance every time the expression is evaluated**. It can implement several interfaces, and it captures the enclosing instance if it uses its members, which is how Android listeners leak an `Activity`.

`data object` (stable since Kotlin 1.9) gives an object a readable `toString()` (its name instead of `Loading@1a2b3c`) and consistent `equals`/`hashCode`. It is the right form for stateless members of a sealed hierarchy, such as `data object Loading : UiState`.

### Companion objects

Kotlin has no `static` keyword. Members that belong to the class rather than an instance go in a **companion object**:

```kotlin
class User private constructor(val id: String) {
    companion object {
        const val MAX_NAME = 50                       // static final field on User
        fun create(id: String): User = User(id)       // factory with access to the private constructor
    }
}
```

In bytecode, the companion is a nested class `User.Companion`, and `User` has a static field `Companion` holding its single instance, created when `User` is initialised. Calls such as `User.create("a")` compile to `User.Companion.create("a")`: an instance method on the companion. `const val` and `@JvmField` properties become real static fields on the outer class, and `@JvmStatic` adds a static method to the outer class for Java callers.

A companion is a real object, so it can implement interfaces and have extension functions:

```kotlin
interface Factory<T> { fun fromJson(json: String): T }

class Product(val name: String) {
    companion object : Factory<Product> {
        override fun fromJson(json: String) = Product(json.trim())
    }
}

fun <T> parse(json: String, factory: Factory<T>): T = factory.fromJson(json)
val product = parse("lamp", Product) // the companion is passed by the class name
```

### Data classes: what the compiler generates

Marking a class `data` generates members from the properties declared in the **primary constructor**:

| Generated | Based on | Notes |
| --- | --- | --- |
| `equals()` / `hashCode()` | Primary constructor properties | Body properties are ignored |
| `toString()` | Primary constructor properties | `User(id=1, name=Ana)`, including sensitive fields |
| `componentN()` | Each property, in declaration order | Enables positional destructuring |
| `copy()` | All primary constructor properties, with defaults | Shallow copy |

Rules and details:

- The primary constructor needs at least one parameter, and every parameter must be `val` or `var`.
- A data class cannot be `abstract`, `open`, `sealed` or `inner`. It can extend an open class and implement interfaces.
- If you write `equals`, `hashCode` or `toString` yourself (or a superclass makes them `final`), the compiler does not generate that member. You cannot write your own `componentN` or `copy`.
- `hashCode()` is recomputed on every call, not cached. A deep data class used as a map key pays for the whole tree on each lookup.
- Array properties are compared by reference in the generated `equals`, because arrays do not override `equals`. The IDE warns; override `equals` and `hashCode` with `contentEquals` and `contentHashCode`, or use a `List`.

`copy()` is a call to the constructor with the current values as defaults, so it is a **shallow** copy: a `List` or a mutable object inside is shared between the original and the copy. With immutable property types this is exactly what you want (cheap structural sharing). With mutable ones it is a bug factory.

`copy()` also bypasses factory functions. If the constructor is `private` to enforce invariants, the generated `copy` was historically still public, so anyone could build an invalid instance. Since Kotlin 2.0.20 the compiler warns about this (still a warning in 2.5, announced to become an error), and the language is moving, in phases, to give `copy` the same visibility as the primary constructor. `@ConsistentCopyVisibility` (or the `-Xconsistent-data-class-copy-visibility` option for a module) opts in now; `@ExposedCopyVisibility` keeps the old binary behaviour during migration.

### Destructuring and its positional trap

`val (id, name) = user` calls `user.component1()` and `user.component2()`. It is **positional**: the names you choose do not matter. If someone reorders the constructor parameters, every destructuring site silently swaps values when the types match.

Kotlin 2.3.20 introduced name-based destructuring (KEEP-0438) as an experiment, and Kotlin 2.5 made it stable: the explicit form `(val name, val email) = user` matches properties by name and needs no flag. The short form `val (name, email) = user` is still positional. Two further modes of the `-Xname-based-destructuring` compiler option are not part of that stable default: `name-mismatch` warns where a short-form declaration's names do not match the data class's property names, and `complete` switches the short form to name-based matching. Keep the short form for small, stable shapes (`Pair`, map entries, two-field results) and use property access or the name-based form for domain models.

### Sealed classes, sealed interfaces and enums

A **sealed** type has a closed set of direct subtypes known at compile time. All direct subclasses must be declared in the **same module and the same package**. That is what makes `when` over a sealed type exhaustive without `else`.

```mermaid
flowchart TD
  S["sealed interface UiState"] --> L["data object Loading"]
  S --> C["data class Content"]
  S --> E["sealed interface Error"]
  E --> N["data object Offline"]
  E --> H["data class Http"]
  X["enum class Severity"] -.->|"can implement"| S2["sealed interface Labelled"]
```

| | `enum class` | `sealed class` | `sealed interface` |
| --- | --- | --- | --- |
| Instances | Exactly one per constant | Any number per subclass | Any number per implementation |
| State per case | Same properties for all constants | Different properties per subclass | Different properties per implementation |
| Supertypes of the cases | Only the enum (plus interfaces) | Must extend the sealed class | Can also extend another class |
| A type in several hierarchies | No | No (single inheritance) | Yes |
| Built-ins | `entries`, `valueOf`, `ordinal`, `name`, `EnumSet`, `EnumMap` | Nothing extra | Nothing extra |
| Exhaustive `when` | Yes | Yes | Yes |

When to choose which:

- **Enum** when the set of values is fixed and every value has the same shape (the same properties, set once per constant): sort order, payment method types, log levels. Enums are serialisable by name, iterable with `entries`, and efficient in `EnumSet`/`EnumMap`.
- **Sealed interface** for alternatives that carry different data: UI state, results, navigation events, domain errors. Prefer it over a sealed class unless the cases genuinely share state or constructor logic, because a sealed interface lets a case also extend another class and lets one class belong to several sealed hierarchies (an `Offline` error can be both a `NetworkError` and a `RetryableError`).
- **Sealed class** when the cases share fields or behaviour that belongs in a common constructor.

A sealed class is abstract, and its constructors are `protected` by default (or `private`). A subclass of a sealed class can be `open`; only the **direct** subclasses are restricted.

The same-module rule is a design constraint in a modularised app: a feature module cannot add a case to a sealed type declared in a core module. That is a feature when you want exhaustiveness (the core owns the full set) and a limitation when you want extension (then use a plain interface and accept an `else` branch).

### Enum details that interviews probe

- `entries` (stable since Kotlin 1.9) returns an immutable `EnumEntries<E>` list that is created once; `values()` allocates a new array on every call. Generic code uses `enumEntries<T>()`.
- `ordinal` is the declaration position. Persisting it (in a database, a `Bundle`, an analytics event) breaks the moment someone inserts or reorders a constant. Persist `name` or an explicit stable code property instead.
- Constants can have bodies that override abstract members, which compiles each such constant into an anonymous subclass.
- Enums can implement interfaces but cannot extend classes (they already extend `java.lang.Enum`).
- R8 can unbox simple enums to `int` constants in release builds when it can prove that no reflection or `name`-dependent behaviour requires the objects, which removes most of the historic "avoid enums on Android" concern.

### Value classes

A **value class** wraps exactly one value and, where possible, is represented at runtime by that value alone: no wrapper object.

```kotlin
@JvmInline
value class UserId(val raw: String)

@JvmInline
value class Cents(val amount: Long) {
    init { require(amount >= 0) { "negative amount" } }
    operator fun plus(other: Cents) = Cents(amount + other.amount)
}
```

You get a distinct type at compile time (a `UserId` cannot be passed where an `OrderId` is expected) with the runtime cost of a `String` or a `long`. `@JvmInline` is required on the JVM, because Kotlin reserves plain `value class` without it for future multi-field value classes with Valhalla.

Rules: exactly one `val` property in the primary constructor; `init` blocks, functions and properties without backing fields are allowed; it may implement interfaces but not extend classes, and it is final; it has no identity, so `===` is forbidden.

**When it is boxed.** The compiler uses the underlying value when it statically knows the value-class type, and allocates a box (an instance of the value class) when the value is used as another type:

```mermaid
flowchart TD
  V["Value of a value class"] --> Q1{"Used as its own non-null type?"}
  Q1 -->|"yes"| U["Unboxed: underlying value"]
  Q1 -->|"no"| Q2{"Nullable with a non-null reference underlying type?"}
  Q2 -->|"yes"| U2["Unboxed: nullable underlying reference"]
  Q2 -->|"no"| B["Boxed: as a generic type argument, Any, an interface, or nullable over a primitive"]
```

| Usage | Representation of `Cents` (wraps `Long`) | Representation of `UserId` (wraps `String`) |
| --- | --- | --- |
| `val c: Cents` | `long` | `String` |
| `val c: Cents?` | Boxed `Cents` | `String?`, unboxed |
| `List<Cents>`, `T` | Boxed `Cents` | Boxed `UserId` |
| As an interface it implements, or as `Any` | Boxed | Boxed |

**Name mangling.** Because `fun charge(c: Cents)` and `fun charge(c: Long)` would have the same JVM signature, functions that take value classes get mangled names such as `charge-8B2y2gM`. Java cannot call them by their Kotlin names. `@JvmName` sets an explicit name, and the experimental `@JvmExposeBoxed` (Kotlin 2.2) generates Java-callable boxed variants and a constructor.

Production example: Jetpack Compose makes heavy use of value classes. `Dp` wraps a `Float`, `Color` wraps a `ULong`, and `Offset` and `Size` pack two floats into one `Long`. Compose uses sentinel values such as `Dp.Unspecified` and `Color.Unspecified` instead of `Dp?` and `Color?`, because a nullable value class over a primitive would be boxed on every use.

### Visibility

| Modifier | Top-level declaration | Class member | JVM bytecode |
| --- | --- | --- | --- |
| `public` (default) | Everywhere | Everywhere | `public` |
| `internal` | Same module | Same module | `public`, member names mangled with the module name |
| `protected` | Not allowed | The class and its subclasses (not the package) | `protected` |
| `private` | Same file | Same class (not the outer class) | `private`, plus synthetic accessors when another class must reach it |

Points interviewers check:

- Kotlin's `protected` does **not** include the package, unlike Java.
- An outer class cannot see the `private` members of its nested class in Kotlin, unlike Java.
- `internal` is the main tool for module boundaries in a modularised Android app: implementation classes are `internal`, and only the API is public. On the JVM, `internal` members are public in bytecode with mangled names (`doWork$feature_checkout_release`), so Java code in another module can still technically reach them; it is a compile-time boundary, not a security one. Test source sets in the same module can see `internal` declarations.
- Kotlin forbids exposing a less visible type through a more visible API ("exposes its internal return type"), which keeps module boundaries honest.

### Nested, inner and local classes

```kotlin
class Outer(private val name: String) {
    class Nested { fun hello() = "no access to Outer" }          // like Java static nested
    inner class Inner { fun hello() = "inner sees $name" }        // holds a reference to Outer
}

val nested = Outer.Nested()
val inner = Outer("x").Inner()   // needs an Outer instance
```

A **nested** class (the default) has no reference to the outer instance. An **inner** class carries a hidden `this@Outer` field. This is the opposite of Java, where a nested class is inner unless you write `static`, and it removes one classic Android leak by default: a `Handler` or callback declared as a nested class cannot accidentally keep an `Activity` alive. An `inner` class, an anonymous object and a lambda that uses outer members all do.

### Properties, backing fields and explicit backing fields

A property is a getter (and setter) with an optional backing field, accessed in accessors as `field`. A property without a backing field (`val isEmpty get() = size == 0`) stores nothing.

The classic Android pattern for exposing read-only state is a private mutable property plus a public read-only view:

```kotlin
private val _state = MutableStateFlow(0)
val state: StateFlow<Int> = _state.asStateFlow()
```

Explicit backing fields, stable since Kotlin 2.4, let one property have a public type and a private field of a more specific type, so the second declaration disappears:

```kotlin
class CounterViewModel {
    val state: StateFlow<Int>
        field = MutableStateFlow(0)   // callers see StateFlow, the class sees MutableStateFlow

    fun increment() {
        state.value += 1              // inside the class, the field's type is used
    }
}
```

The Modern Kotlin 2.x topic covers the feature and its rules.

## Code examples

### Initialisation order, including the open-call trap

```kotlin
open class BaseScreen {
    init {
        println("BaseScreen init")
        println("title length = ${titleLength()}") // calls an open function during construction
    }
    open fun titleLength(): Int = 0
}

class ProductScreen(private val title: String) : BaseScreen() {
    private val upper = title.uppercase().also { println("ProductScreen initialiser") }

    init { println("ProductScreen init, upper = $upper") }

    // Runs from BaseScreen's init, before 'title' is assigned: 'title' is still null here
    override fun titleLength(): Int = title.length
}

fun main() {
    ProductScreen("Lamp")
    // BaseScreen init
    // then a NullPointerException inside titleLength(): 'title' is a non-null String
    // that has not been assigned yet, because the superclass constructor runs first.
}
```

The fix is design, not syntax: do not call open members from constructors or `init` blocks. Pass the needed values to the superclass constructor, or move the work to a lifecycle method that runs after construction (`onCreate`, `onViewCreated`).

### Data class generated members and shallow `copy`

```kotlin
data class Cart(val id: String, val items: MutableList<String>) {
    var note: String = ""          // declared in the body: ignored by equals, hashCode, toString, copy
}

fun main() {
    val a = Cart("c1", mutableListOf("lamp"))
    a.note = "gift"

    val b = a.copy()               // shallow: b.items is the same list object as a.items
    b.items += "chair"

    println(a.items)               // [lamp, chair]: the original changed too
    println(a == b)                // true: equal by (id, items); note is not compared
    println(b.note)                // "": body properties are not copied

    val (id, items) = a            // component1(), component2()
    println("$id has ${items.size} items")
}
```

The fix is immutable property types: `val items: List<String>` and `copy(items = items + "chair")`. Each copy then shares unchanged structure safely, and Compose and `StateFlow` can rely on equality to skip work.

### A data class that does not leak secrets in logs

```kotlin
@JvmInline
value class Secret(private val value: String) {
    fun reveal(): String = value
    override fun toString(): String = "Secret(****)"   // value classes may override toString
}

data class Credentials(val username: String, val password: Secret)

fun main() {
    val creds = Credentials("ana", Secret("hunter2"))
    println(creds)   // Credentials(username=ana, password=Secret(****))
}
```

Generated `toString()` prints every constructor property, so a data class holding tokens or personal data ends up in Logcat, crash reports and analytics breadcrumbs. Wrapping sensitive values in a type with a redacting `toString` fixes it at the type level instead of relying on every log call.

### Sealed interface hierarchy with a reducer

```kotlin
sealed interface SearchState {
    data object Idle : SearchState
    data class Loading(val query: String) : SearchState
    data class Results(val query: String, val items: List<String>) : SearchState
    sealed interface Failure : SearchState {
        data object Offline : Failure
        data class Http(val code: Int) : Failure
    }
}

sealed interface SearchEvent {
    data class QueryChanged(val query: String) : SearchEvent
    data class Loaded(val query: String, val items: List<String>) : SearchEvent
    data class Failed(val query: String, val code: Int?) : SearchEvent
}

fun reduce(state: SearchState, event: SearchEvent): SearchState = when (event) {
    is SearchEvent.QueryChanged if event.query.isBlank() -> SearchState.Idle
    is SearchEvent.QueryChanged -> SearchState.Loading(event.query)
    is SearchEvent.Loaded ->
        if (state is SearchState.Loading && state.query == event.query) {
            SearchState.Results(event.query, event.items)
        } else state                               // answer to an older query: ignore
    is SearchEvent.Failed -> when {
        state !is SearchState.Loading || state.query != event.query -> state // stale failure: ignore
        event.code == null -> SearchState.Failure.Offline
        else -> SearchState.Failure.Http(event.code)
    }
}

fun title(state: SearchState): String = when (state) {
    SearchState.Idle -> "Search"
    is SearchState.Loading -> "Searching ${state.query}"
    is SearchState.Results -> "${state.items.size} results"
    SearchState.Failure.Offline -> "You are offline"
    is SearchState.Failure.Http -> "Error ${state.code}"
}   // no else: adding a new state breaks the build here
```

The nested `sealed interface Failure` lets callers handle all failures together (`is SearchState.Failure ->`) or each one separately, and both forms remain exhaustive.

### Enums with behaviour, `entries` and stable persistence

```kotlin
enum class Plan(val code: String, val monthlyCents: Long) {
    Free("free", 0),
    Plus("plus", 499),
    Pro("pro", 1299);

    val isPaid: Boolean get() = monthlyCents > 0

    companion object {
        // entries is created once; values() would allocate a new array per call
        private val byCode = entries.associateBy { it.code }
        fun fromCode(code: String): Plan = byCode[code] ?: Free
    }
}

fun main() {
    println(Plan.entries.filter { it.isPaid })   // [Plus, Pro]
    // Persist Plan.Pro.code ("pro"), never Plan.Pro.ordinal (2), which changes if constants move
    println(Plan.fromCode("pro"))
}
```

### Value classes for type-safe IDs and money

```kotlin
@JvmInline value class OrderId(val raw: String)
@JvmInline value class CustomerId(val raw: String)

@JvmInline
value class Money(val minorUnits: Long) : Comparable<Money> {
    operator fun plus(other: Money) = Money(Math.addExact(minorUnits, other.minorUnits))
    override fun compareTo(other: Money) = minorUnits.compareTo(other.minorUnits)
    companion object { val Zero = Money(0) }
}

class OrderRepository {
    // Swapping the two IDs is now a compile error, not a production bug
    fun assign(order: OrderId, customer: CustomerId) { /* ... */ }
}

fun total(prices: List<Money>): Money =
    prices.fold(Money.Zero) { acc, price -> acc + price }
    // List<Money> stores boxed Money objects, and fold's generic accumulator is boxed too;
    // in a hot path, sum the Long values directly instead

fun main() {
    OrderRepository().assign(OrderId("o-1"), CustomerId("c-9"))
    // OrderRepository().assign(CustomerId("c-9"), OrderId("o-1"))  // does not compile
    println(total(listOf(Money(250), Money(199))))                   // Money(minorUnits=449)
}
```

### Companion factory with a private constructor and consistent `copy`

```kotlin
@ConsistentCopyVisibility   // copy() gets the constructor's (private) visibility
data class Email private constructor(val value: String) {
    companion object {
        private val pattern = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")

        fun parse(raw: String): Email? =
            raw.trim().lowercase().takeIf(pattern::matches)?.let(::Email)
    }
}

fun main() {
    val email = Email.parse(" Ana@Example.com ") ?: error("invalid")
    println(email.value)            // ana@example.com
    // email.copy(value = "nope")   // does not compile: copy is private like the constructor
}
```

### Nested vs inner and the listener leak

```kotlin
import android.os.Handler
import android.os.Looper
import android.os.Message
import java.lang.ref.WeakReference

class TimerActivity : android.app.Activity() {

    // Nested by default: no hidden reference to the Activity
    private class TickHandler(activity: TimerActivity) : Handler(Looper.getMainLooper()) {
        private val activityRef = WeakReference(activity)
        override fun handleMessage(msg: Message) {
            activityRef.get()?.onTick()   // the Activity may already be gone
        }
    }

    // inner class TickHandler : Handler(...) would hold this@TimerActivity strongly,
    // and a delayed Message in the queue would keep the whole Activity alive.

    private val handler = TickHandler(this)

    fun onTick() { /* update the UI */ }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)   // the real fix: clear pending work
        super.onDestroy()
    }
}
```

In new code, a coroutine in `lifecycleScope` replaces this pattern entirely; the Memory Leaks topic covers the leak mechanics.

## Pitfalls and interview traps

> [!TRAP]
> **"`copy()` makes a deep copy."** It calls the constructor with the current property values, so referenced objects are shared. Mutating a list through the copy mutates the original. Use immutable property types and pass new values to `copy`.

> [!TRAP]
> **"Body properties are part of equality."** Only primary-constructor properties take part in the generated `equals`, `hashCode`, `toString`, `componentN` and `copy`. A `var` declared in the body is ignored, which is occasionally useful (a cached value) and often a bug.

> [!TRAP]
> **Mutable data class as a `HashMap` key or `HashSet` element.** Change a `var` property after insertion and the `hashCode` changes, so the entry sits in the wrong bucket: `contains` returns `false` and `remove` fails. Keys must be immutable; with data classes, that means `val` properties of immutable types.

> [!TRAP]
> **Calling open members from a constructor.** The superclass constructor runs before the subclass assigns its properties, so an override can observe `null` in a non-null property and throw a `NullPointerException`. Do not call open members during construction.

> [!TRAP]
> **Persisting `ordinal`.** Reordering or inserting an enum constant silently remaps every stored value. Persist `name` (and never rename constants) or, better, an explicit stable code.

> [!TRAP]
> **"Value classes never allocate."** They allocate a box whenever the value is used as a generic type argument, as `Any`, as an interface, or as a nullable type over a primitive. A `List<Money>` is a list of boxes. Compose avoids `Dp?` and `Color?` with `Unspecified` sentinels for this reason.

> [!TRAP]
> **"`protected` works like Java."** Kotlin's `protected` is visible to subclasses only, not to the same package. And `internal` is public in bytecode with a mangled name: it is a compile-time module boundary, not a security mechanism.

> [!WARNING]
> **`toString()` of data classes in logs and crash reports.** Tokens, emails and addresses in a data class end up in Logcat, analytics breadcrumbs and crash tools. Redact at the type level (a value class with a custom `toString`), not in each log statement.

> [!WARNING]
> **Destructuring after a refactor.** `val (lat, lng) = location` keeps compiling if someone reorders the constructor to `(lng, lat)`: both are `Double`. Avoid the short form for domain types with several properties of the same type; use property access, or `(val lat, val lng) = location`, which matches by name (stable since Kotlin 2.5).

## Interview questions

### Q1. Why are classes final by default in Kotlin, and how do you live with it on Android?

Because inheritance is a strong coupling. In Java every public method of a non-final class is an implicit extension point, and changing it can break subclasses you do not know about (the fragile base class problem). Kotlin makes extension explicit: you write `open` on the class and on each member you allow to be overridden, and `override` is required.

Benefits: clearer APIs, more smart casts (final properties are stable), and static dispatch the compiler and R8 can optimise. The friction comes from tools that subclass at runtime. Mockito 5 uses the inline mock maker by default, so it can mock final classes; MockK can as well. For framework-proxied classes, the `all-open` plug-in opens classes with specific annotations. For tests in general, I prefer interfaces at boundaries and hand-written fakes, which avoids the problem altogether.

### Q2. What is the exact initialisation order of a Kotlin class?

Arguments are evaluated; a secondary constructor first delegates to the primary one; the superclass constructor runs fully; then the class's primary-constructor properties are assigned; then property initialisers and `init` blocks run in source order, interleaved; finally the secondary constructor body runs.

Two practical consequences: an initialiser that reads a property declared below it sees a default value, and a superclass constructor that calls an open method lets the override run before the subclass's properties are assigned, so it can see `null` in a non-null property. I avoid both by keeping `init` blocks for validation only and never calling open members during construction.

### Q3. Abstract class or interface: how do you decide?

Interfaces describe capabilities and can be combined: a class can implement many, they can have default methods and computed properties, but no state and no constructor. Abstract classes can hold state and constructor logic but allow only single inheritance.

I default to interfaces: they make test fakes trivial, keep the hierarchy flat, and work across module boundaries with dependency injection. I use an abstract class when several implementations genuinely share state or a template method, and I keep it small. On the JVM, since Kotlin 2.2 interface methods with bodies compile to real Java default methods (with `DefaultImpls` bridges kept for compatibility in the default mode), so interfaces with defaults are also pleasant for Java callers.

### Q4. How is an `object` declaration implemented, and is it thread-safe?

It compiles to a final class with a private constructor and a `public static final INSTANCE` field assigned in the static initialiser. The JVM initialises a class lazily on first active use and guarantees that initialisation happens once, under a lock, with the result visible to all threads. So an `object` is a lazy, thread-safe singleton without double-checked locking in your code.

The caveat is what the object holds. Its own creation is safe, but mutable state inside it is shared by the whole process and needs synchronisation. And a singleton holding a `Context` must hold the application context, never an `Activity`. In app code I prefer DI-scoped singletons over `object`, because they can be replaced in tests.

### Q5. What is a companion object, and how is it different from Java `static`?

A companion object is a real singleton object nested in the class, created when the outer class is initialised. Its members are accessed through the class name, but in bytecode `User.create()` is `User.Companion.create()`: an instance method on the companion instance. Only `const val`, `@JvmField` properties and `@JvmStatic` functions produce true static members on the outer class.

Because it is an object, a companion can implement interfaces, be passed as a value (the class name refers to it), and have extension functions (`fun User.Companion.fake() = ...`, handy for test factories). Typical uses are factories with access to a private constructor, constants and `newInstance` helpers.

### Q6. What does the `data` modifier generate, and what does it not?

It generates `equals`, `hashCode`, `toString`, `componentN` functions and `copy`, all based only on the properties declared in the primary constructor. Properties declared in the body are ignored. If you implement `equals`, `hashCode` or `toString` yourself, or a superclass makes them final, that member is not generated; you cannot write your own `copy` or `componentN`.

It does not make the class immutable (`var` is allowed), it does not cache `hashCode`, it compares arrays by reference, and `copy` is shallow. A data class cannot be `open`, `abstract`, `sealed` or `inner`.

> [!SENIOR]
> I would add the production angles: generated `toString` leaks secrets into logs; data classes used as Compose state or `StateFlow` values rely on `equals` to skip recomposition and to drop duplicate emissions, so immutable, cheap-to-compare data classes are a performance tool; and a public data class is a binary-compatibility hazard in a library, because adding a property changes the constructor, `copy` and `componentN` signatures.

### Q7. Why can `copy()` break invariants, and what changed recently?

`copy()` calls the primary constructor directly with new values, bypassing any factory. If you protect an invariant with a private constructor and a validating `create`, a public `copy` lets anyone produce an invalid instance: `positive.copy(value = -1)`.

Since Kotlin 2.0.20 the compiler warns when a data class with a non-public constructor exposes `copy` (still a warning in 2.5), as the first phase of making `copy` take the constructor's visibility by default. `@ConsistentCopyVisibility` (or the module-wide `-Xconsistent-data-class-copy-visibility` flag) opts in now, and `@ExposedCopyVisibility` keeps the old binary behaviour during migration. An `init` block with `require` is an alternative: it runs for `copy` too, because `copy` goes through the constructor.

### Q8. Sealed class, sealed interface or enum?

An enum when the set of values is fixed and every value has the same shape: one instance per constant, `entries`, `valueOf`, efficient `EnumSet` and `EnumMap`, serialisation by name.

A sealed type when the alternatives carry different data, such as `Loading`, `Content(items)` and `Error(message)`. All three give exhaustive `when`. Between the two sealed forms, I prefer a sealed interface: implementations can also extend another class, one type can be part of several sealed hierarchies, and enums and objects can implement it. I use a sealed class when the cases share constructor parameters or state.

The constraint to mention: direct subtypes must live in the same module and package. In a modular app that means the module that declares the sealed type owns the complete list, which is exactly what makes exhaustiveness possible.

### Q9. Why must sealed subclasses be in the same module and package?

Exhaustiveness is a compile-time guarantee: when the compiler checks a `when`, it must know every direct subtype that can ever exist. If another module could add a subclass, code compiled earlier would meet a value it never handled. Restricting subclasses to the same module (a compilation unit) and package makes the set closed and known.

The design consequence: use a sealed type when one module owns the complete set (UI state of a screen, a result type, domain errors of a feature). When other modules must add cases (a plug-in system, analytics events contributed by features), use an open interface and accept an `else` branch or a visitor.

### Q10. What is a value class, and when is it boxed?

A value class (`@JvmInline value class UserId(val raw: String)`) wraps one value and is represented by that value at runtime whenever the compiler statically knows its type. It gives compile-time type safety, such as not mixing `OrderId` and `CustomerId`, with no wrapper allocation in the common case.

It is boxed when used as another type: as a generic type argument (`List<UserId>`, `T`), as `Any`, as an interface it implements, and as a nullable type when the underlying type is a primitive (`Cents?` over `Long`). A nullable value class over a non-null reference type, such as `UserId?` over `String`, stays unboxed as `String?`.

Functions taking value classes get mangled JVM names, so Java cannot call them without `@JvmName`, and Java cannot use the constructor (the experimental `@JvmExposeBoxed` in Kotlin 2.2 addresses that). Value classes have no identity: `===` does not compile.

### Q11. Where does Jetpack Compose use value classes, and what can you learn from it?

`Dp` wraps a `Float`, `Color` wraps a `ULong`, `TextUnit` packs a value and a unit into a `Long`, and `Offset` and `Size` pack two floats into one `Long`. This keeps layout and drawing code allocation-free while keeping types distinct: you cannot pass pixels where `Dp` is expected.

The lesson is the boxing rules in practice: Compose avoids `Dp?` and `Color?` in hot APIs and uses sentinel values (`Dp.Unspecified`, `Color.Unspecified`, `Offset.Unspecified`) instead, with `isSpecified` checks, because a nullable value class over a primitive would box on every call. I follow the same pattern in performance-sensitive code: typed value classes, sentinels instead of nullability, and primitives in collections.

### Q12. Explain Kotlin's visibility modifiers and how `internal` works on the JVM.

`public` is the default. `private` at top level means the file; in a class it means the class only (the outer class cannot see a nested class's private members). `protected` means the class and its subclasses, without the package visibility Java adds. `internal` means the same module: one Gradle module's source set compilation.

On the JVM there is no module visibility, so `internal` members are compiled as `public` with names mangled with the module name, which stops accidental use from Java and Kotlin outside the module but is not a security boundary. In a modularised app, `internal` is the main encapsulation tool: implementation classes are `internal`, the public API is a few interfaces and models, and Kotlin's "exposes internal type" errors keep it that way. For libraries, explicit API mode forces every public declaration to state its visibility.

### Q13. What is the difference between a nested class and an inner class, and why does it matter on Android?

A nested class has no reference to an instance of the outer class; an `inner` class carries a hidden reference to it (`this@Outer`) and can access its members. Kotlin makes nested the default, the opposite of Java, where you must write `static` to avoid the hidden reference.

On Android, the hidden reference is a classic leak: an inner `Handler`, `Runnable` or listener posted to a longer-lived component (a `Looper` queue, a singleton, a network callback) keeps the whole `Activity` and its view tree alive. Kotlin's default removes the most common version of the bug, but an `inner` class, an anonymous `object :` expression or a lambda that uses members still captures the outer instance.

### Q14. What does this print?

```kotlin
data class Point(val x: Int, val y: Int) {
    var label: String = "none"
}

fun main() {
    val a = Point(1, 2).apply { label = "A" }
    val b = Point(1, 2).apply { label = "B" }
    val set = hashSetOf(a)
    println(a == b)
    println(b in set)
    println(a.copy().label)
    println(a)
}
```

It prints `true`, `true`, `none` and `Point(x=1, y=2)`.

`label` is declared in the body, so it is not part of `equals` or `hashCode`: `a` and `b` are equal and `b` is found in the set. `copy()` only passes primary-constructor properties, so the copy's `label` is the initial value, `"none"`. `toString()` also lists only `x` and `y`.

### Q15. When do you use `data object`?

For a singleton that is a member of a sealed hierarchy or is otherwise printed and compared: `data object Loading : UiState`. It behaves like an `object` but generates a readable `toString()` (`Loading` instead of `UiState$Loading@6d06d69c`) and `equals`/`hashCode` that stay consistent even if, through serialisation or reflection, a second instance is created.

It has no `copy` or `componentN`, because there are no properties. The practical benefit shows in logs, test failure messages and state dumps, where every state reads clearly.

### Q16. Your team uses `String` for all IDs and keeps passing the wrong one. How do you fix it at scale?

I introduce value classes per ID type, `OrderId`, `CustomerId`, `ProductId`, at the domain layer first. They cost nothing at runtime in the common case and turn swapped arguments into compile errors.

The rollout matters more than the declaration. I add the types in the domain and repository interfaces, convert at the edges (mappers from network DTOs and Room entities, which can keep plain `String` fields), and migrate feature by feature, because each changed signature pushes the compiler errors to every call site that was ambiguous, which is exactly the list of potential bugs. For serialisation, kotlinx.serialization supports value classes directly, and so does Room in entities when it runs with KSP (since 2.6). For Java callers, I add `@JvmName` on the few public functions they use.

> [!SENIOR]
> I would mention what not to do: do not wrap every primitive (a `Quantity(Int)` used only inside one function adds noise), do not put value classes in large generic collections on hot paths without measuring boxing, and do not expose them in a public SDK consumed from Java without planning the mangled names. The goal is type safety where mix-ups are plausible and expensive: IDs, money, units and time.

### Q17. How do sealed types help when modelling UI state, and what are the trade-offs against a single data class with flags?

A single data class such as `UiState(isLoading: Boolean, items: List<Item>, error: String?)` allows impossible combinations: loading with an error, or an error with stale items, and every consumer has to decide what wins. A sealed interface makes each state a separate type with only the data that exists in it, and an exhaustive `when` in the UI forces every state to be rendered.

The trade-off is real, though. Screens often need overlapping data: a list that stays visible while refreshing, or an error shown as a snackbar over content. Forcing that into separate sealed states leads to duplication and lost data when switching states. In practice I combine both: a data class for the screen with orthogonal fields (`content`, `isRefreshing`, `transientMessage`) and sealed types for the parts that are genuinely exclusive (`ContentState.Loading`, `Loaded`, `Empty`, `Failed`).

> [!SENIOR]
> The senior signal is matching the model to the UX: list which combinations the design actually shows, make those representable and the rest impossible, and keep the state immutable so `StateFlow` and Compose can compare snapshots cheaply. I also keep one-off effects (navigation, a toast) out of persistent state or model them as consumed state, which the Architecture section covers.

### Q18. How would you design a public Kotlin SDK's model classes for binary compatibility?

Data classes are risky in a public API: adding a property changes the constructor, `copy` and the `componentN` functions, which breaks binary compatibility for consumers compiled against the old version, and destructuring makes positions part of the contract.

For an SDK, I use regular classes with `val` properties, an explicit `equals`/`hashCode`/`toString` (or a data class whose constructor is internal, created through builders or factory functions), and I avoid exposing `copy` and positional destructuring. Enums that may grow are risky for consumers' exhaustive `when`; a sealed interface with an `Unknown` case, or a value class over a string code, lets the server add values without crashing old clients. I run the Binary Compatibility Validator plug-in in CI so that every public API change shows up in review as a diff of the API dump.

## Problem solving

### Problem 1: Design a type-safe `Money` with currency

Design a `Money` type for a checkout: it must prevent adding amounts in different currencies, avoid floating-point rounding, format for display, and stay cheap to create. Explain why you chose each class kind.

#### Solution

```kotlin
import java.math.BigDecimal
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale

@JvmInline
value class CurrencyCode(val iso: String) {
    init { require(iso.length == 3 && iso.all(Char::isUpperCase)) { "Invalid ISO code $iso" } }
}

data class Money(val minorUnits: Long, val currency: CurrencyCode) : Comparable<Money> {

    operator fun plus(other: Money): Money {
        requireSameCurrency(other)
        return copy(minorUnits = Math.addExact(minorUnits, other.minorUnits)) // overflow throws
    }

    operator fun times(quantity: Int): Money =
        copy(minorUnits = Math.multiplyExact(minorUnits, quantity.toLong()))

    override fun compareTo(other: Money): Int {
        requireSameCurrency(other)
        return minorUnits.compareTo(other.minorUnits)
    }

    fun format(locale: Locale): String {
        val javaCurrency = Currency.getInstance(currency.iso)
        val amount = BigDecimal.valueOf(minorUnits, javaCurrency.defaultFractionDigits)
        return NumberFormat.getCurrencyInstance(locale).apply {
            this.currency = javaCurrency
            // setting the currency does not change the locale's number of decimals
            minimumFractionDigits = javaCurrency.defaultFractionDigits
            maximumFractionDigits = javaCurrency.defaultFractionDigits
        }.format(amount)
    }

    private fun requireSameCurrency(other: Money) =
        require(currency == other.currency) { "Currency mismatch: $currency vs ${other.currency}" }

    companion object {
        fun zero(currency: CurrencyCode) = Money(0, currency)
    }
}

fun main() {
    val eur = CurrencyCode("EUR")
    val subtotal = Money(1999, eur) * 2 + Money(450, eur)
    println(subtotal.format(Locale.GERMANY))   // 44,48 € (exact formatting depends on the JDK locale data)
}
```

Design choices to explain:

- **Minor units in a `Long`**, not `Double`: `0.1 + 0.2` is not `0.3` in binary floating point, and money must be exact. The currency's `defaultFractionDigits` handles currencies with 0 or 3 decimals.
- **`CurrencyCode` is a value class**: validated once, type-distinct from other strings, no allocation where its type is known.
- **`Money` is a data class, not a value class**, because it has two properties. Value semantics, readable `toString` and `copy` are what we want here, and both properties are immutable, so `copy` cannot share mutable state.
- **`Math.addExact`/`multiplyExact`** turn silent overflow into an exception.
- Operations are O(1). If profiling showed allocation pressure in a hot loop (it rarely does for checkout), I would sum `Long` minor units of one currency directly and wrap once at the end.

### Problem 2: Model a payment flow as a sealed state machine

A payment screen moves through: entering details, validating, awaiting 3-D Secure, succeeded, failed (retryable or not). Events are: submit, validation passed, challenge required, challenge completed, error, retry. Model it so that invalid transitions are impossible to express or explicitly rejected, and the UI must handle every state.

#### Solution

```kotlin
sealed interface PaymentState {
    data class Editing(val cardLast4: String?) : PaymentState
    data object Validating : PaymentState
    data class AwaitingChallenge(val challengeUrl: String) : PaymentState
    data class Succeeded(val receiptId: String) : PaymentState
    data class Failed(val message: String, val retryable: Boolean) : PaymentState
}

sealed interface PaymentEvent {
    data class Submit(val cardLast4: String) : PaymentEvent
    data object ValidationPassed : PaymentEvent
    data class ChallengeRequired(val url: String) : PaymentEvent
    data class Completed(val receiptId: String) : PaymentEvent
    data class Error(val message: String, val retryable: Boolean) : PaymentEvent
    data object Retry : PaymentEvent
}

fun transition(state: PaymentState, event: PaymentEvent): PaymentState = when (state) {
    is PaymentState.Editing -> when (event) {
        is PaymentEvent.Submit -> PaymentState.Validating
        else -> state
    }
    PaymentState.Validating -> when (event) {
        PaymentEvent.ValidationPassed -> state                // waiting for the server's next answer
        is PaymentEvent.ChallengeRequired -> PaymentState.AwaitingChallenge(event.url)
        is PaymentEvent.Completed -> PaymentState.Succeeded(event.receiptId)
        is PaymentEvent.Error -> PaymentState.Failed(event.message, event.retryable)
        else -> state
    }
    is PaymentState.AwaitingChallenge -> when (event) {
        is PaymentEvent.Completed -> PaymentState.Succeeded(event.receiptId)
        is PaymentEvent.Error -> PaymentState.Failed(event.message, event.retryable)
        else -> state
    }
    is PaymentState.Failed -> when (event) {
        PaymentEvent.Retry if state.retryable -> PaymentState.Editing(cardLast4 = null)
        else -> state
    }
    is PaymentState.Succeeded -> state                       // terminal
}
```

```mermaid
stateDiagram-v2
  [*] --> Editing
  Editing --> Validating: Submit
  Validating --> AwaitingChallenge: ChallengeRequired
  Validating --> Succeeded: Completed
  Validating --> Failed: Error
  AwaitingChallenge --> Succeeded: Completed
  AwaitingChallenge --> Failed: Error
  Failed --> Editing: Retry if retryable
  Succeeded --> [*]
```

Explanation:

- The outer `when (state)` is exhaustive over a sealed interface, so a new state forces a decision about every event. Inner `when (event)` uses `else -> state` to ignore events that are not valid in that state; in a debug build I would log these, because they often reveal duplicated clicks or stale callbacks.
- Each state carries only its data: `AwaitingChallenge` has the URL, `Succeeded` the receipt, so the UI cannot show a receipt in the wrong state.
- The guard `PaymentEvent.Retry if state.retryable` keeps the rule next to the transition. `Error` means a definite failure: a timeout has an unknown outcome, so the app checks the payment's status (or resends with the same idempotency key) before it sends `Error` or `Completed`.
- `transition` is a pure function, trivial to unit test as a table of (state, event, expected). In the app, a ViewModel holds a `MutableStateFlow<PaymentState>` and applies `state.update { transition(it, event) }`, which is atomic.

### Problem 3: Enforce invariants on a data class

Create `PhoneNumber` that always holds a normalised E.164 string (for example `+447700900123`), cannot be constructed or copied into an invalid state, compares by value, and does not appear in full in logs.

#### Solution

```kotlin
@JvmInline
value class PhoneNumber private constructor(val e164: String) {

    override fun toString(): String = "PhoneNumber(***${e164.takeLast(3)})"

    companion object {
        private val allowed = Regex("^\\+[1-9][0-9]{6,14}$")   // E.164: up to 15 digits; Android's \d also matches non-ASCII digits

        fun parse(raw: String): PhoneNumber? {
            val normalised = raw.filter { it.isDigit() || it == '+' }
            return if (allowed.matches(normalised)) PhoneNumber(normalised) else null
        }
    }
}

fun main() {
    val phone = PhoneNumber.parse("+44 7700 900123") ?: error("invalid")
    println(phone)                                 // PhoneNumber(***123)
    println(phone == PhoneNumber.parse("+447700900123")) // true: compared by the wrapped value
}
```

Why a value class instead of a data class:

- A value class has no `copy` and no `componentN`, so there is no generated path around the private constructor. With a data class, I would need `@ConsistentCopyVisibility` and an `init` check to get the same guarantee.
- Equality is by the underlying value, and the type has no identity, so two parsed numbers compare as equal.
- It costs nothing in the common case: at runtime a `PhoneNumber` is a `String`.
- The overridden `toString` redacts it in logs, crash reports and string templates.

A production version would use a phone-number library (libphonenumber) inside `parse` for country-aware validation; the type design stays the same. Parsing is O(n) in the input length.

## Recap

- Initialisation order: superclass first, then constructor properties, then initialisers and `init` blocks in source order, then the secondary constructor body. Never call open members from constructors.
- Classes and members are final by default; `open` makes extension a deliberate choice.
- Interfaces have no state; since Kotlin 2.2 their methods with bodies compile to JVM default methods. Use abstract classes only for shared state.
- `object` is a lazy, thread-safe singleton via JVM class initialisation; companion members are instance methods on a nested `Companion` unless `const`, `@JvmField` or `@JvmStatic`.
- Data classes generate `equals`, `hashCode`, `toString`, `componentN` and `copy` from primary-constructor properties only; `copy` is shallow and should not bypass invariants (`@ConsistentCopyVisibility`).
- `val (a, b)` destructuring is positional; the name-based form `(val a, val b)` is stable since Kotlin 2.5.
- Enums for fixed sets of identical-shaped values; sealed interfaces for alternatives with different data; sealed subtypes must be in the same module and package.
- Value classes erase to their underlying value but box as generics, `Any`, interfaces, and nullable over primitives; Compose uses sentinels instead of nullable value classes.
- `protected` excludes the package; `internal` is a module boundary that compiles to public with mangled names.
- Nested classes have no outer reference by default; `inner`, anonymous objects and member-using lambdas capture the outer instance.
