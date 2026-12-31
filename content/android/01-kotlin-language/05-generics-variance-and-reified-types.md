---
title: Generics, Variance & Reified Types
summary: Type parameters and bounds, declaration-site and use-site variance, star projections, how Kotlin maps to Java wildcards, type erasure on the JVM, reified type parameters, definitely non-nullable types and generic API design for Android data layers.
level: advanced
tags: [android, kotlin, generics, variance, reified, type-erasure, java-interop]
checked: 2026-12-23
---

## Overview

Generics let one piece of code work over many types while keeping type safety. Kotlin's generics run on the JVM, so they inherit Java's biggest constraint, **type erasure**, and improve on Java's biggest pain point, **wildcards**, with declaration-site variance (`out` and `in`).

Interviewers use this topic to separate people who write `List<T>` from people who design APIs. Typical probes:

- "Why can I pass a `List<String>` where a `List<Any>` is expected, but not a `MutableList<String>`?"
- "What do `out` and `in` mean, and how do they relate to Java's `? extends` and `? super`?"
- "Why does `if (x is List<String>)` not compile, and how does `inline reified` get around it?"
- "Gson returned a `LinkedTreeMap` instead of my `User`. Why?"
- "Why does Dagger say it cannot find `Set<? extends Plugin>`?"

At senior level the questions become design questions: how to shape a `Result` type so `Failure` fits every success type, how to expose state from a ViewModel with the right variance, how much genericity a repository layer should have, and what R8 does to the generic signatures your JSON library relies on.

## How it works under the hood

### Type parameters and bounds

A type parameter is a placeholder the caller fills in. Its **upper bound** limits what can be substituted. Without an explicit bound, the bound is `Any?`, which means nullable types are allowed:

```kotlin
fun <T> firstOrDefault(items: List<T>, default: T): T = items.firstOrNull() ?: default
firstOrDefault(listOf<String?>(null), null)   // compiles: T = String?

fun <T : Any> requireFirst(items: List<T>): T = items.first()   // T can no longer be nullable
```

A single bound goes after a colon. Multiple bounds need a `where` clause, and at most one of them can be a class (the rest are interfaces):

```kotlin
fun <T> sortAndPrint(items: MutableList<T>) where T : CharSequence, T : Comparable<T> {
    items.sort()
    items.forEach { println(it.length) }   // CharSequence member
}
```

A bound can refer to the type parameter itself. This **recursive bound** (F-bounded polymorphism) is how `Comparable<T>` and `Enum<E : Enum<E>>` work:

```kotlin
fun <T : Comparable<T>> List<T>.isAscending(): Boolean = zipWithNext().all { (a, b) -> a <= b }
```

### Invariance is the default, and for good reason

`Dog` is a subtype of `Animal`, but `MutableList<Dog>` is **not** a subtype of `MutableList<Animal>`. If it were, this would compile and corrupt the list:

```kotlin
val dogs: MutableList<Dog> = mutableListOf(Dog())
val animals: MutableList<Animal> = dogs   // imagine this were allowed
animals.add(Cat())                        // a Cat in a list of Dogs
val dog: Dog = dogs[1]                    // ClassCastException
```

Java has exactly this hole with arrays: `Object[] objs = new String[1]; objs[0] = 1;` compiles and throws `ArrayStoreException` at runtime. Kotlin closes it: `Array<String>` is not an `Array<Any>`.

So by default a generic type is **invariant**: `Box<A>` and `Box<B>` are unrelated even when `A` and `B` are related. Variance annotations relax this when it is safe.

### Declaration-site variance: `out` and `in`

When a type only **produces** `T` (returns it, never accepts it), it is safe to treat `Producer<Dog>` as a `Producer<Animal>`. Kotlin lets the declaring class say so with `out`:

```kotlin
interface Source<out T> {
    fun next(): T          // T in "out" position: allowed
    // fun push(item: T)   // T in "in" position: compile error
}
```

When a type only **consumes** `T`, it is safe in the opposite direction: a `Consumer<Animal>` can be used where a `Consumer<Dog>` is expected. That is `in`:

```kotlin
interface Sink<in T> {
    fun accept(item: T)    // T in "in" position: allowed
    // fun take(): T       // compile error
}
```

| Annotation | Name | Subtyping | T may appear | Memory aid | Examples |
| --- | --- | --- | --- | --- | --- |
| none | invariant | none | anywhere | read and write | `MutableList<E>`, `MutableStateFlow<T>`, `Array<T>` |
| `out T` | covariant | `C<Dog>` is a `C<Animal>` | return types, `val` | producer | `List<out E>`, `Flow<out T>`, `StateFlow<out T>`, `Sequence<out T>` |
| `in T` | contravariant | `C<Animal>` is a `C<Dog>` | parameters | consumer | `Comparable<in T>`, `Continuation<in T>`, `FlowCollector<in T>` |

Function types combine both: `(P) -> R` is `Function1<in P, out R>`. A `(Animal) -> Dog` can stand in for a `(Dog) -> Animal`.

```mermaid
flowchart TD
  A["Dog is a subtype of Animal"] --> B["out T: List of Dog is a List of Animal"]
  A --> C["in T: FlowCollector of Animal is a FlowCollector of Dog"]
  A --> D["invariant: MutableList of Dog and MutableList of Animal are unrelated"]
```

The compiler checks **positions**: with `out T`, `T` may appear only in out positions of non-private members (return types, `val` types, type arguments of other `out` positions). A few details interviewers like:

- **Private members are not checked.** `class Box<out T>(private var value: T)` compiles, because nothing outside can write through the private setter.
- **Constructor parameters are not positions.** `class Box<out T>(value: T)` is fine.
- **`@UnsafeVariance` overrides the check** when you know the use is safe. `List<out E>` declares `fun contains(element: @UnsafeVariance E): Boolean`, because `contains` only compares and never stores.

### Use-site variance: type projections

Some types cannot be covariant or contravariant at declaration because they both read and write (`Array<T>`, `MutableList<E>`). You can still restrict how one particular parameter uses them. That is a **type projection**:

```kotlin
// Only reads from "from": out-projection. Accepts Array<Int>, Array<String>, ...
fun copy(from: Array<out Any>, to: Array<Any>) {
    for (i in from.indices) to[i] = from[i]
}

// Only writes into "dest": in-projection. Accepts Array<CharSequence>, Array<Any>, ...
fun fill(dest: Array<in String>, value: String) {
    dest.indices.forEach { dest[it] = value }
}
```

On an `out`-projected `MutableList<out Number>`, methods that return `Number` work, and methods that take `E` become unusable (their parameter type becomes `Nothing`). On an `in`-projected `MutableList<in Int>`, you can add `Int` values, and what you read comes back as `Any?`.

### Star projections

`Foo<*>` means "a `Foo` of some specific type I do not know". It is safe for reading as the upper bound and forbids writing:

| Declaration | `Foo<*>` reads as | `Foo<*>` writes as |
| --- | --- | --- |
| `Foo<out T : Bound>` | `Foo<out Bound>` | not applicable |
| `Foo<in T>` | not applicable | `Foo<in Nothing>`: nothing can be written |
| `Foo<T : Bound>` (invariant) | `Foo<out Bound>` for reads | `Foo<in Nothing>` for writes |

Why `List<*>` and `List<Any?>` look the same but `MutableList<*>` and `MutableList<Any?>` do not:

- `List` is covariant, so `List<*>` behaves like `List<out Any?>`, which is just `List<Any?>`.
- `MutableList<Any?>` is a list you may add anything to. `MutableList<*>` is a list of some unknown type: you can read `Any?` but cannot add anything except via unsafe casts. A `MutableList<String>` is a `MutableList<*>`, but it is not a `MutableList<Any?>`.

### Kotlin variance versus Java wildcards (PECS)

Java has only use-site variance, through wildcards. Joshua Bloch's rule: **Producer Extends, Consumer Super** (PECS).

| Intent | Java | Kotlin use-site | Kotlin declaration-site |
| --- | --- | --- | --- |
| Read `T` from it (producer) | `List<? extends T>` | `MutableList<out T>` | `interface Source<out T>` |
| Write `T` into it (consumer) | `List<? super T>` | `MutableList<in T>` | `interface Sink<in T>` |
| Unknown type, read only | `List<?>` | `MutableList<*>` | not applicable |
| Read and write | `List<T>` | `MutableList<T>` | invariant |

Declaration-site variance is the reason Kotlin code has far fewer wildcards: `List<out E>` is declared covariant once, so every `fun total(items: List<Number>)` accepts a `List<Int>` without the caller or callee writing anything. In Java you would need `List<? extends Number>` at every such parameter.

When Kotlin code is seen from Java, the compiler emits wildcards to keep the same flexibility:

- Parameters of declaration-site variant types get wildcards: a Kotlin parameter `List<Animal>` appears to Java as `List<? extends Animal>`.
- Return types do **not** get wildcards (they would leak into callers' code).
- When the type argument is final (for example `String`), no wildcard is generated because no subtype exists.
- `@JvmSuppressWildcards` turns wildcard generation off, `@JvmWildcard` forces it on.

That first rule is the source of the classic Dagger and Hilt error with multibindings, covered in the code examples.

### Type erasure on the JVM

The JVM has no generic types at runtime. After compilation, `List<String>` and `List<Int>` are both just `java.util.List`. Type arguments are **erased** to their bounds.

```mermaid
flowchart LR
  S["Source: fun parse of List of User"] --> C["Compiler checks types fully"]
  C --> B["Bytecode instructions use raw List and casts"]
  C --> M["Signature attribute and Kotlin metadata keep declared generic types"]
  B --> R["Runtime objects: no type arguments"]
  M --> F["Reflection on fields, methods and supertypes can still read them"]
```

What erasure forbids or breaks:

- **`is` checks on type arguments**: for `x: Any`, `x is List<String>` does not compile ("cannot check for instance of erased type"). `x is List<*>` does.
- **Casts are unchecked**: `x as List<String>` compiles with a warning and succeeds even if the list holds `Int`s. The `ClassCastException` comes later, at the point where an element is used as a `String`. This is called heap pollution.
- **`T::class` inside a normal generic function**: there is no `T` at runtime to ask for.
- **Overloads that differ only in type arguments**: `fun f(l: List<String>)` and `fun f(l: List<Int>)` have the same JVM signature, a "platform declaration clash". Fix with `@JvmName`.
- **Creating a `T`** (`T()`) or an `Array<T>` without the class.

What survives erasure matters just as much. Generic **declarations** are recorded in the class file's `Signature` attribute: the declared types of fields, method parameters and return types, and the generic supertypes of a class. Reflection reads them (`Method.getGenericReturnType()`, `Class.getGenericSuperclass()`). That is how Retrofit knows your endpoint returns `List<User>`, how Gson's `TypeToken` works (an anonymous subclass of `TypeToken<List<User>>` records `TypeToken<List<User>>` as its generic superclass). Code generators such as Room and Moshi codegen do not need it: they read the types at compile time. Shrinkers can strip `Signature` attributes, which is why R8 keep rules matter (see the traps).

### Reified type parameters

`inline` functions are copied into every call site. When the function is inlined, the compiler knows the concrete type argument at that call site, so it can substitute it into the copied body. Marking the parameter `reified` asks for exactly that:

```kotlin
inline fun <reified T> Any?.isA(): Boolean = this is T            // real instanceof check
inline fun <reified T : Any> classOf(): Class<T> = T::class.java   // class literal
inline fun <reified T> List<*>.only(): List<T> = filterIsInstance<T>()
```

At the call site `value.isA<String>()` becomes `value instanceof String` in bytecode.

```mermaid
sequenceDiagram
  participant Src as CallSite
  participant Kc as Compiler
  participant Bc as Bytecode
  Src->>Kc: json.decode of User
  Kc->>Kc: inline body of decode, substitute T with User
  Kc->>Bc: emit User.class and serializer of User at the call site
  Note over Bc: no generic T exists at runtime, only the concrete type
```

Rules and limits:

- Only **inline** functions (and inline property accessors) can have reified parameters.
- The type argument must itself be known at the call site: a concrete type or another reified parameter. You cannot call `classOf<T>()` from a non-inline generic function where `T` is erased.
- Inline functions with reified parameters **cannot be called from Java**, because Java has no way to inline them.
- `T::class` for `T = List<String>` gives `List::class`: the class literal itself is erased. `typeOf<T>()` returns a `KType` that keeps the full type including arguments (`List<String>`), which is what serialisation libraries need.
- Anonymous objects inside an inline reified function are **regenerated per call site** with the concrete type. That is why `object : TypeToken<T>() {}` works inside a reified function.
- Inlining has a cost: the body is copied into every call site. Keep reified functions small and delegate heavy work to a non-inline function that takes a `Class<T>`, `KClass<T>` or `KType`.

### Definitely non-nullable types: `T & Any`

For a type parameter with a nullable bound, `T & Any` means "`T`, but not null". It was added (stable since Kotlin 1.7) mainly for overriding Java generic methods annotated with `@NotNull T`, and for helper functions:

```kotlin
fun <T> T.orThrow(message: String): T & Any = this ?: error(message)

fun lastUserId(cache: Map<String, String?>): String =
    cache["lastUserId"].orThrow("no user id")   // T = String?, result type String & Any = String
```

A helper like this can also be written the older way, `fun <T : Any> T?.orThrow(message: String): T`. `T & Any` is essential when `T` itself must stay possibly nullable, as in a class or override whose type parameter you cannot bound.

### `Nothing`, covariance and sealed results

`Nothing` is a subtype of every type. Combined with `out`, it lets a single object or a value-less subclass fit every type argument:

- `emptyList()` can return one shared `EmptyList` typed `List<Nothing>`, which is a `List<User>` because `List` is covariant.
- A `Failure` that carries no success value can be declared `Outcome<Nothing, E>`, and it becomes an `Outcome<User, E>` or an `Outcome<Order, E>` for free.

Without `out`, `Outcome<Nothing, E>` would not be a subtype of `Outcome<User, E>`, and you would need a cast or a type parameter on `Failure` that it never uses.

### Inference, builder inference and the underscore operator

Kotlin infers type arguments from arguments and from the expected type. Two less known features:

- **Builder inference**: `buildList { add("x") }` infers `List<String>` from the calls inside the lambda. It has been automatic since Kotlin 1.7 (no `@BuilderInference` needed).
- **Underscore for type arguments** (stable since 1.7): when one type argument can be inferred and another cannot, write `_` for the inferable one: `runQuery<UserQuery, _>()`.

### Variance and Android state holders

This shows up in every ViewModel review:

- `Flow<out T>` and `StateFlow<out T>` are covariant, so a `StateFlow<Loaded>` can be exposed as `StateFlow<UiState>`.
- `MutableStateFlow<T>` is invariant (it has `value` with a setter and `emit(value: T)`), which is exactly why you expose it through the read-only `StateFlow<T>` type.
- `LiveData<T>` is a Java class, so it is **invariant** from Kotlin. A `LiveData<List<Child>>` is not a `LiveData<List<Parent>>`, and `MutableLiveData<T>` exposes `setValue(T)` publicly. This is one of the small reasons teams moved to `StateFlow`.

## Code examples

### Bounds, `where` and a generic in-memory cache

```kotlin
import java.util.LinkedHashMap

/**
 * Small LRU cache. K and V are bounded by Any so null never becomes a valid key or value,
 * which keeps "absent" and "cached null" from being confused.
 */
class LruMemoryCache<K : Any, V : Any>(private val maxEntries: Int) {
    init { require(maxEntries > 0) { "maxEntries must be positive" } }

    // accessOrder = true turns LinkedHashMap into an LRU structure
    private val map = object : LinkedHashMap<K, V>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?): Boolean =
            size > maxEntries
    }

    @Synchronized operator fun get(key: K): V? = map[key]
    @Synchronized operator fun set(key: K, value: V) { map[key] = value }
    @Synchronized fun getOrPut(key: K, compute: () -> V): V = map.getOrPut(key, compute)
}

// Multiple bounds with where: the type must be both a CharSequence and Comparable
fun <T> longestSorted(items: Iterable<T>): List<T>
    where T : CharSequence, T : Comparable<T> =
    items.sorted().sortedByDescending { it.length }

// Recursive bound: works for any type comparable to itself
fun <T : Comparable<T>> List<T>.isAscending(): Boolean =
    zipWithNext().all { (a, b) -> a <= b }
```

### A covariant `Outcome` type for the data layer

```kotlin
sealed interface Outcome<out T, out E> {
    data class Success<out T>(val value: T) : Outcome<T, Nothing>
    data class Failure<out E>(val error: E) : Outcome<Nothing, E>
}

// Combinators. Inline so lambdas cost nothing and can suspend at the call site.
inline fun <T, E, R> Outcome<T, E>.map(transform: (T) -> R): Outcome<R, E> = when (this) {
    is Outcome.Success -> Outcome.Success(transform(value))
    is Outcome.Failure -> this          // Failure<E> is an Outcome<R, E> thanks to out + Nothing
}

inline fun <T, E, R> Outcome<T, E>.flatMap(transform: (T) -> Outcome<R, E>): Outcome<R, E> =
    when (this) {
        is Outcome.Success -> transform(value)
        is Outcome.Failure -> this
    }

inline fun <T, E, R> Outcome<T, E>.fold(onSuccess: (T) -> R, onFailure: (E) -> R): R =
    when (this) {
        is Outcome.Success -> onSuccess(value)
        is Outcome.Failure -> onFailure(error)
    }

// Domain errors as a sealed hierarchy: E is precise, not Throwable
sealed interface DataError {
    data object Offline : DataError
    data object Unauthorized : DataError
    data class Server(val code: Int) : DataError
}

data class User(val id: String, val name: String)
data class Order(val id: String, val total: Long)

interface UserApi { suspend fun me(): Outcome<User, DataError> }
interface OrderApi { suspend fun ordersFor(userId: String): Outcome<List<Order>, DataError> }

class AccountRepository(private val users: UserApi, private val orders: OrderApi) {
    suspend fun myOrders(): Outcome<List<Order>, DataError> =
        users.me().flatMap { user -> orders.ordersFor(user.id) }
}

// Covariance at work: a Failure fits any success type without casts
val offline: Outcome<User, DataError> = Outcome.Failure(DataError.Offline)
val unauthorized: Outcome<List<Order>, DataError> = Outcome.Failure(DataError.Unauthorized)
```

Remove the `out` modifiers and the `is Outcome.Failure -> this` branches stop compiling, because `Outcome<Nothing, E>` would no longer be a subtype of `Outcome<R, E>`.

### Use-site projections and contravariant consumers

```kotlin
// PECS in Kotlin: read from an out-projected source, write into an in-projected destination
fun <T> copyInto(source: List<T>, destination: MutableList<in T>) {
    destination.addAll(source)
}

val ints = listOf(1, 2, 3)
val numbers = mutableListOf<Number>(0.5)
val anything = mutableListOf<Any>("start")
copyInto(ints, numbers)     // MutableList<Number> accepts Int: in-projection
copyInto(ints, anything)    // MutableList<Any> too

// Contravariance: one comparator for a supertype sorts every subtype
open class Event(val timestamp: Long)
class Tap(timestamp: Long, val x: Float, val y: Float) : Event(timestamp)

val byTime: Comparator<Event> = compareBy { it.timestamp }
val taps: List<Tap> = listOf(Tap(20, 0f, 0f), Tap(10, 1f, 1f))
// sortedWith(comparator: Comparator<in T>) uses a USE-SITE projection: on the JVM, Comparator is
// java.util.Comparator, a Java interface, so it is invariant at declaration
val sortedTaps = taps.sortedWith(byTime)

// A contravariant event handler: handlers for a supertype can handle a subtype
fun interface Handler<in E> { fun handle(event: E) }

class EventBus<E> {
    private val handlers = mutableListOf<Handler<E>>()
    fun register(handler: Handler<E>) { handlers += handler }
    fun post(event: E) = handlers.forEach { it.handle(event) }
}

val logAll = Handler<Event> { println("event at ${it.timestamp}") }
val tapBus = EventBus<Tap>()
tapBus.register(logAll)   // Handler<Event> is a Handler<Tap>
```

### Erasure in practice: what fails and how to fix it

```kotlin
fun handle(payload: Any) {
    // if (payload is List<String>) { }   // error: cannot check for instance of erased type
    if (payload is List<*>) {
        val strings = payload.filterIsInstance<String>()   // reified stdlib helper checks each element
        println(strings)
    }

    @Suppress("UNCHECKED_CAST")
    val unsafe = payload as List<String>   // fails here only if payload is not a List at all
    // println(unsafe.first().length)      // ClassCastException here if the list held Ints
}

// Platform declaration clash: both erase to joinIds(List): String
fun List<String>.joinIds(): String = joinToString(",")
@JvmName("joinIntIds")
fun List<Int>.joinIds(): String = joinToString(",") { it.toString() }

// Passing a Class<T> (or KClass<T>) explicitly is the non-inline way to keep T at runtime
class PreferenceCodec<T : Any>(private val type: Class<T>) {
    fun decode(raw: String): T? = when (type) {
        Int::class.javaObjectType -> type.cast(raw.toIntOrNull())
        Boolean::class.javaObjectType -> type.cast(raw.toBooleanStrictOrNull())
        String::class.java -> type.cast(raw)
        else -> error("Unsupported type $type")
    }
}
```

`Class.cast(null)` returns `null`, so a bad integer decodes to `null` rather than throwing. Note `javaObjectType`: `Int::class.java` is the primitive `int` class, which never equals the boxed `Integer` class. Callers must build the codec the same way: `PreferenceCodec(Int::class.javaObjectType)`.

### Reified helpers that every Android codebase has

```kotlin
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Parcelable
import androidx.core.content.IntentCompat
import androidx.core.os.BundleCompat
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import kotlin.enums.enumEntries
import kotlinx.serialization.json.Json

// Start an activity without writing ::class.java at every call site
inline fun <reified T : Activity> Context.startActivity(configure: Intent.() -> Unit = {}) {
    startActivity(Intent(this, T::class.java).apply(configure))
}

// Type-safe Parcelable reads that work on all API levels (the Class-taking overload is API 33+)
inline fun <reified T : Parcelable> Intent.parcelableExtra(key: String): T? =
    IntentCompat.getParcelableExtra(this, key, T::class.java)

inline fun <reified T : Parcelable> Bundle.parcelableCompat(key: String): T? =
    BundleCompat.getParcelable(this, key, T::class.java)

// Enum parsing without a when for every enum
inline fun <reified E : Enum<E>> enumValueOrNull(name: String?): E? =
    name?.let { raw -> enumEntries<E>().firstOrNull { it.name.equals(raw, ignoreCase = true) } }

// kotlinx.serialization: decodeFromString<T> is itself reified and uses typeOf<T>() inside,
// so List<User> keeps its element type
inline fun <reified T> Json.decodeOrNull(text: String): T? =
    try {
        decodeFromString<T>(text)
    } catch (e: IllegalArgumentException) {
        null   // SerializationException extends IllegalArgumentException, so both land here
    }

// Gson: T::class.java would lose List<User> to List; a TypeToken anonymous subclass keeps it.
// The anonymous object is regenerated per call site, so T is concrete in its supertype.
inline fun <reified T> Gson.fromJsonTyped(json: String): T =
    fromJson(json, object : TypeToken<T>() {}.type)

// Usage
// context.startActivity<CheckoutActivity> { putExtra("cartId", id) }
// val theme = enumValueOrNull<ThemeMode>(prefs.getString("theme", null)) ?: ThemeMode.System
// val users: List<User>? = json.decodeOrNull(body)
```

### `@JvmSuppressWildcards` with Dagger and Hilt multibindings

```kotlin
import dagger.Module
import dagger.multibindings.IntoSet
import dagger.Binds
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject

interface AppInitializer { fun init() }

class CrashReportingInitializer @Inject constructor() : AppInitializer {
    override fun init() { /* ... */ }
}

@Module
@InstallIn(SingletonComponent::class)
interface InitializerModule {
    @Binds @IntoSet
    fun crash(impl: CrashReportingInitializer): AppInitializer
}

// Without the annotation, Kotlin compiles this parameter as Set<? extends AppInitializer>
// for Java (Set is covariant and AppInitializer is not final). Dagger looks the key up
// literally and fails with a missing binding for Set<? extends AppInitializer>.
class AppInitializers @Inject constructor(
    private val initializers: Set<@JvmSuppressWildcards AppInitializer>,
) {
    fun runAll() = initializers.forEach { it.init() }
}
```

The same applies to `Map<Class<out ViewModel>, @JvmSuppressWildcards Provider<ViewModel>>` in hand-rolled ViewModel factories from the pre-Hilt era.

### A generic base DAO and a generic data source

```kotlin
// Room 2.x package; in Room 3 it is androidx.room3
import androidx.room.Dao
import androidx.room.Delete
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

// Room resolves T from each concrete DAO, so shared write methods live in one place
interface BaseDao<T> {
    @Upsert suspend fun upsertAll(items: List<T>)
    @Delete suspend fun delete(item: T)
}

@Entity(tableName = "orders")
data class OrderEntity(@PrimaryKey val id: String, val total: Long, val updatedAt: Long)

@Dao
interface OrderDao : BaseDao<OrderEntity> {
    @Query("SELECT * FROM orders ORDER BY updatedAt DESC")
    fun observeAll(): Flow<List<OrderEntity>>
}

// A small generic offline-first source. Generic in the shape of the data, not in business rules.
class CachedSource<K : Any, V : Any>(
    private val read: (K) -> Flow<V?>,
    private val fetch: suspend (K) -> Outcome<V, DataError>,
    private val write: suspend (K, V) -> Unit,
) {
    fun observe(key: K): Flow<V?> = read(key)

    suspend fun refresh(key: K): Outcome<Unit, DataError> =
        fetch(key).map { value -> write(key, value) }
}
```

Note that `map` here is the inline extension from the `Outcome` example, so calling the suspending `write` inside its lambda is allowed: inline lambdas can call suspend functions when the caller can.

## Pitfalls and interview traps

> [!TRAP]
> **"`List<String>` is a `List<Any>`, so `MutableList<String>` is a `MutableList<Any>`."** Only the first holds. `List` is declared `List<out E>` (read-only, covariant). `MutableList<E>` is invariant because it both accepts and returns `E`; allowing the subtype relation would let you add an `Int` to a list of `String`s.

> [!TRAP]
> **"`gson.fromJson(json, T::class.java)` inside a reified function handles `List<User>`."** `T::class.java` is erased to `List`, so Gson deserialises each element as a `LinkedTreeMap`, and the `ClassCastException` appears later, far from the parsing code, when an element is used as a `User`. Use `object : TypeToken<T>() {}.type` inside the reified function, or `typeOf<T>()` with a library that understands `KType`, such as kotlinx.serialization.

> [!WARNING]
> **R8 strips the generic signatures your reflection needs.** In R8 full mode (the default with AGP 8 and later, with stricter keep-rule handling in AGP 9) the `Signature` attribute is kept only for classes, methods and fields matched by keep rules, and optimisations such as class merging can drop it in any mode. Gson `TypeToken` subclasses then lose `List<User>` and fail at runtime only in release builds. Keep `-keepattributes Signature`, `TypeToken` and its subclasses (or check that your library version ships consumer rules), and prefer codegen-based serialisers (kotlinx.serialization, Moshi codegen) that do not depend on runtime generic signatures.

> [!TRAP]
> **"An unchecked cast fails at the cast."** `any as List<String>` only checks that the object is a `List`. The element type is not checked, so the failure happens later, wherever an element is used as a `String`. Never suppress `UNCHECKED_CAST` without a comment proving why it is safe.

> [!TRAP]
> **"`fun <T> f(x: T)` means `x` is non-null."** The default upper bound is `Any?`, so `T` may be nullable and `x` may be `null`. Write `<T : Any>` when null is not a valid input, or `T & Any` when you only need a non-null result.

> [!TRAP]
> **"`MutableList<*>` is the same as `MutableList<Any?>`."** `MutableList<Any?>` accepts any element. `MutableList<*>` is a list of an unknown specific type: you can read `Any?` but cannot add anything. A `MutableList<String>` is a `MutableList<*>` but not a `MutableList<Any?>`.

> [!WARNING]
> **Missing binding for `Set<? extends Plugin>` with Dagger or Hilt.** Kotlin emits wildcards for covariant parameters, so an injected `Set<Plugin>` or `Map<K, Provider<V>>` reaches Dagger as a wildcard type. Annotate the type argument with `@JvmSuppressWildcards`: `Set<@JvmSuppressWildcards Plugin>`.

> [!TRAP]
> **"Reified works everywhere."** Only in inline functions, only when the caller knows the concrete type, and never from Java. A generic `class Repository<T>` cannot use `T::class` in its methods; pass a `KClass<T>` or `Class<T>` into the constructor, typically from a reified factory function.

> [!TRAP]
> **"`LiveData<List<Child>>` can be exposed as `LiveData<List<Parent>>`."** `LiveData` is a Java class and therefore invariant from Kotlin. `StateFlow<out T>` and `Flow<out T>` are covariant, so the equivalent works with flows.

## Interview questions

### Q1. What does it mean that Kotlin generic types are invariant by default? Why is that the right default?

Invariant means `Box<Dog>` and `Box<Animal>` are unrelated types, even though `Dog` is a subtype of `Animal`. You cannot pass one where the other is expected.

It is the only safe default for a type that both accepts and returns `T`. If `MutableList<Dog>` were a `MutableList<Animal>`, code holding it as animals could add a `Cat`, and code holding it as dogs would later read a `Cat` and crash. Java arrays made exactly that mistake: they are covariant, so `Object[] a = new String[1]; a[0] = 1;` compiles and throws `ArrayStoreException` at runtime. Kotlin arrays are invariant.

Safety is relaxed explicitly: `out` when the type only produces `T`, `in` when it only consumes it, or a projection at a single use site.

### Q2. Explain `out` and `in`. Where can `T` appear in each case?

`out T` makes the type **covariant**: `Source<Dog>` is a `Source<Animal>`. In exchange, `T` may appear only in out positions of non-private members: return types and `val` types. The type is a producer.

`in T` makes the type **contravariant**: `Sink<Animal>` is a `Sink<Dog>`. `T` may appear only in in positions: function parameters. The type is a consumer.

Standard library examples: `List<out E>`, `Flow<out T>`, `Sequence<out T>` and `Iterator<out T>` are producers. `Comparable<in T>`, `FlowCollector<in T>` and `Continuation<in T>` are consumers. Function types use both: `Function1<in P, out R>`. A good follow-up detail: `Comparator` on the JVM is a typealias for `java.util.Comparator`, a Java interface, so it is **invariant**; the stdlib gets contravariance at the use site instead, with signatures like `sortedWith(comparator: Comparator<in T>)`.

The compiler enforces positions, with a few exceptions: private members are not checked, constructor parameters are not positions, and `@UnsafeVariance` lets you override the check when you can prove safety, as `List.contains(element: @UnsafeVariance E)` does.

### Q3. Why can a Kotlin function taking `List<Number>` accept a `List<Int>`, when the equivalent Java method needs `List<? extends Number>`?

Because Kotlin's `List` is declared covariant once, at its declaration (`interface List<out E>`). Every use of `List<Number>` automatically accepts any `List` of a subtype. That is declaration-site variance.

Java has only use-site variance. `java.util.List<E>` is invariant and mutable, so each method that wants flexibility must write `List<? extends Number>` itself. Kotlin achieves the same flexibility by splitting the read-only `List<out E>` interface from `MutableList<E>`; both map to `java.util.List` at runtime.

When Kotlin is called from Java, the compiler emits `List<? extends Number>` for such parameters so Java callers get the same flexibility.

### Q4. Compare declaration-site variance, use-site variance and Java wildcards. What is PECS?

PECS is Joshua Bloch's rule for Java: **Producer Extends, Consumer Super**. If a parameter produces values for you, declare it `? extends T`. If it consumes values you give it, declare it `? super T`.

| Intent | Java | Kotlin |
| --- | --- | --- |
| producer | `? extends T` | `out T` (declaration or use site) |
| consumer | `? super T` | `in T` (declaration or use site) |
| unknown, read-only | `?` | `*` |

Declaration-site variance (`interface Source<out T>`) puts the rule on the type once. Use-site variance (`fun copy(from: Array<out Any>, to: Array<Any>)`) applies it to one parameter of an invariant type, like Java wildcards. Kotlin calls use-site variance **type projections**.

A typical Kotlin signature that uses both: `fun <T> copyInto(source: List<T>, destination: MutableList<in T>)`. The source needs no projection because `List` is already covariant; the destination is in-projected because `MutableList` is invariant.

### Q5. What is a star projection? What is the difference between `List<*>`, `List<Any?>` and `MutableList<*>`?

`Foo<*>` means "a `Foo` of some specific type that I do not know". It lets you work safely with any instantiation: reads return the upper bound, writes are forbidden.

- `List<*>` behaves like `List<out Any?>`. Since `List` is covariant, that is effectively the same as `List<Any?>` for reading.
- `MutableList<Any?>` is a list you can put anything into.
- `MutableList<*>` is a list of an unknown element type. You can read elements as `Any?` and call `removeAt` or `clear`, but you cannot `add`, because the parameter type is projected to `Nothing`.

Use star projections when the type argument does not matter to your code: `if (x is List<*>)`, `fun logSize(c: Collection<*>)`, `KClass<*>` in reflection. If you need to add elements, you need a real type parameter.

### Q6. What is type erasure? What can't you do because of it, and what information survives?

The JVM has no generic types at runtime. The compiler checks generics, then erases type arguments to their bounds in the bytecode and inserts casts where values come out. A `List<String>` object is just a `java.util.List`.

Consequences:

- For `x: Any`, `x is List<String>` does not compile; `x is List<*>` does. (If `x` is already a `Collection<String>`, the check is allowed, because only the `List` part needs testing.)
- `x as List<String>` is unchecked: it succeeds for any list and fails later when an element is used.
- `T::class`, `T()` and `arrayOf<T>()` are not possible inside a normal generic function.
- Two overloads that differ only in type arguments clash at the JVM level ("platform declaration clash"); `@JvmName` fixes it.

What survives is **declarations**: the class file's `Signature` attribute records the generic types of fields, method parameters, return types and supertypes, and Kotlin's `@Metadata` records Kotlin-specific type information. Reflection can read these, which is how Retrofit reads `suspend fun users(): List<User>` and how Gson's `TypeToken` captures `List<User>` through an anonymous subclass's generic supertype. Instances never carry type arguments, declarations do.

### Q7. How do reified type parameters work, and what are their limits?

A reified type parameter is available at runtime inside the function body, so you can write `x is T`, `T::class` and `typeOf<T>()`. It works only for `inline` functions: the compiler copies the function body into each call site and, at that point, knows the concrete type argument, so it substitutes it. `inline fun <reified T> Any?.isA() = this is T` becomes a plain `instanceof String` at a call site with `T = String`.

Limits:

- Only inline functions and inline property accessors.
- The caller must know the type: a concrete type or another reified parameter. A non-inline generic function cannot pass its erased `T` to a reified function.
- Not callable from Java.
- `T::class` erases type arguments (`List<String>` gives `List::class`). `typeOf<T>()` keeps them as a `KType`.
- The body is duplicated at every call site, so keep it small and delegate the heavy work to a non-inline function that takes a `KClass<T>`, `Class<T>` or `KType`.

> [!SENIOR]
> A senior answer names the pattern used by `viewModels<VM>()`, `serializer<T>()` and `Json.decodeFromString<T>()`: a thin reified inline entry point that captures the type and calls a non-inline implementation with an explicit type token. It gives callers a clean API without bloating every call site.

### Q8. Gson returns `LinkedTreeMap` objects instead of `User`s. What happened and how do you fix it?

The code probably did `gson.fromJson(json, List::class.java)` or, inside a reified helper, `fromJson(json, T::class.java)` with `T = List<User>`. Both pass the raw `List` class: the element type is erased. Gson has no idea the elements should be `User`, so it builds generic maps. Nothing fails at parse time. The `ClassCastException` comes later when an element is used as a `User`.

Fixes:

- Pass a full `Type`: `object : TypeToken<List<User>>() {}.type`. The anonymous subclass records `TypeToken<List<User>>` as its generic superclass, which survives erasure.
- In a reified helper, `object : TypeToken<T>() {}` works because the anonymous object is regenerated at each call site with the concrete type.
- For release builds, keep the `Signature` attribute and `TypeToken` subclasses in R8 rules, or the token loses its type argument.
- Better long term: kotlinx.serialization or Moshi with codegen, which resolve types at compile time (kotlinx.serialization's reified `decodeFromString<T>()` uses `typeOf<T>()` and a generated serializer).

### Q9. Why does this not compile, and what are the fixes?

```kotlin
fun ids(items: List<String>): String = items.joinToString()
fun ids(items: List<Int>): String = items.joinToString()
```

Both functions erase to `ids(java.util.List): String`, so the JVM would see two methods with the same name and descriptor: "platform declaration clash".

Fixes: give one a different JVM name with `@JvmName("intIds")` (Kotlin callers still call `ids(...)`, overload resolution happens at compile time on full types), rename the function, or make it generic (`fun <T> ids(items: List<T>)`) if the behaviour is truly the same.

### Q10. What is `@UnsafeVariance`, and why does `List<out E>` have `contains(element: E)`?

A covariant type parameter may not appear in parameter positions. But `List<out E>` needs `contains(element: E)` and `indexOf(element: E)`. These functions only compare the argument with existing elements; they never store it. So the declaration is `fun contains(element: @UnsafeVariance E): Boolean`, telling the compiler to skip the variance check for that position.

It is safe here because comparison through `equals` works for any object. It would be unsafe in a method that stores the argument, because a `List<Animal>` view of a `List<Dog>` could then insert a `Cat`. Use the annotation rarely and only with an argument like this.

### Q11. What is a definitely non-nullable type `T & Any`, and when do you use it?

For a type parameter `T` with a nullable bound, `T & Any` is the non-null version of `T`. It is stable since Kotlin 1.7.

Use cases:

- Overriding or implementing Java generic methods whose parameter or return is annotated `@NotNull T`: Kotlin can now express that precisely.
- Helper functions that accept a possibly-null `T` and return a guaranteed non-null value: `fun <T> T.orThrow(message: String): T & Any = this ?: error(message)`.

For a standalone function, `fun <T : Any> T?.orThrow(message: String): T` does the same job and was the usual idiom before. It does not help when `T` belongs to a class or a Java method you are overriding and cannot be bounded by `Any`: that is the case `T & Any` was added for.

### Q12. What role does `Nothing` play in generic APIs? Why can `emptyList()` return a shared instance?

`Nothing` is the bottom type: a subtype of every type, with no values. Combined with covariance it lets one value fit every type argument.

`emptyList()` returns a single shared `EmptyList` object typed as `List<Nothing>`. Because `List` is covariant and `Nothing` is a subtype of `User`, `List<Nothing>` is a `List<User>`. No allocation per call, no cast.

The same trick shapes result types: `data class Failure<out E>(val error: E) : Outcome<Nothing, E>` is an `Outcome<User, E>` and an `Outcome<Order, E>` at once, so `map` and `flatMap` can return `this` for failures without casts. Without `out` on `Outcome`, none of this works.

### Q13. How should a ViewModel expose state, from a variance point of view? Why is `MutableStateFlow` invariant?

Expose the read-only, covariant type and keep the mutable, invariant one private:

```kotlin
private val _state = MutableStateFlow<UiState>(UiState.Loading)
val state: StateFlow<UiState> = _state.asStateFlow()
```

`StateFlow<out T>` is covariant, which also lets you expose a more specific internal type as a general one. `MutableStateFlow<T>` must be invariant because it accepts `T` (`value` setter, `emit`, `compareAndSet`) and returns `T`. If it were covariant, a `MutableStateFlow<Loaded>` seen as `MutableStateFlow<UiState>` could be given an `Error` state.

`LiveData<T>` is a Java class, so from Kotlin it is invariant: a `LiveData<Child>` is not a `LiveData<Parent>`. Combined with the public `setValue` on `MutableLiveData`, this is one of the small reasons teams standardised on `StateFlow`. Kotlin 2.4's explicit backing fields can remove the `_state` duplication; the Modern Kotlin topic shows the syntax.

### Q14. How does Kotlin generate Java signatures for generic parameters? Why does Dagger fail to find `Set<? extends Plugin>`?

For parameters whose types use declaration-site variant classes (such as `List`, `Set`, `Map` values, `Flow`), Kotlin emits Java wildcards so Java callers get the same flexibility Kotlin callers have: a parameter `Set<Plugin>` becomes `Set<? extends Plugin>`. Return types get no wildcards. Final type arguments such as `String` get no wildcard because no subtype exists.

Dagger matches binding keys literally. The multibinding provides `Set<Plugin>`, the constructor asks for `Set<? extends Plugin>`, and the graph fails with a missing binding. Fix it with `Set<@JvmSuppressWildcards Plugin>`, or annotate the whole parameter, class or file with `@JvmSuppressWildcards`. The same applies to `Map<String, Provider<ViewModel>>` style injections.

### Q15. Retrofit, Moshi and Room all depend on generic types. How do they work despite erasure, and what does R8 have to do with it?

There are two strategies.

**Reflection on declarations.** Retrofit reads your interface methods' generic return types with `Method.getGenericReturnType()`; for `suspend` functions it reads the type argument of the trailing `Continuation` parameter. Gson reads `TypeToken` supertypes. These depend on the `Signature` attribute in the class file.

**Code generation.** Room (KSP), Moshi codegen and kotlinx.serialization generate code at compile time, when full types are known, so the generated code does not depend on `Signature` attributes.

R8 matters for the first strategy. In full mode, the `Signature` attribute is kept only for classes, methods and fields matched by keep rules, and optimisations such as class merging and argument removal can drop it. Libraries ship consumer keep rules for their own needs (Retrofit keeps the signatures of your service interfaces and `Continuation`), but your own reflective code needs its own rules. The symptom is classic: works in debug, crashes in release.

> [!SENIOR]
> Senior signal: prefer compile-time code generation on Android because it is R8-friendly, faster at startup (no reflection) and fails at build time. Back it with a release-build smoke test in CI that exercises serialisation paths, because no unit test running on the JVM sees R8's output.

### Q16. Explain recursive generics. When is a self-referencing bound like `Builder<T : Builder<T>>` useful in Kotlin, and when is it overkill?

A recursive bound refers to the type parameter itself, for example `fun <T : Comparable<T>> max(a: T, b: T)`: `T` must be comparable to its own type. `Enum<E : Enum<E>>` uses the same trick so that `compareTo` takes the same enum type.

The "self type" pattern `abstract class Builder<T : Builder<T>>` lets base-class methods return the subclass type for fluent chains: `fun name(n: String): T`. Kotlin has no self type, so this is the workaround, and it is common in Java builders.

In Kotlin it is usually overkill. Named and default arguments replace most builders, and `apply { }` gives fluent configuration on any type without generic gymnastics. I keep recursive bounds for genuine "comparable to itself" constraints and for interop with Java libraries that use them.

### Q17. You need `T::class` inside a generic class, for example a `PreferenceStore<T>` or a `JsonCache<T>`. How do you design it?

A class cannot have reified type parameters, because only inline functions are inlined. The standard design:

1. Take the type as a constructor parameter: `class JsonCache<T : Any>(private val type: KType, private val json: Json)` (or `KClass<T>`, `Class<T>`, a `KSerializer<T>`).
2. Provide a reified inline factory so callers never write the token:

```kotlin
class JsonCache<T>(private val serializer: KSerializer<T>, private val json: Json) {
    fun encode(value: T): String = json.encodeToString(serializer, value)
    fun decode(text: String): T = json.decodeFromString(serializer, text)
}

inline fun <reified T> jsonCache(json: Json = Json): JsonCache<T> = JsonCache(serializer<T>(), json)

val cache = jsonCache<List<User>>()   // full type captured once, at the call site
```

Passing a `KSerializer<T>` is better than a `KClass<T>` because it keeps type arguments (`List<User>`) and needs no reflection. This is also how `viewModels<VM>()` works: a reified entry point that passes `VM::class` into a non-inline `ViewModelLazy`.

### Q18. Design a generic data layer API. How generic should a repository be?

Generic where the **mechanics** repeat, specific where the **business rules** live.

Good generic pieces: a result type (`Outcome<out T, out E>`), a cache abstraction (`CachedSource<K, V>` with read, fetch and write functions), a paging or refresh policy, a base DAO for shared write methods, mappers between layers. These have the same shape for every entity and benefit from one tested implementation.

Bad generic pieces: a `Repository<T, ID>` with `getAll`, `getById`, `save`, `delete` for every entity. Real repositories differ: orders have a sync policy, users have auth rules, messages have pagination and ordering. A one-size base class leaks irrelevant operations (`delete` on read-only data), pushes `when (T::class)` checks into the base, and makes every change touch every feature.

Variance in the API: return `Flow<List<Order>>` and `Outcome<Order, DataError>` (covariant producers), take parameters as plain types, keep mutable state holders private.

> [!SENIOR]
> Frame it as a team decision: a generic abstraction must earn its place by removing real duplication across at least three call sites, and it should be easy to bypass. In review I ask "what would the specific version look like?" If it is shorter and clearer, the generic one goes.

## Problem solving

### Problem 1: A type-safe heterogeneous container

Many Android APIs store values of different types under typed keys: `CreationExtras.Key<T>`, `CoroutineContext.Key<E>`, Compose's `CompositionLocal<T>`. Implement `TypedBag` where `bag[key]` returns the key's type without casts at the call site, and setting a value of the wrong type does not compile.

```kotlin
val UserId = Key<String>("userId")
val RetryCount = Key<Int>("retryCount")

val bag = TypedBag()
bag[UserId] = "u-42"
bag[RetryCount] = 3
// bag[RetryCount] = "three"   // must not compile
val id: String? = bag[UserId]
```

#### Solution

```kotlin
// Identity equality on purpose: two keys with the same name are still different keys,
// exactly like CoroutineContext.Key objects.
class Key<T : Any>(val name: String) {
    override fun toString(): String = "Key($name)"
}

class TypedBag {
    private val values = HashMap<Key<*>, Any>()

    operator fun <T : Any> set(key: Key<T>, value: T) {
        values[key] = value
    }

    // The only unchecked cast in the design, and it is safe: set() is the only writer,
    // and it guarantees the value stored under Key<T> is a T.
    @Suppress("UNCHECKED_CAST")
    operator fun <T : Any> get(key: Key<T>): T? = values[key] as T?

    fun <T : Any> require(key: Key<T>): T = get(key) ?: error("Missing $key")
}
```

How it works: the key carries the type argument at compile time, and the generic `set` and `get` tie the value type to the key type. Erasure means the map stores `Any`, so one unchecked cast is unavoidable, but it is encapsulated and provably safe because writes go through the typed `set`. Operations are O(1) average. Using identity equality for keys avoids two modules accidentally sharing a key by name.

### Problem 2: What compiles?

For each line, say whether it compiles and why.

```kotlin
open class Animal
class Dog : Animal()

val a: List<Animal> = listOf(Dog())                         // 1
val b: MutableList<Animal> = mutableListOf<Dog>()            // 2
val c: Comparator<Dog> = compareBy<Animal> { it.hashCode() } // 3
val d: Array<Any> = arrayOf("x")                             // 4
val e: Array<out Any> = arrayOf("x", "y").also { }           // 5
val toDog: (Animal) -> Dog = { Dog() }
val f: (Dog) -> Animal = toDog                               // 6
fun g(list: MutableList<*>) { list.add(1) }                  // 7
fun <T> h(x: Any) = x is T                                   // 8
inline fun <reified T> i(x: Any) = x is T                    // 9
```

#### Solution

1. Compiles. `List<out E>` is covariant.
2. Does not compile. `MutableList<E>` is invariant. (Note: `mutableListOf<Dog>()` has an explicit type argument, so the expected type cannot change the inference.)
3. Does not compile on the JVM. `Comparator` is a typealias for `java.util.Comparator`, a Java interface, and Java types are invariant from Kotlin. A comparator of `Animal` can still sort dogs wherever the parameter is use-site projected, as in `dogs.sortedWith(byAnimal)`, because `sortedWith` takes `Comparator<in T>`. The same line with `Comparable` would work, since `kotlin.Comparable<in T>` is declared contravariant.
4. Compiles, but only because of inference: with the expected type `Array<Any>`, `arrayOf` infers `T = Any`. Writing `val d: Array<Any> = arrayOf<String>("x")` would not compile, since arrays are invariant.
5. Compiles. `Array<String>` is an `Array<out Any>` through an out-projection; you can read `Any` but cannot set elements.
6. Compiles. `(Animal) -> Dog` is a subtype of `(Dog) -> Animal`: parameters are contravariant, return types covariant.
7. Does not compile. `MutableList<*>` projects `add`'s parameter to `Nothing`.
8. Does not compile. `T` is erased: "cannot check for instance of erased type".
9. Compiles. Reified `T` is substituted at each call site.

### Problem 3: A reified, R8-safe JSON helper with a typed cache

Write a helper that parses a cached JSON response for any type, including generic types such as `List<Order>`, caches the decoded value per type and key, and is safe under R8 full mode.

#### Solution

```kotlin
import kotlin.reflect.KType
import kotlin.reflect.typeOf
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.serializer

class DecodedCache(private val json: Json) {
    // Cache key includes the full KType, so List<Order> and List<User> never collide
    private data class Entry(val type: KType, val key: String)
    private val cache = HashMap<Entry, Any?>()

    @PublishedApi
    internal fun <T> decode(type: KType, serializer: KSerializer<T>, key: String, raw: String): T {
        @Suppress("UNCHECKED_CAST")
        return synchronized(cache) {
            cache.getOrPut(Entry(type, key)) { json.decodeFromString(serializer, raw) } as T
        }
    }

    // Thin reified entry point: captures the full type once, delegates to a non-inline body
    inline fun <reified T> get(key: String, raw: String): T =
        decode(typeOf<T>(), serializer<T>(), key, raw)
}

// Usage: val orders: List<Order> = decodedCache.get("orders:page1:$etag", body)
// Order must be annotated @Serializable.
```

Why it is R8-safe: `serializer<T>()` resolves the generated serializer at compile time from the reified type, so no runtime generic signature is needed. The serialization plugin and library ship the keep rules for generated serializers. The design also shows the standard reified pattern: a small inline function that captures `typeOf<T>()` and `serializer<T>()`, and a non-inline `@PublishedApi internal` implementation so the inlined body stays tiny. The unchecked cast is safe because each cache entry is keyed by the same `KType` that produced it. `raw` is decoded only on a miss, so `key` must change when the body changes (include an ETag or version), and a real cache needs a size limit. Lookup is O(1) average; the `synchronized` block keeps it thread-safe but also serialises decoding, so call it off the main thread. A `ConcurrentHashMap` (which cannot store `null`) would be the next step if contention showed up in a trace.

## Recap

- Generic types are invariant by default; `out` makes a producer covariant, `in` makes a consumer contravariant, and the compiler checks positions (private members excepted, `@UnsafeVariance` as an escape hatch).
- Use-site projections (`Array<out T>`, `MutableList<in T>`) are Kotlin's equivalent of Java wildcards; PECS maps to `out` and `in`.
- `Foo<*>` reads as the upper bound and forbids writes; `MutableList<*>` is not `MutableList<Any?>`.
- Kotlin emits Java wildcards for variant parameter types; use `@JvmSuppressWildcards` for Dagger and Hilt multibindings.
- Erasure removes type arguments from instances, not from declarations; `Signature` attributes power Retrofit and Gson `TypeToken`, and R8 can strip them.
- Reified parameters work only in inline functions, at call sites with known types; `typeOf<T>()` keeps type arguments, `T::class` does not.
- Keep reified functions thin and delegate to a non-inline implementation taking a `KType`, `KClass` or `KSerializer`.
- `T & Any` expresses "this `T`, but non-null"; `Nothing` plus `out` lets `emptyList()` and `Failure` fit every type.
- Expose `StateFlow<out T>`, keep `MutableStateFlow<T>` private; `LiveData` is invariant from Kotlin.
- Make the data layer generic in mechanics (results, caches, base DAOs), specific in business rules.
