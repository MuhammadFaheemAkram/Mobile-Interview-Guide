---
title: Java & Kotlin Interop
summary: "How Java and Kotlin see each other in one codebase: platform types and nullability annotations, the JVM annotations that shape Kotlin APIs for Java callers, statics, properties, wildcards, SAM conversions, lambdas, suspend functions and a migration strategy for mixed codebases."
level: advanced
tags: [android, kotlin, java, interop, jvm-annotations, nullability, platform-types, migration]
checked: 2026-12-23
---

## Overview

Kotlin was designed to live in Java codebases, and on Android it still does: Java modules that nobody has migrated, Java SDKs, the Android framework itself (written in Java), and annotation processors that read your code through Java's eyes. Interop works well, but it is not free. Each direction has rules that change the shape of APIs, and most of the bugs at the boundary are about nullability, statics and generics.

Interviewers ask about interop for two reasons. It shows whether you understand what Kotlin compiles to, rather than only its syntax. And it is a daily concern for anyone leading a migration or publishing a library: "Why does Java have to write `Companion`?", "What is a platform type and where does the NPE happen?", "Why does Hilt say a `Set<Plugin>` binding is missing?", "How do you call a suspend function from Java?", "Why did `@JvmOverloads` break my custom View's style?".

This page owns the boundary between the languages. Language basics are in the Kotlin section, Java reading skills in **Java Essentials for Kotlin Developers**, generics variance in depth in **Generics, Variance & Reified Types** and **Java Collections, equals/hashCode & Generics**, and coroutine wrapping of callback APIs in **Callbacks, RxJava & Coroutine Interop**.

## How it works under the hood

### One module, two compilers

In a module with both languages, the Kotlin compiler runs first. It parses the Java sources itself (only their declarations) so Kotlin code can reference Java classes, and emits class files. Then `javac` compiles the Java sources with the Kotlin class files on its classpath. That is why Java sees Kotlin only as bytecode: names, signatures and annotations as compiled, not Kotlin source concepts like default arguments or properties.

```mermaid
flowchart LR
  KS["Kotlin sources"] --> KC["Kotlin compiler K2"]
  JS["Java sources"] -->|"declarations only"| KC
  KC --> KCL["Kotlin class files"]
  JS --> JC["javac"]
  KCL -->|"on classpath"| JC
  JC --> JCL["Java class files"]
  KCL --> D8["D8 or R8"]
  JCL --> D8
  D8 --> DEX["DEX"]
```

Annotation processing adds a wrinkle. kapt has to generate Java stubs of your Kotlin code so Java annotation processors can read it, which costs a full extra pass; kapt is in maintenance mode and KSP, which reads Kotlin and Java symbols directly, is the default choice for Hilt, Room and Moshi codegen. Since AGP 9 uses built-in Kotlin, a module just has Kotlin sources alongside Java with no extra plugin.

### Java seen from Kotlin: platform types

A Java type has no nullability information unless it is annotated. Kotlin represents such types as **platform types**, written `String!` in IDE hints and error messages. They cannot be written in source. A platform type can be used as nullable or non-null; the compiler does not complain either way, and responsibility moves to you.

Where the NPE happens depends on how you use the value:

| Kotlin code | What the compiler inserts | Where a `null` crashes |
| --- | --- | --- |
| `val name: String = user.getName()` | A null check at the assignment | Immediately, at the boundary, with "must not be null" |
| `val name = user.getName()` then `name.length` | Nothing, `name` stays `String!` | Later, at the use site, as a plain NPE |
| `val name: String? = user.getName()` | Nothing | Never: you must handle `null` |
| `user.getName().length` | Nothing | At the call, as a plain NPE |

The rule I teach: at the Java boundary, always declare the Kotlin type explicitly. Inferring a platform type spreads the uncertainty through your code and moves the crash away from its cause.

Collections and arrays get richer platform notations: `(Mutable)List<String!>!` means the list may be mutable or read-only and nullable or not, and so may its elements. `Array<(out) String!>!` is a Java `String[]`.

### Nullability annotations

When Java code carries nullability annotations, Kotlin turns platform types into real `String` or `String?` types. Kotlin recognises many annotation families:

| Family | Package | Default Kotlin treatment |
| --- | --- | --- |
| JSpecify | `org.jspecify.annotations` | Errors (strict by default since Kotlin 2.1.0) |
| JetBrains | `org.jetbrains.annotations` | Errors |
| AndroidX and Android | `androidx.annotation`, `android.annotation`, `android.support.annotation` | Errors |
| JSR-305 | `javax.annotation` | `@Nonnull`, `@Nullable` and `@CheckForNull` used directly: errors. Package or class defaults and custom nicknames: warnings (`-Xjsr305` changes it) |
| Others | FindBugs, Eclipse, Lombok, RxJava 3, Vert.x | Recognised; level configurable |

The report level of any family can be changed with `-Xnullability-annotations=@<package>:strict|warn|ignore`. JSpecify also has `@NullMarked`, which makes every unannotated type in a package or class non-null, so you annotate only the exceptions with `@Nullable`. That is the most efficient way to make a Java module Kotlin-friendly.

The Android SDK's `android.jar` carries nullability annotations on platform APIs. When annotations are newly added in an SDK, they are first surfaced as warnings (via the `@RecentlyNullable` and `@RecentlyNonNull` forms), so an SDK update does not suddenly break compilation, and become errors in a later SDK.

### Runtime null checks Kotlin inserts

Kotlin cannot trust Java callers either. For every non-private function with non-null parameters, the compiler inserts `Intrinsics.checkNotNullParameter(param, "name")` at the start. A Java caller passing `null` gets a `NullPointerException` naming the parameter, at the call, rather than a corrupted object later. Similar checks guard values assigned from platform-typed expressions.

The checks are cheap. Some teams strip them in release builds with the compiler flags `-Xno-param-assertions` and `-Xno-call-assertions`, or let R8 remove them. That trades a clear crash at the boundary for an unclear crash further in, so I do it only after measuring a real cost.

### Kotlin seen from Java: what each construct compiles to

| Kotlin | What Java sees | Annotation that changes it |
| --- | --- | --- |
| `var name: String` in a class | `getName()`, `setName(String)`, private field | `@JvmField` exposes the field, `@get:JvmName` renames |
| `val isActive: Boolean` | `isActive()` (setter would be `setActive`) | `@get:JvmName` |
| Top-level `fun parse()` in `Money.kt` | `MoneyKt.parse()` static method | `@file:JvmName("Money")` |
| Extension `fun String.slug()` | `static String slug(String receiver)` in the file class | none |
| `object Registry { fun get() }` | `Registry.INSTANCE.get()` | `@JvmStatic` gives `Registry.get()` |
| `companion object { fun create() }` | `Foo.Companion.create()` | `@JvmStatic` gives `Foo.create()` |
| `const val MAX = 3` (top-level or companion) | `public static final int MAX` | none needed |
| `fun load(id: String, force: Boolean = false)` | `load(String, boolean)` only, plus synthetic `load$default` | `@JvmOverloads` generates `load(String)` |
| `fun read(): Bytes` that throws `IOException` | No `throws` clause | `@Throws(IOException::class)` |
| `internal fun reset()` | `public` method named `reset$<module name>` (class members only; a top-level function keeps its name) | `@PublishedApi` (for inline use) or change visibility |
| `fun fail(): Nothing` | Returns `Void` | none |
| `(String) -> Unit` parameter | `Function1<? super String, Unit>` | Prefer a `fun interface` for Java callers |
| `suspend fun user(id: String): User` | `Object user(String, Continuation<? super User>)` | Wrap it, see below |
| `value class UserId(val raw: String)` parameter | Function name mangled with a hash, not callable from Java | `@JvmExposeBoxed` (experimental, Kotlin 2.2+) |
| `fun f(list: List<Base>)` with open `Base` | `f(List<? extends Base>)` | `@JvmSuppressWildcards` |

A few details behind the table:

- **Properties.** The getter is `get` plus the capitalised name, except names starting with `is`, which keep the name for the getter and replace `is` with `set` for the setter. `val hasAccess` becomes `getHasAccess()`, which surprises Java readers.
- **`@JvmField`** works only on non-private properties with a backing field that are not `open`, `override`, `const` or delegated. `lateinit` properties are already exposed as fields with the setter's visibility.
- **`@JvmStatic`** in a companion generates a static method on the outer class **and** keeps the instance method on `Companion`. In a named `object`, it makes the method static on that class.
- **`@JvmOverloads`** generates one overload per defaulted parameter, each dropping that parameter and all to its right. It cannot be used on abstract or interface methods. A class whose constructor parameters all have defaults already gets a public no-arg constructor.
- **`@JvmName`** also resolves erasure clashes: `fun List<String>.total()` and `fun List<Int>.total()` have the same JVM signature, so one must be renamed with `@JvmName("totalInt")`. Kotlin callers still see one name.
- **`@file:JvmMultifileClass`** lets several files share one facade class name.
- **`@JvmSynthetic`** hides a member from Java entirely, useful for Kotlin-only overloads of a Java-facing API.
- **Interfaces with default bodies** compile to Java default methods (`-jvm-default=enable` is the default mode in current Kotlin), with compatibility `DefaultImpls` kept for older Kotlin callers.

### Generics and wildcards at the boundary

Kotlin has declaration-site variance: `List<out E>`, `Comparable<in T>`. Java has only use-site wildcards. When a Kotlin signature crosses to Java, the compiler emits wildcards so Java callers get the flexibility Kotlin callers have:

- In **parameter** positions, a covariant type argument becomes `? extends`, a contravariant one `? super`: `fun total(items: List<Product>)` becomes `total(List<? extends Product>)` if `Product` is open or an interface.
- **Return** types never get wildcards, because forcing callers to deal with `? extends` in results is unpleasant.
- **Final** covariant type arguments get no wildcard: `List<String>` stays `List<String>`, since nothing can extend `String`.
- `@JvmSuppressWildcards` removes wildcards (on a type argument, a parameter, a function or a whole class), and `@JvmWildcard` forces one.

This matters most for code generators that match types exactly. Dagger and Hilt compare Java types including wildcards, so an injected `Set<Plugin>` (where `Plugin` is an interface) is seen as `Set<? extends Plugin>`, which does not match the `Set<Plugin>` multibinding. The fix is `Set<@JvmSuppressWildcards Plugin>`. The same applies to the classic `Map<Class<out ViewModel>, @JvmSuppressWildcards Provider<ViewModel>>` in pre-Hilt ViewModel factories.

### SAM conversions and lambdas, both directions

```mermaid
flowchart TD
  A["Kotlin lambda"] -->|"auto SAM conversion"| B["Java single-method interface: Runnable, OnClickListener"]
  A -->|"auto, only if declared fun interface"| C["Kotlin interface"]
  D["Java lambda"] -->|"always: any single abstract method interface"| B
  D -->|"always, fun interface or not"| C
  D -->|"works, but must return Unit.INSTANCE"| E["Kotlin function type: Function1"]
```

- Kotlin to Java interfaces: a Kotlin lambda converts automatically to any Java functional interface. Overloads sometimes need the explicit form, `Runnable { ... }`.
- Kotlin to Kotlin interfaces: only `fun interface` types get lambda conversion. A plain Kotlin interface with one method must be implemented with `object : Listener { ... }`.
- Java to anything: Java lambdas target any interface with one abstract method, Kotlin or Java, `fun` or not. Java does not know about the `fun` modifier.
- Java to Kotlin function types: `(String) -> Unit` is the interface `kotlin.jvm.functions.Function1`. A Java lambda works, but it must `return Unit.INSTANCE;`, which is why Android's Kotlin-Java interop guide recommends a `fun interface` instead of a `Unit`-returning function type for APIs meant for Java callers.

On the bytecode side, Kotlin 2.x compiles lambdas and SAM conversions with `invokedynamic` by default (like Java), and D8 desugars those call sites into small classes for ART.

### Suspend functions from Java

A suspend function compiles to a normal method with an extra last parameter, `Continuation<? super T>`, and a return type of `Object`. The method either returns the result directly or returns the special marker `COROUTINE_SUSPENDED` and later calls `continuation.resumeWith(result)`. The details are in **Coroutines Under the Hood**.

Java can technically implement a `Continuation` and call it, but it should not: it bypasses structured concurrency, cancellation and dispatchers. The right approach is to give Java a non-suspending wrapper:

| Wrapper | Library | Android notes |
| --- | --- | --- |
| `ListenableFuture<T>` via `scope.future { }` | `kotlinx-coroutines-guava` | Works on every API level; AndroidX (WorkManager, CameraX) already uses `ListenableFuture` |
| `CompletableFuture<T>` via `scope.future { }` | `kotlinx-coroutines-core` (`kotlinx.coroutines.future`) | `CompletableFuture` needs API 24 |
| Callback plus a cancellation handle | Your own code | Simplest for app-internal Java callers |
| `Single<T>` via `rxSingle { }` | `kotlinx-coroutines-rx3` | When the Java side already uses RxJava |

Whichever you choose, the wrapper needs a scope with a defined lifetime (not `GlobalScope`), must propagate cancellation from the Java handle to the coroutine, and must decide which thread delivers the result.

### Flow and other Kotlin types from Java

`Flow` is an interface with a suspend `collect`, so Java cannot collect it. Options: expose a callback subscription that returns a `Closeable` or a `Cancellable`, convert to `LiveData` with `asLiveData()` for Java UI code, or to RxJava with `asFlowable()`. `StateFlow.value` is a plain property and is readable from Java as `getValue()`, which helps for snapshots.

Kotlin's read-only `List` is a `java.util.List` at run time. Java callers see a mutable interface and can call `add`: depending on the implementation they get `UnsupportedOperationException` or, worse, they mutate a list your Kotlin code assumed was stable. Return defensive copies or truly immutable collections from APIs that Java code consumes.

Data classes look like ordinary Java classes with getters, `equals`, `hashCode`, `toString`, `componentN()` methods and a `copy` method that requires **every** argument (no defaults in Java). Sealed classes appear as abstract classes with subclasses, so Java has no exhaustive `switch` over them unless you use Java 21 pattern matching and compile the Kotlin side for JVM target 17 or higher, which is not something to rely on in Android Java code.

### Keywords, names and Class objects

- Java identifiers that are Kotlin keywords need backticks in Kotlin: Mockito's `` `when`(...) ``, Hamcrest's `` `is`(...) ``. Android's interop guide asks Java authors to avoid hard keywords as names for this reason.
- `Foo::class` is a `KClass`; Java APIs want `Foo::class.java`. From Java, `JvmClassMappingKt.getKotlinClass(Foo.class)` goes the other way.
- Kotlin cannot call a Java static method through an instance, and Java statics on mapped types (`Integer.toHexString`) need the fully qualified Java name from Kotlin: `java.lang.Integer.toHexString(255)`.

### A migration strategy for a mixed codebase

```mermaid
flowchart LR
  S1["Annotate Java APIs: JSpecify NullMarked"] --> S2["New code only in Kotlin"]
  S2 --> S3["Convert leaves: models, utils, tests"]
  S3 --> S4["Convert layers bottom-up: data, domain, UI"]
  S4 --> S5["Keep Java callers working with Jvm annotations"]
  S5 --> S6["Remove Jvm annotations when last Java caller is gone"]
```

The first step does the most for safety: annotating the Java code that Kotlin calls turns thousands of platform types into checked types without touching the Java behaviour. The Jvm annotations are scaffolding: they keep old Java callers compiling while modules migrate, and they are noise once no Java is left.

## Code examples

### A Kotlin API designed for Java callers

```kotlin
@file:JvmName("Payments")   // Java calls Payments.formatAmount(...), not PaymentsKt

package com.example.payments

import java.io.IOException

const val MAX_RETRIES = 3   // public static final int, no annotation needed

@JvmOverloads
fun formatAmount(cents: Long, currency: String = "EUR", showSymbol: Boolean = true): String =
    buildString {
        require(cents >= 0) { "refunds need their own formatting" }
        if (showSymbol) append(currency).append(' ')
        append(cents / 100).append('.').append((cents % 100).toString().padStart(2, '0'))
    }

class PaymentClient private constructor(
    @JvmField val baseUrl: String,     // Java reads client.baseUrl as a field
    private val timeoutMs: Long,
) {
    // Java: client.isConnected()
    var isConnected: Boolean = false
        private set                   // a public setter would be setConnected(...)

    @Throws(IOException::class)       // Java's catch (IOException e) compiles
    fun charge(cents: Long): Receipt {
        if (!isConnected) throw IOException("not connected")
        return Receipt(id = "r-1", cents = cents)
    }

    fun interface Listener {          // Java and Kotlin callers can both pass lambdas
        fun onReceipt(receipt: Receipt)
    }

    companion object {
        @JvmStatic                    // Java: PaymentClient.create(url)
        @JvmOverloads
        fun create(baseUrl: String, timeoutMs: Long = 10_000): PaymentClient =
            PaymentClient(baseUrl, timeoutMs)
    }
}

data class Receipt(val id: String, val cents: Long)
```

```java
// Java call site after the annotations.
PaymentClient client = PaymentClient.create("https://pay.example.com");
String label = Payments.formatAmount(1999);                    // "EUR 19.99"
int retries = Payments.MAX_RETRIES;
String url = client.baseUrl;                                   // field, thanks to @JvmField

try {
    Receipt receipt = client.charge(1999);
    Receipt copy = receipt.copy(receipt.getId(), 2999);        // copy needs every argument in Java
} catch (IOException e) {
    // reachable only because of @Throws
}

PaymentClient.Listener listener = receipt -> Log.d("Pay", receipt.toString());
```

Without the annotations, the same Java code would read `PaymentsKt.formatAmount(1999, "EUR", true)`, `PaymentClient.Companion.create(url, 10_000)`, `client.getBaseUrl()`, and would have to catch `Exception`.

### Nullability annotations that make Java safe to call

```java
// package-info.java: everything in this package is non-null unless marked @Nullable.
@NullMarked
package com.example.legacy.profile;

import org.jspecify.annotations.NullMarked;
```

```java
package com.example.legacy.profile;

import org.jspecify.annotations.Nullable;

public final class ProfileStore {
    public String displayName(String userId) { return "..."; }   // non-null in and out
    public @Nullable String avatarUrl(String userId) { return null; }
}
```

```kotlin
fun render(store: ProfileStore, userId: String) {
    val name: String = store.displayName(userId)   // real String, no platform type
    val avatar = store.avatarUrl(userId)           // String?: the compiler forces a null check
    avatar?.let { loadImage(it) }
    // store.displayName(null) does not compile: JSpecify mismatches are errors since Kotlin 2.1.0
}

private fun loadImage(url: String) { /* ... */ }
```

### Wildcards and Hilt multibindings

```kotlin
interface StartupPlugin { fun run() }

@Module
@InstallIn(SingletonComponent::class)
abstract class PluginModule {
    @Binds @IntoSet abstract fun analytics(impl: AnalyticsPlugin): StartupPlugin
    @Binds @IntoSet abstract fun crash(impl: CrashPlugin): StartupPlugin
}

class AnalyticsPlugin @Inject constructor() : StartupPlugin { override fun run() {} }
class CrashPlugin @Inject constructor() : StartupPlugin { override fun run() {} }

// Broken: Java sees Set<? extends StartupPlugin>, which does not match the Set<StartupPlugin>
// multibinding, so Dagger reports a missing binding.
class BrokenRunner @Inject constructor(private val plugins: Set<StartupPlugin>)

// Fixed: no wildcard is generated for this type argument.
class StartupRunner @Inject constructor(
    private val plugins: Set<@JvmSuppressWildcards StartupPlugin>,
) {
    fun runAll() = plugins.forEach { it.run() }
}
```

### Calling a suspend function from Java

```kotlin
class UserRepository(private val api: UserApi) {
    suspend fun user(id: String): User = api.fetchUser(id)
}

/**
 * Java-facing facade. The scope is owned by the facade, so work stops when close() is called.
 */
class UserRepositoryJava(
    private val repository: UserRepository,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) : Closeable {

    // Option 1: ListenableFuture, works on every API level. Cancelling the future cancels the coroutine.
    fun userFuture(id: String): ListenableFuture<User> =
        scope.future { repository.user(id) }

    // Option 2: a callback and a cancellation handle, no extra library for the Java side.
    // kotlin.Result is an inline value class and is awkward from Java, so use a plain sealed type.
    sealed interface Outcome<out T> {
        data class Success<T>(val value: T) : Outcome<T>
        data class Failure(val error: Throwable) : Outcome<Nothing>
    }

    fun interface Callback<T> {
        fun onResult(outcome: Outcome<T>)
    }

    fun interface Cancellable {
        fun cancel()
    }

    fun user(id: String, callback: Callback<User>): Cancellable {
        val job = scope.launch {
            val outcome: Outcome<User> = try {
                Outcome.Success(repository.user(id))
            } catch (e: Exception) {
                ensureActive()                            // we were cancelled: rethrow, never report a failure
                Outcome.Failure(e)                        // includes a timeout inside the repository
            }
            callback.onResult(outcome)                    // delivered on the main thread
        }
        return Cancellable { job.cancel() }
    }

    override fun close() = scope.cancel()
}
```

```java
// Java caller in a legacy Activity.
private UserRepositoryJava.Cancellable pending;

@Override
protected void onStart() {
    super.onStart();
    pending = users.user("42", outcome -> {
        if (outcome instanceof UserRepositoryJava.Outcome.Success) {
            User user = ((UserRepositoryJava.Outcome.Success<User>) outcome).getValue();
            showUser(user);
        } else if (outcome instanceof UserRepositoryJava.Outcome.Failure) {
            showError(((UserRepositoryJava.Outcome.Failure) outcome).getError());
        }
    });
}

@Override
protected void onStop() {
    pending.cancel();   // the coroutine is cancelled with the screen
    super.onStop();
}
```

The Java side is verbose but type-safe, and it never sees `Continuation`, `kotlin.Result` or a coroutine scope. If many Java screens consume the facade, two callback methods (`onSuccess`, `onError`) read better than `instanceof` chains.

### Kotlin lambdas from Java

```kotlin
// Kotlin-friendly API: a function type parameter.
fun observeTheme(onChange: (Theme) -> Unit) { /* ... */ }

// Java-friendly API: a fun interface with a void method.
fun interface ThemeListener { fun onChange(theme: Theme) }
fun addThemeListener(listener: ThemeListener) { /* ... */ }
```

```java
// Function type: the lambda must return Unit.INSTANCE.
ThemesKt.observeTheme(theme -> {
    apply(theme);
    return Unit.INSTANCE;
});

// fun interface: a normal Java lambda.
ThemesKt.addThemeListener(theme -> apply(theme));
```

### The `@JvmOverloads` custom View trap

```kotlin
// Looks idiomatic, silently breaks theming: defStyleAttr = 0 replaces the platform default
// (for a Button subclass that default is R.attr.buttonStyle / materialButtonStyle).
class BrandButton @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : MaterialButton(context, attrs, defStyleAttr)

// Correct: pass the right default style attribute, or delegate explicitly.
class BrandButtonFixed @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = com.google.android.material.R.attr.materialButtonStyle,
) : MaterialButton(context, attrs, defStyleAttr)
```

The LayoutInflater calls the two-argument constructor. With `@JvmOverloads` that constructor forwards `0` as `defStyleAttr`, so the theme's button style is never applied and the button loses its background, padding and text appearance. Use the parent's default style attribute or write the constructors by hand, delegating to `super` with the same arguments the framework uses.

### Exposing a Flow to Java

```kotlin
class ConnectivityMonitor(private val status: StateFlow<Boolean>) {

    fun interface Observer { fun onChanged(online: Boolean) }

    // Java gets a subscription it can close. The current value is delivered first.
    fun observe(scope: CoroutineScope, observer: Observer): AutoCloseable {
        val job = scope.launch(Dispatchers.Main.immediate) {
            status.collect { observer.onChanged(it) }
        }
        return AutoCloseable { job.cancel() }
    }

    // Snapshot for code that only needs the latest value.
    val isOnline: Boolean get() = status.value
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Platform types are nullable types."** They are neither nullable nor non-null; the compiler lets you choose and checks nothing. If you infer a platform type (`val name = javaUser.name`), a `null` crashes later at the use site. Declare the Kotlin type at the boundary so the check, and the crash, happen where the value enters Kotlin.

> [!TRAP]
> **"`@JvmStatic` moves the function out of the companion."** In a companion object it adds a static method on the outer class and keeps the instance method on `Companion`. Both exist, so Java code that already used `Foo.Companion.create()` keeps working.

> [!TRAP]
> **"`fun interface` is needed for Java lambdas."** Java lambdas work with any single-abstract-method interface, including plain Kotlin interfaces. `fun interface` matters for **Kotlin** callers, who otherwise must write `object : Listener {}`.

> [!WARNING]
> `@JvmOverloads` on a custom View constructor with `defStyleAttr = 0` silently drops the parent's default style. It compiles and nothing crashes, so it is usually found by eye or by a screenshot test, not by unit tests.

> [!TRAP]
> **"`internal` is invisible to Java."** It compiles to `public` with a mangled name such as `reset$app_release`. Java code can still call it, and the mangled name changes with the module, so such calls break unpredictably. Do not rely on `internal` to hide APIs from Java in a shared module.

> [!TRAP]
> **"Hilt cannot find my `Set<Plugin>` binding, it must be a module problem."** It is usually a wildcard. Kotlin emits `Set<? extends Plugin>` for parameters when `Plugin` is not final, which does not match the multibinding. Use `Set<@JvmSuppressWildcards Plugin>`.

> [!TRAP]
> **"A Kotlin `List` is immutable, so returning it to Java is safe."** Kotlin's `List` is a read-only interface over a `java.util.List`. Java code can call `add` and either crash with `UnsupportedOperationException` or mutate your internal `ArrayList`. Return a copy or an immutable collection from APIs that Java consumes.

> [!WARNING]
> Calling a suspend function from Java by hand-implementing `Continuation` skips dispatchers, cancellation and exception handling. A Java caller that never resumes correctly leaks the coroutine. Always expose a future, a callback with a cancellation handle, or an Rx type.

> [!TRAP]
> **"`val isEnabled` and `val hasAccess` follow the same getter rule."** Only names starting with `is` keep their name for the getter (`isEnabled()`). Everything else gets `get`: `getHasAccess()`. Use `@get:JvmName("hasAccess")` if Java readability matters.

> [!TRAP]
> **"Adding a default argument is a source-compatible change, so it is safe."** For Kotlin callers it is. For Java callers and for binary compatibility of a published library it changes the JVM signature. `@JvmOverloads` keeps the old Java signature only when the new parameter comes last, and already compiled Kotlin callers that relied on another default still break, because the synthetic `$default` method changes. Keep the old overload explicitly. Library authors need to think in JVM signatures, not Kotlin source.

## Interview questions

### Q1. What is a platform type?

A platform type is how Kotlin represents a Java type whose nullability is unknown, written `T!` in IDE hints. The compiler lets you treat it as `T` or `T?` and inserts no checks of its own choosing. It exists because treating every Java type as nullable would make interop unusable (`list[0]!!.name!!.length`), while treating them as non-null would make Kotlin unsound.

The consequence is that null safety stops at the boundary unless you restore it. If you assign a platform value to a declared non-null type, Kotlin inserts a check and crashes at that line with a clear message. If you let the type be inferred, the platform type flows into your code and the NPE appears wherever you dereference it.

In practice I declare types explicitly where Java values enter Kotlin, and I push for nullability annotations on the Java side, ideally JSpecify `@NullMarked` per package.

### Q2. How do nullability annotations change what Kotlin sees, and how strict are they?

An annotated Java type becomes a real Kotlin type: `@Nullable String` is `String?`, `@NonNull String` is `String`. Kotlin understands JSpecify, JetBrains, AndroidX and Android, JSR-305, FindBugs, Eclipse, Lombok and a few others.

Strictness depends on the family. JSpecify mismatches have been errors by default since Kotlin 2.1.0. AndroidX and JetBrains annotations are enforced as errors. JSR-305's own `@Nonnull` and `@CheckForNull` are always enforced, but package or class defaults and custom nicknames built on them only warn unless you pass `-Xjsr305=strict`. Any family can be tuned with `-Xnullability-annotations`. The Android SDK introduces new platform annotations as warnings first, so SDK updates do not break builds overnight.

For a legacy Java module I recommend JSpecify with `@NullMarked` in `package-info.java`: everything becomes non-null by default and you mark only the nullable exceptions, which is far less noise than annotating every parameter.

### Q3. Why does Java code have to write `Companion` to call a companion function, and how do you avoid it?

A companion object is a real object: a nested class named `Companion` with a single instance stored in a static field of the outer class. Its functions are instance methods of that object, so Java calls `Foo.Companion.create()`.

`@JvmStatic` on the function generates a static method on `Foo` that delegates to the companion, so Java can call `Foo.create()`; the instance method stays. For constants, `const val` (primitives and `String`) or `@JvmField` become static fields on the outer class directly. For a named `object`, Java writes `Registry.INSTANCE.get()` unless the function is `@JvmStatic`.

For a Java-facing API I usually prefer top-level functions in a file renamed with `@file:JvmName`, which are plain statics with no annotations per function.

### Q4. What does `@JvmOverloads` do, and when is it dangerous?

Kotlin default arguments do not exist in bytecode: the compiler generates one method with all parameters plus a synthetic `$default` method that fills in the missing ones from a bitmask. Java sees only the full signature. `@JvmOverloads` generates extra overloads, one per defaulted parameter, each dropping that parameter and those after it.

It is dangerous in two places. On custom View constructors, where the generated two-argument constructor passes your default `defStyleAttr` (often `0`) instead of the parent's style attribute, so the view loses its theme style. And in published libraries, where it only covers trailing parameters: a Java caller cannot skip a middle parameter, and reordering parameters changes the overload set.

### Q5. When do you use `@JvmField`, `const val` and a plain property?

`const val` for compile-time constants of primitive or `String` type: it becomes a `public static final` field and its value is inlined into callers, Kotlin and Java alike, which means callers must be recompiled if it changes.

`@JvmField` to expose a property as a field without getter and setter, for Java code that expects fields or for frameworks that read fields reflectively. It cannot be used on private, open, override, const or delegated properties, and it gives up the ability to add logic to the accessor later without breaking callers.

A plain property otherwise: Java gets `getX()` and `setX()`, and Kotlin keeps encapsulation. On Android, the old advice to avoid getters for performance is obsolete; ART and R8 inline trivial accessors.

### Q6. What does `@JvmName` solve?

Three things. It renames the facade class of a file (`@file:JvmName("Payments")`, so Java does not see `PaymentsKt`). It renames accessors (`@get:JvmName("hasAccess")`). And it resolves signature clashes caused by type erasure: `fun List<String>.total()` and `fun List<Int>.total()` both erase to `total(List)`, so one gets `@JvmName("totalInts")`. Kotlin callers still call `total()` on both; only the JVM name changes.

### Q7. What is `@JvmSuppressWildcards` and why does Dagger or Hilt need it?

Kotlin generics use declaration-site variance (`List<out E>`), Java uses wildcards. When a Kotlin parameter type has a covariant type argument that is not final, the compiler emits `? extends` in the Java signature so Java callers get the same flexibility. `fun inject(plugins: Set<Plugin>)` becomes `inject(Set<? extends Plugin>)`.

Dagger resolves bindings by exact Java type, including wildcards. A multibinding contributes `Set<Plugin>`, so a request for `Set<? extends Plugin>` finds nothing and the build fails with a missing binding. `@JvmSuppressWildcards` on the type argument (or the whole class) stops the wildcard from being emitted. The same applies to `Map<..., Provider<T>>` in factory patterns.

Return types never get wildcards, and final type arguments such as `String` never need them, which is why the bug appears only with interfaces and open classes.

### Q8. Why does Kotlin not declare exceptions, and what does `@Throws` change?

Kotlin has no checked exceptions, so a Kotlin function's bytecode has no `throws` clause. Java's compiler refuses a `catch (IOException e)` around a call that does not declare it, so Java callers either catch `Exception` or do not compile.

`@Throws(IOException::class)` adds the `throws` clause to the bytecode. It changes nothing for Kotlin callers. It matters for Java callers and for frameworks or proxies that check declared exceptions: for example, a Kotlin interface implemented by a Java dynamic proxy, where an undeclared checked exception is wrapped in `UndeclaredThrowableException`. I add it to every Kotlin API that Java calls and that can throw a checked exception.

### Q9. How do top-level functions, extensions and objects look from Java?

Top-level functions and properties in `Money.kt` become static members of a final class `MoneyKt` (renamable with `@file:JvmName`). Extension functions are static methods in that same class, with the receiver as the first parameter: `fun String.slug()` is `MoneyKt.slug(String)`. That is also why extensions are statically dispatched. An `object` is a class with a private constructor and a static `INSTANCE` field, so Java calls `Registry.INSTANCE.get()` unless members are `@JvmStatic`.

### Q10. How do SAM conversions work in each direction?

From Kotlin, a lambda converts automatically to any Java single-abstract-method interface (`Runnable`, `View.OnClickListener`), and to a Kotlin interface only if it is declared `fun interface`. From Java, lambdas work with any interface that has one abstract method, Kotlin or Java, because Java does not care about the `fun` modifier. They also work with Kotlin function types such as `Function1`, but then the Java lambda must return `Unit.INSTANCE`.

Android's Kotlin-Java interop guidance follows from this: for APIs meant for Java callers, prefer a `fun interface` with a void method over a `Unit`-returning function type, and put the SAM parameter last so Kotlin callers get trailing lambda syntax.

### Q11. How does a Kotlin lambda appear to Java, and what does it cost?

A Kotlin function type `(A, B) -> R` is the interface `kotlin.jvm.functions.Function2<A, B, R>`. A Kotlin lambda is an object implementing it. Since Kotlin 2.0, lambdas compile with `invokedynamic` by default, so no class per lambda is generated by kotlinc; D8 then desugars the call sites for ART. Non-capturing lambdas cost next to nothing (one shared instance on the JVM, a tiny empty object with recent D8), capturing ones allocate an object per creation.

From Java, calling such a parameter is `onChange.invoke(theme)` and implementing it means returning `Unit.INSTANCE`. Primitive parameters are boxed through the generic interface, which matters in hot paths, which is one reason to use a `fun interface` with primitive parameters for performance-sensitive callbacks. And `inline` functions taking lambdas lose their inlining when called from Java: Java calls the compiled function body with a real lambda object.

### Q12. How do you call a suspend function from Java?

You do not call it directly. The compiled signature is `Object user(String id, Continuation<? super User> continuation)`, and the return value is either the result or the `COROUTINE_SUSPENDED` marker. Implementing `Continuation` in Java bypasses dispatchers and cancellation.

Instead I add a Java-facing wrapper with an owned scope: `scope.future { repo.user(id) }` from `kotlinx-coroutines-guava` returns a `ListenableFuture` and works on every API level; the `CompletableFuture` variant in `kotlinx-coroutines-core` needs API 24. For app-internal Java code, a callback plus a `Cancellable` handle is the simplest. Cancelling the Java handle must cancel the coroutine, and the callback should arrive on a documented thread.

> [!SENIOR]
> Mention the lifetime question explicitly: a wrapper that launches in `GlobalScope` "works" but loses structured concurrency. The scope should belong to a component with a lifecycle (a facade closed by its owner, or a ViewModel), and failures should be modelled as a Java-friendly result type rather than `kotlin.Result`, which is an inline class Java cannot use cleanly.

### Q13. What happens to `internal` declarations in bytecode?

They become `public` in bytecode, because the JVM has no module visibility. Members are name-mangled with the module name (for example `reset$app_release`) to prevent accidental overrides across modules and make it awkward to call them from Java. Public members of an `internal` class are not mangled.

So `internal` is a compile-time Kotlin guarantee, not a runtime one. Java code in another module can call it, reflection can find it, and an `inline` public function cannot reference `internal` members unless they are marked `@PublishedApi`. For library authors that means `internal` is not a security boundary, and R8 obfuscation, not visibility, is what hides it in the shipped app.

### Q14. What does Kotlin insert to protect itself from Java passing null?

For every non-private function with non-null reference parameters, the compiler inserts `Intrinsics.checkNotNullParameter` at the start. A Java caller passing `null` gets an NPE that names the parameter, at the call site. When Kotlin code assigns a platform-typed expression to a non-null type, the compiler inserts `checkNotNullExpressionValue`, so the crash is at the boundary.

These checks are why a Kotlin class called from Java fails fast instead of corrupting state. They can be disabled with compiler flags or stripped by R8 rules for size, but I keep them unless a profile shows they matter, because they turn mysterious downstream crashes into precise ones.

### Q15. How do value classes and `kotlin.Result` behave when Java calls them?

Inline value classes are represented by their underlying value in bytecode. To keep overloads distinct, functions that take them, and class members that return them, get mangled names (`charge-4n2kxR4`), which Java cannot call, and Java cannot construct the class normally. Kotlin 2.2 added `@JvmExposeBoxed` (experimental, opt-in) to generate Java-callable boxed versions, or `-Xjvm-expose-boxed` for a whole module.

`kotlin.Result` is itself a value class, so a Kotlin API returning `Result<User>` is awkward from Java. For Java-facing APIs I use ordinary classes: a sealed `Outcome` with `Success` and `Failure`, or separate success and error callbacks.

### Q16. How do Kotlin properties map to Java getters and setters, and the reverse?

Kotlin to Java: `var name` becomes `getName()` and `setName()`, a `val` gets only a getter, and names starting with `is` keep the name for the getter and swap `is` for `set` in the setter. Any other prefix gets `get`, so `val hasAccess` becomes `getHasAccess()`.

Java to Kotlin: a no-argument `getX()` becomes a synthetic property `x`, `isX()` for booleans becomes `isX`, and a matching `setX` makes it a `var`. A setter with no getter is not exposed as a property (Kotlin has no set-only properties), and getters with parameters stay functions. Synthetic properties are why `view.visibility = View.GONE` reads naturally in Kotlin.

### Q17. You are leading a mixed Java and Kotlin codebase of 40 modules. How do you keep the boundary safe while migrating?

Four practices.

1. **Type the boundary.** Add JSpecify `@NullMarked` to Java packages that Kotlin calls. Mismatches are errors by default, so on a large module set `-Xnullability-annotations=@org.jspecify.annotations:warn` first, fix the warnings, then return to strict. That converts platform types into checked types without changing Java behaviour.
2. **Shape Kotlin APIs for their callers.** While Java callers exist, use `@JvmStatic`, `@JvmOverloads`, `@Throws`, `@file:JvmName` and `fun interface`, and offer non-suspending wrappers for suspend and Flow APIs. Mark these as transitional so they are removed with the last Java caller.
3. **Migrate bottom-up.** Convert leaves and data layers first, so new Kotlin code rarely calls back into Java with awkward types, and coroutines enter at the repository boundary.
4. **Guard with tooling.** Lint or a Detekt rule bans new Java files, the CI reports the Java percentage per module, binary compatibility checks run on modules that other teams consume, and kapt is replaced by KSP as processors allow.

> [!SENIOR]
> The lead-level point is ownership and sequencing: each team migrates its own modules when they next change them, with a short guide of interop traps (wildcards in Hilt, `@JvmOverloads` on Views, `split`, `protected`), and the shared core modules are migrated by a platform team first because everything depends on them.

### Q18. How should a library author design an API that is pleasant from both Kotlin and Java?

Design in Kotlin, then check the Java view of every public declaration (the bytecode viewer or a small Java sample module in the build). Concretely: no Kotlin hard keywords as names; SAM parameters last and typed as `fun interface` rather than `Unit`-returning function types; `@JvmOverloads` or builder objects instead of long default-argument lists; `@Throws` where checked exceptions escape; top-level functions with a meaningful `@file:JvmName`; no value classes or `kotlin.Result` in public signatures unless exposed boxed; suspend and Flow APIs paired with future or callback variants; and nullability expressed precisely, since Java tools read Kotlin's `@NotNull` and `@Nullable` metadata from bytecode.

Finally, treat the public API as JVM signatures for compatibility: use the Kotlin binary compatibility validator so a changed default argument or a removed overload is caught in review, not by a consumer's crash.

## Problem solving

### Problem 1: Make this Kotlin SDK usable from a Java app

An SDK exposes this Kotlin API. A partner app is written in Java (`minSdk 23`) and cannot add Kotlin. List what is wrong from Java's point of view and design the Java-facing surface.

```kotlin
class Downloader(private val scope: CoroutineScope) {
    suspend fun download(url: String, retries: Int = 3): ByteArray = TODO()
    fun progress(url: String): Flow<Float> = TODO()
    fun onError(handler: (Throwable) -> Unit) { /* ... */ }
    internal fun clearCache() { }
    companion object {
        fun create(): Downloader = Downloader(CoroutineScope(Dispatchers.IO))
    }
}
```

#### Solution

Problems from Java:

- `download` is suspend: Java sees `Object download(String, int, Continuation)` and has no sensible way to call it, and the default for `retries` is invisible.
- `progress` returns a `Flow`, which Java cannot collect.
- `onError` takes `Function1<Throwable, Unit>`, so Java lambdas must return `Unit.INSTANCE`.
- `create()` is reached through `Downloader.Companion.create()`.
- `clearCache` is public in bytecode as `clearCache$<module>`; not a problem for safety, but it appears in Java autocomplete.

A Java-facing design, kept separate so the Kotlin API stays idiomatic:

```kotlin
class JavaDownloader private constructor(
    private val delegate: Downloader,
    private val scope: CoroutineScope,
) : Closeable {

    @Volatile private var errorListener: ErrorListener? = null

    fun interface ProgressListener { fun onProgress(fraction: Float) }
    fun interface ErrorListener { fun onError(error: Throwable) }
    fun interface Subscription { fun cancel() }

    /** Returns a future; cancelling it cancels the download. Works on every API level. */
    @JvmOverloads
    fun download(url: String, retries: Int = 3): ListenableFuture<ByteArray> =
        scope.future { delegate.download(url, retries) }

    /** Progress is delivered on the main thread until the subscription is cancelled. */
    fun observeProgress(url: String, listener: ProgressListener): Subscription {
        val job = delegate.progress(url)
            .flowOn(Dispatchers.Default)
            .catch { errorListener?.onError(it) }   // uncaught, it would crash the partner's app
            .onEach { listener.onProgress(it) }
            .launchIn(scope + Dispatchers.Main.immediate)
        return Subscription { job.cancel() }
    }

    fun setErrorListener(listener: ErrorListener) {
        errorListener = listener
        delegate.onError { listener.onError(it) }
    }

    override fun close() = scope.cancel()

    companion object {
        @JvmStatic
        fun create(): JavaDownloader {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            return JavaDownloader(Downloader(scope), scope)
        }
    }
}
```

`ListenableFuture` rather than `CompletableFuture` because the partner's `minSdk` is 23 and `CompletableFuture` needs API 24. The facade owns a `SupervisorJob` scope so one failed download does not cancel the others, and `close()` gives Java a deterministic way to stop everything. Running a Java sample module against the SDK in CI keeps this surface from regressing.

### Problem 2: Where does this crash, and how do you fix it at the source?

```java
// Java, in a module nobody has annotated.
public class LegacyPrefs {
    public String getUserName() {
        return prefs.getString("name", null);   // null for a fresh install
    }
}
```

```kotlin
class GreetingViewModel(private val prefs: LegacyPrefs) : ViewModel() {
    private val name = prefs.userName                    // A
    val greeting: String = buildGreeting()               // B

    private fun buildGreeting(): String {
        val trimmed = name.trim()                        // C
        return "Hello, $trimmed"
    }
}
```

#### Solution

`prefs.userName` is a platform type `String!`, and `name` is inferred as `String!`, so line A inserts no check. On a fresh install `name` is `null`, and the NPE happens at line C (`name.trim()`), inside a helper, while constructing the ViewModel: the stack trace points at the greeting code, not at the preferences.

Fixes, best first:

1. Annotate the Java source so Kotlin gets a real type:

```java
public @Nullable String getUserName() {   // org.jspecify.annotations.Nullable
    return prefs.getString("name", null);
}
```

Now `prefs.userName` is `String?` and the Kotlin code does not compile until the null case is handled.

2. Declare the Kotlin type at the boundary while the Java side is unannotated:

```kotlin
private val name: String? = prefs.userName
val greeting: String = "Hello, ${name?.trim().orEmpty().ifEmpty { "there" }}"
```

The general lesson for code review: any Kotlin `val` initialised from a Java call with an inferred type is a candidate for this bug.

### Problem 3: Diagnose a Hilt build error

```kotlin
interface Interceptor { fun intercept(request: Request): Request }

@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {
    @Provides @IntoSet fun auth(): Interceptor = AuthInterceptor()
    @Provides @IntoSet fun logging(): Interceptor = LoggingInterceptor()
}

class HttpClientFactory @Inject constructor(
    private val interceptors: Set<Interceptor>,
)
```

The build fails with "`java.util.Set<? extends Interceptor>` cannot be provided without an @Provides-annotated method". Explain and fix.

#### Solution

Hilt and Dagger work on the Java signatures that kotlinc emits. `Set<E>` in Kotlin is declared `Set<out E>`, and `Interceptor` is an interface (not final), so for a constructor parameter the compiler generates `Set<? extends Interceptor>`. The `@IntoSet` contributions build a `Set<Interceptor>`. Dagger compares keys exactly, so it finds no binding for the wildcard type.

```kotlin
class HttpClientFactory @Inject constructor(
    private val interceptors: Set<@JvmSuppressWildcards Interceptor>,
)
```

Alternatives: put `@JvmSuppressWildcards` on the whole class when it has several such parameters, or inject a `List` built in a `@Provides` method if ordering matters (as `List<@JvmSuppressWildcards Interceptor>`, since `List` is covariant too; a `Set` from multibindings has no guaranteed order, so interceptor order should not depend on it). The error would not appear for `Set<String>`, because a final type argument never gets a wildcard, which is the clue that this is a variance issue rather than a module issue.

## Recap

- In a mixed module, kotlinc compiles first (reading Java declarations), then javac compiles Java against Kotlin bytecode. Java only ever sees Kotlin's JVM signatures.
- Unannotated Java types are platform types (`T!`). Declare Kotlin types at the boundary so a `null` fails where it enters, and annotate Java with JSpecify `@NullMarked`; JSpecify mismatches are errors since Kotlin 2.1.0.
- Kotlin inserts `checkNotNullParameter` in non-private functions, so Java passing `null` fails fast with the parameter name.
- `@JvmStatic`, `@JvmField`, `const val`, `@file:JvmName`, `@JvmOverloads` and `@Throws` shape Kotlin APIs for Java callers; `@JvmName` also fixes erasure clashes.
- `@JvmOverloads` on custom View constructors with `defStyleAttr = 0` drops the parent's default style.
- Non-final covariant type arguments in parameters become `? extends` wildcards; Dagger and Hilt need `@JvmSuppressWildcards` for multibound sets and maps.
- Java lambdas work with any single-method interface; Kotlin lambdas need `fun interface` for Kotlin interfaces; Kotlin function types force Java to return `Unit.INSTANCE`.
- Suspend functions and Flows need Java-facing wrappers (`ListenableFuture`, callbacks with cancellation handles) with an owned scope; avoid exposing `kotlin.Result` and value classes to Java.
- `internal` is public in bytecode with a mangled name. Migrate bottom-up, keep Jvm annotations as temporary scaffolding, and check the Java view of public APIs in CI.
