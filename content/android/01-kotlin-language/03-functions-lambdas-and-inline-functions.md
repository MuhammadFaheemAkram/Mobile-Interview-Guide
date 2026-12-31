---
title: Functions, Lambdas & Inline Functions
summary: Default and named arguments, varargs, local and higher-order functions, function types with receivers, lambdas vs anonymous functions, closures and Ref boxes, inline, noinline, crossinline, non-local returns, reified types, fun interfaces and SAM conversion, tailrec, what lambdas cost in bytecode, operator overloading and infix.
level: advanced
tags: [android, kotlin, lambdas, higher-order-functions, inline, reified, crossinline, sam, closures, operators]
checked: 2026-12-23
---

## Overview

Functions are first-class values in Kotlin. Click listeners, `map` and `filter`, coroutine builders, Compose content blocks, Gradle scripts and DI modules are all built from lambdas and higher-order functions. Kotlin adds a feature most languages do not have, `inline` functions, which remove the cost of lambdas and enable non-local returns and reified type parameters.

Interviewers use this topic to check whether you know what your code costs and why it behaves as it does:

- **Semantics.** Why does `return` inside `forEach` leave the enclosing function? Why can a lambda modify a captured `var` when Java forbids it? What does `crossinline` prevent?
- **Bytecode.** What does a lambda compile to? When does it allocate? Why do `let` and `map` create no lambda object while a `Sequence` chain does? What does `inline` cost?
- **API design.** Function type or `fun interface`? Default arguments or overloads? When is operator overloading clear and when is it clever?

Extensions and scope functions (`let`, `apply` and friends), DSLs with receivers, and generics have their own topics in this section. Coroutines and suspend lambdas belong to the Concurrency section.

## How it works under the hood

### Declarations: expression bodies, defaults, named arguments and varargs

```kotlin
fun area(width: Int, height: Int = width): Int = width * height // expression body, default uses an earlier parameter

fun connect(
    host: String,
    port: Int = 443,
    useTls: Boolean = true,
    timeoutMs: Long = 10_000,
) { /* ... */ }

connect("api.example.com", timeoutMs = 2_000)   // named argument skips the middle defaults
```

**Default arguments** replace most Java overloads. The compiler generates the normal method plus a synthetic `connect$default(host, port, useTls, timeoutMs, mask, marker)`. A call that omits arguments calls the synthetic method with a bit mask saying which parameters to fill with their defaults. Defaults are evaluated at **each call**, in the callee, and may refer to earlier parameters. Java sees only the full-arity method unless you add `@JvmOverloads`, which generates the telescoping overloads (the Java interop topic covers it).

An overriding function inherits the defaults of the base declaration and cannot declare its own; the defaults belong to the declaration, not the implementation. That is a classic puzzle: calling through a base-typed reference and through a subclass-typed reference uses the same defaults.

**Named arguments** make boolean and numeric parameters readable and let you skip defaults. Since Kotlin 1.4, you can mix positional arguments after named ones if they stay in their positions. You cannot use named arguments when calling Java methods, because Java bytecode does not reliably keep parameter names.

**Varargs**: `fun log(vararg tags: String)` receives an `Array<String>` (a `vararg x: Int` receives an `IntArray`). The spread operator passes an existing array: `log(*tagsArray)`. Spreading **copies** the array, so the callee cannot mutate your array, and spreading a large array in a hot path allocates. Only one parameter can be `vararg`; parameters after it must be passed by name.

### Local functions

A function declared inside another function is a **local function**. It can read and modify the enclosing function's local variables (it is a closure), it can be recursive (a lambda cannot refer to itself by name), and it keeps helper logic next to its only caller.

```kotlin
fun validate(form: Form): List<String> {
    val errors = mutableListOf<String>()
    fun check(condition: Boolean, message: String) { if (!condition) errors += message } // captures errors
    check(form.email.contains('@'), "Invalid email")
    check(form.password.length >= 12, "Password too short")
    return errors
}
data class Form(val email: String, val password: String)
```

A local function compiles to a private static method, and the variables it captures become extra parameters, so calling it directly allocates nothing (a captured `var` that it uses still needs a `Ref` box, explained below).

### Function types, receivers and function values

A function type describes parameters and a return type: `(Int, Int) -> Int`, `() -> Unit`, `suspend (String) -> User`. It can be nullable, `((Int) -> Unit)?`, which needs parentheses.

A **function type with receiver**, `String.(Int) -> Char`, is a function called on a receiver object, which is available as `this` inside the lambda. It is the basis of `apply`, `buildString`, Gradle KTS and Compose's layout scopes (`RowScope.() -> Unit`). At the type level, `A.(B) -> C` and `(A, B) -> C` are interchangeable as values: a value of one type can be passed where the other is expected. Only the call syntax and `this` binding differ.

You obtain function values in five ways:

| Form | Example | Notes |
| --- | --- | --- |
| Lambda expression | `{ x: Int -> x * 2 }` | Last expression is the result; `it` for one parameter |
| Anonymous function | `fun(x: Int): Int { return x * 2 }` | Can declare its return type; `return` exits the function itself |
| Function reference | `::isValid`, `String::length` | Unbound: the receiver becomes the first parameter |
| Bound reference | `validator::isValid`, `this::onClick` | Captures the receiver object |
| Constructor reference | `::User` | A function from the constructor parameters to `User` |

On the JVM, function types are interfaces in `kotlin.jvm.functions`: `Function0` to `Function22` (`invoke` with that many parameters), and `FunctionN` for larger arities. The receiver becomes the first parameter, so `String.(Int) -> Char` is a `Function2<String, Int, Char>`. The interfaces are generic, so `invoke` takes and returns `Object`: calling a non-inlined `(Int) -> Int` through the interface boxes the argument and the result. This is one of the costs `inline` removes.

### Lambdas vs anonymous functions: where `return` goes

Inside a lambda, a bare `return` is a **non-local return**: it returns from the enclosing **named function**. It is only allowed when the lambda is passed to an `inline` function, because only then is the lambda's body really part of the enclosing function. To return from the lambda itself, use a labelled return, `return@forEach`, or the implicit label of the function the lambda was passed to.

An anonymous function is different: `return` always returns from the anonymous function, like any `fun`.

```kotlin
fun firstNegative(values: List<Int>): Int? {
    values.forEach {
        if (it < 0) return it          // non-local: returns from firstNegative (forEach is inline)
    }
    return null
}

fun printPositives(values: List<Int>) {
    values.forEach {
        if (it < 0) return@forEach     // local: skips this element, like continue
        println(it)
    }
    values.forEach(fun(value) {
        if (value < 0) return          // returns from the anonymous function only
        println(value)
    })
}
```

Since Kotlin 2.2, `break` and `continue` are also allowed inside lambdas passed to inline functions (stable after a preview in 2.1), so a loop body inside `forEach` or `let` can break out of an enclosing `for` or `while`.

```mermaid
flowchart TD
  R["return inside a lambda"] --> L{"Is it labelled, return at label?"}
  L -->|"yes"| LR["Returns from the lambda only"]
  L -->|"no"| I{"Lambda passed to an inline function, not crossinline?"}
  I -->|"yes"| NL["Non-local: returns from the enclosing named function"]
  I -->|"no"| E["Compile error: return not allowed here"]
  A["return inside an anonymous function"] --> AR["Always returns from the anonymous function"]
```

### Closures and captured variables

A lambda captures the variables it uses from its enclosing scope. Captured `val`s are copied into the lambda object's fields (the value cannot change, so a copy is indistinguishable from sharing). Captured **`var`s** are different: Kotlin, unlike Java, lets the lambda modify them, so both the enclosing function and the lambda must see the same storage. When the lambda is not inlined, the compiler moves the variable into a heap box: `kotlin.jvm.internal.Ref.IntRef`, `Ref.LongRef`, `Ref.BooleanRef` and so on for primitives, `Ref.ObjectRef<T>` for references.

```kotlin
fun countClicks(button: android.view.View): () -> Int {
    var clicks = 0                       // becomes Ref.IntRef, a heap object with an int field
    button.setOnClickListener { clicks++ }
    return { clicks }                    // both lambdas share the same Ref.IntRef
}
```

```mermaid
flowchart LR
  F["Enclosing function frame"] --> B["Ref.IntRef on the heap: element = clicks"]
  L1["Click listener lambda"] --> B
  L2["Returned getter lambda"] --> B
```

Consequences:

- Each `var` captured this way costs an extra allocation, and every access goes through the box.
- The box has no synchronisation. If the lambda runs on another thread, increments race, and the compiler refuses smart casts on such variables for the same reason. For shared counters, use `AtomicInteger` or keep state in one confined place.
- A lambda that uses members of `this` (or calls a method) captures `this`. A listener lambda in an `Activity` that calls `showToast()` holds the whole `Activity`, which is how lambdas leak.

### What a lambda compiles to

Two compilation strategies exist on the JVM:

| Strategy | When | Runtime shape |
| --- | --- | --- |
| Class per lambda | Before Kotlin 2.0 by default; still used with `-Xlambdas=class` or `@JvmSerializableLambda` | A synthetic class implementing `FunctionN`; non-capturing lambdas use a static singleton `INSTANCE` |
| `invokedynamic` with `LambdaMetafactory` | Default for lambdas since Kotlin 2.0; default for SAM conversions since 1.5 | The body becomes a private static method; the JVM spins the implementing class at the first call |

On Android, ART does not use `LambdaMetafactory` for these call sites: D8 **desugars** every `invokedynamic` lambda back into synthetic classes at build time. The cost model on device is therefore the class model: one class per lambda in the DEX (R8 merges and removes many in release), and one allocation per evaluation of a **capturing** lambda. A **non-capturing** lambda has no state, so one instance can be shared: the JVM does this, and so does the class strategy. Recent D8 versions no longer generate that singleton when they desugar for Android, so on device it can be a tiny, short-lived object unless R8 optimises it away.

```mermaid
flowchart TD
  S["Lambda in source"] --> Q1{"Passed to an inline function?"}
  Q1 -->|"yes"| IN["Body copied into the caller: no object, no call"]
  Q1 -->|"no"| Q2{"Captures variables or this?"}
  Q2 -->|"no"| SG["No state: one shared instance on the JVM, a tiny empty object with recent D8"]
  Q2 -->|"yes"| AL["New object per evaluation holding the captures"]
  AL --> Q3{"Captures a var?"}
  Q3 -->|"yes"| REF["Plus a Ref box per captured var"]
```

That is why lambdas in hot paths matter: an `onDraw`, a `Comparator` created per sort call, a scroll listener allocating per frame. It is also why Compose memoises lambdas: with strong skipping mode (the default since the Compose compiler moved into the Kotlin repository in 2.0.20), lambdas in composables are remembered automatically based on their captures, so an unchanged callback does not defeat skipping. The Compose section covers it.

### `inline` functions

Marking a function `inline` tells the compiler to copy the function's body, **and the bodies of lambdas passed to it**, into every call site. No `Function` object is created, no virtual `invoke` call happens, and primitive arguments to the lambda are not boxed.

```kotlin
inline fun <T> measure(label: String, block: () -> T): T {
    val start = System.nanoTime()
    try {
        return block()
    } finally {
        println("$label took ${(System.nanoTime() - start) / 1_000} us")
    }
}

fun load(): String = measure("load") { "data" }
// After inlining, load() contains the timing code and "data" directly: no lambda object exists.
```

What inlining enables beyond speed:

- **Non-local returns**, `break` and `continue` from the lambda, because the lambda body is part of the caller.
- **Reified type parameters**, because each call site gets its own copy where `T` is a concrete type.
- **Smart casts across the lambda**, because K2 knows an inline lambda runs in place. It does not assume how many times: only a contract with `EXACTLY_ONCE` tells it that, for example to allow assigning a `val` inside the lambda.

What it costs:

- **Code size.** The body is duplicated at every call site. Inline small functions that take lambdas; do not inline large bodies or functions without function-type parameters (the compiler warns that the expected performance impact is insignificant).
- **Binary compatibility.** The body of a public inline function is compiled into **callers**. Changing it in a library requires consumers to recompile to see the change, so a public inline function's body is effectively part of the API.
- **Visibility.** A public inline function cannot call private or internal declarations, because the code will run in other modules. `@PublishedApi internal` exposes an internal declaration for this purpose only.
- **No recursion.** An inline function cannot call itself directly.

The standard library's collection operations on `Iterable` (`map`, `filter`, `forEach`, `fold`), the scope functions (`let`, `apply`, `run`, `also`, `with`), `synchronized`, `use`, `repeat` and `buildList` are all inline. Intermediate `Sequence` operators (`map`, `filter`) are not: they store lambdas to run lazily, so each step allocates a lambda object and a wrapper sequence.

### `noinline` and `crossinline`

By default every lambda parameter of an inline function is inlined. Two modifiers change that:

- **`noinline`**: this lambda is **not** inlined. It becomes a normal function object, so it can be stored in a field, passed to a non-inline function or returned. Non-local returns are not allowed in it.
- **`crossinline`**: this lambda **is** inlined, but it will be called from another execution context (inside an object, a nested lambda, a `Runnable`, a `Handler` post), so a non-local `return` would be meaningless. `crossinline` forbids non-local returns and therefore allows the inlining.

```kotlin
import android.os.Handler
import android.os.Looper

inline fun runOnMain(crossinline action: () -> Unit) {
    Handler(Looper.getMainLooper()).post { action() } // action runs inside another lambda later
}

inline fun withLogging(tag: String, noinline onDone: (Long) -> Unit, block: () -> Unit) {
    val start = System.currentTimeMillis()
    block()                                 // inlined
    Registry.callbacks += onDone            // stored: must be a real object, so noinline
    onDone(System.currentTimeMillis() - start)
}

object Registry { val callbacks = mutableListOf<(Long) -> Unit>() }
```

```mermaid
sequenceDiagram
  participant Caller as caller function
  participant Inline as runOnMain body copied in
  participant Queue as Main looper
  Caller->>Inline: inline call, no frame of its own
  Inline->>Queue: post Runnable containing action
  Inline-->>Caller: caller continues and may return
  Queue->>Queue: later, Runnable runs action
  Note over Queue: a non-local return here would target a caller frame that is gone, so crossinline forbids it
```

### Reified type parameters

Generic type arguments are erased on the JVM: inside `fun <T> parse(json: String): T`, `T` is not available at runtime, so you cannot write `T::class` or `value is T`. In an **inline** function you can mark the parameter `reified`; at each call site the compiler substitutes the concrete type, so the type is available.

```kotlin
inline fun <reified T> Any?.asOrNull(): T? = this as? T     // a real checked cast at each call site

inline fun <reified T : android.app.Activity> android.content.Context.startActivity() {
    startActivity(android.content.Intent(this, T::class.java))
}
// context.startActivity<SettingsActivity>()
```

Limits: only inline functions can have reified parameters; a reified function cannot be called from Java in a meaningful way (the compiled method throws `UnsupportedOperationException` if called without inlining); and you cannot pass a non-reified `T` from a regular generic function into a reified one. The Generics topic in this section covers erasure and the alternatives (`KClass` or `TypeToken` parameters).

### `fun interface` and SAM conversion

A SAM (single abstract method) interface can be implemented with a lambda.

- **Java interfaces** such as `Runnable`, `View.OnClickListener` or `Comparator` get SAM conversion automatically: `view.setOnClickListener { handle() }`.
- **Kotlin interfaces** get SAM conversion only if declared as **`fun interface`** (since Kotlin 1.4).

```kotlin
fun interface PriceRule {
    fun apply(cents: Long): Long
    fun describe(): String = "custom rule"    // default methods are allowed, only one abstract method
}

val blackFriday = PriceRule { it * 70 / 100 }
```

Function type or `fun interface`? A function type `(Long) -> Long` is structural, concise and works with all lambda utilities. A `fun interface` gives the concept a name that shows in signatures and stack traces, allows default methods and KDoc, cannot be confused with any other `(Long) -> Long`, and is friendlier to Java callers (no `Function1`, no `Unit` return to handle). I use function types for local, short-lived callbacks and `fun interface` for public extension points and DI-bound strategies.

SAM-converted lambdas compile with `invokedynamic` by default since Kotlin 1.5 and are desugared by D8 on Android, exactly as above. One semantic detail: converting the **same** lambda to a Java SAM type twice can produce two objects that are not equal, so `removeListener(lambda)` with a lambda that was converted again does not remove the original. Keep a reference to the converted listener object.

### `tailrec`

`tailrec fun` asks the compiler to turn a self-recursive function whose recursive call is the **last operation** into a loop, so deep recursion cannot overflow the stack. The compiler reports a warning if the call is not in tail position. It cannot be used inside `try`/`catch`/`finally` blocks around the recursive call, nor on `open` functions.

```kotlin
tailrec fun gcd(a: Long, b: Long): Long = if (b == 0L) a else gcd(b, a % b)
```

`tailrec` matters mostly for recursive algorithms on large inputs (walking a linked structure, GCD, binary search written recursively). For tree recursion with two calls, such as Fibonacci, it does not apply, because neither call is in tail position.

### Operator overloading and `infix`

Operators are ordinary functions marked `operator` with fixed names:

| Expression | Function | Notes |
| --- | --- | --- |
| `a + b`, `a - b`, `a * b`, `a / b`, `a % b` | `plus`, `minus`, `times`, `div`, `rem` | Must not mutate the operands |
| `-a`, `!a`, `a++` | `unaryMinus`, `not`, `inc` | `inc` returns a new value assigned back to the variable |
| `a += b` | `plusAssign`, or `a = a.plus(b)` | Ambiguous if both exist and `a` is a `var` |
| `a[i]`, `a[i] = v` | `get`, `set` | Any number of index parameters |
| `a in b` | `b.contains(a)` | |
| `a..b`, `a..<b` | `rangeTo`, `rangeUntil` | `..<` stable since Kotlin 1.9 |
| `a < b` | `a.compareTo(b) < 0` | Or implement `Comparable` |
| `a == b` | `a.equals(b)` | `equals` is an operator inherited from `Any` |
| `a()` | `invoke` | Lets an object be called like a function |
| `val (x, y) = a` | `component1`, `component2` | |
| `for (x in a)` | `iterator`, `next`, `hasNext` | |

Operators are worth it when the meaning is obvious to every reader: arithmetic on `Money`, `Vector2` or `Duration`, indexing a matrix or a grid, `in` for membership. They hurt when they encode domain actions (`user + group` for "add user to group").

`invoke` deserves a special mention for Android: use cases in Clean Architecture often declare `operator fun invoke(...)`, so a `GetUserUseCase` instance can be called as `getUser(id)`.

An **infix** function is a member or extension with exactly one parameter, no default value and no vararg, marked `infix`: `1 to "one"`, `a shl 2`, `assertThat(x) isEqualTo y` in test DSLs. Infix calls have lower precedence than arithmetic operators and higher than comparison and boolean operators, so `1 + 2 to 3` is `(1 + 2) to 3`.

### Context parameters, briefly

Kotlin 2.4 made **context parameters** stable: a function can declare `context(logger: Logger)` and receive that value implicitly from the caller's context, which suits cross-cutting dependencies such as a logger, a transaction or a coroutine-like scope. Explicit context arguments and callable references to such functions remain experimental. They replace the old experimental context receivers. The Modern Kotlin 2.x topic covers the syntax, resolution rules and when to prefer them over parameters or DI.

## Code examples

### Defaults replacing overloads, and defaults with overrides

```kotlin
open class ImageLoader {
    open fun load(url: String, sizePx: Int = 256, crossfade: Boolean = true) {
        println("load $url at $sizePx crossfade=$crossfade")
    }
}

class ThumbnailLoader : ImageLoader() {
    // An override cannot redeclare defaults: it inherits sizePx = 256 and crossfade = true
    override fun load(url: String, sizePx: Int, crossfade: Boolean) {
        super.load(url, sizePx.coerceAtMost(128), crossfade = false)
    }
}

fun main() {
    val loader: ImageLoader = ThumbnailLoader()
    loader.load("a.png")                    // load a.png at 128 crossfade=false
    ThumbnailLoader().load("b.png", sizePx = 512) // load b.png at 128 crossfade=false
}
```

### Closures, `Ref` boxes and thread safety

```kotlin
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

fun racyCount(): Int {
    var counter = 0                                  // captured var: compiled to Ref.IntRef
    val threads = List(4) { thread { repeat(10_000) { counter++ } } }
    threads.forEach { it.join() }
    return counter                                   // usually less than 40,000: increments race
}

fun safeCount(): Int {
    val counter = AtomicInteger()                    // a val holding a thread-safe object
    val threads = List(4) { thread { repeat(10_000) { counter.incrementAndGet() } } }
    threads.forEach { it.join() }
    return counter.get()                             // always 40,000
}
```

The language lets lambdas mutate captured `var`s; it does not make that mutation safe. In app code the better fix is usually confinement: keep the state in one ViewModel updated on one dispatcher, or in a `MutableStateFlow` with `update { }`.

### `inline` with a receiver lambda, like core-ktx `edit`

```kotlin
import android.content.SharedPreferences

// The lambda has SharedPreferences.Editor as its receiver, so callers write putString(...) directly.
inline fun SharedPreferences.editSafely(
    commit: Boolean = false,
    action: SharedPreferences.Editor.() -> Unit,
) {
    val editor = edit()
    editor.action()                      // inlined: no Function1 object, no invoke call
    if (commit) editor.commit() else editor.apply()
}

fun saveSession(prefs: SharedPreferences, token: String?) {
    prefs.editSafely {
        if (token == null) {
            remove("token")
            return                       // non-local return: allowed because editSafely is inline,
        }                                // but note it skips apply(): the removal is never saved
        putString("token", token)
    }
}
```

The non-local `return` here is a real bug in waiting: it leaves `saveSession` before `editSafely` reaches `apply()`. The fix is `return@editSafely`, which ends only the lambda. Being able to return non-locally is powerful, and it is exactly why `crossinline` exists for lambdas that must not do it.

### `crossinline` for deferred execution

```kotlin
import android.view.View

// The action runs later inside an OnClickListener, so a non-local return is impossible.
inline fun View.onDebouncedClick(intervalMs: Long = 500, crossinline action: (View) -> Unit) {
    var lastClick = 0L
    setOnClickListener { view ->
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - lastClick >= intervalMs) {
            lastClick = now
            action(view)                 // inlined into the listener's body
        }
    }
}

// usage: payButton.onDebouncedClick { viewModel.pay() }
```

Without `crossinline`, this does not compile: the compiler cannot inline `action` into a different lambda body while allowing it to `return` from the caller of `onDebouncedClick`.

### Reified types for Intent extras

```kotlin
import android.content.Intent
import android.os.Build
import android.os.Parcelable

inline fun <reified T : Parcelable> Intent.parcelableExtra(key: String): T? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        getParcelableExtra(key, T::class.java)     // type-safe API added in API 33
    } else {
        @Suppress("DEPRECATION")
        getParcelableExtra(key) as? T
    }

// val order = intent.parcelableExtra<OrderArgs>("order")
```

The type-safe `getParcelableExtra(String, Class)` exists from API 33, but AndroidX's `IntentCompat` and `BundleCompat` only call it from API 34, because the API 33 implementation had a bug; this helper follows the same rule. In production I would call `IntentCompat.getParcelableExtra(intent, key, T::class.java)` from such a reified wrapper rather than reimplementing the version check.

### `fun interface`, SAM conversion and listener identity

```kotlin
fun interface OnPriceChanged {
    fun onChanged(cents: Long)
}

class PriceTicker {
    private val listeners = mutableListOf<OnPriceChanged>()
    fun add(listener: OnPriceChanged) { listeners += listener }
    fun remove(listener: OnPriceChanged) { listeners -= listener }
    fun emit(cents: Long) = listeners.forEach { it.onChanged(cents) }
}

fun main() {
    val ticker = PriceTicker()

    // Wrong: two { } expressions are two different objects, so remove finds nothing
    ticker.add { println("price $it") }
    ticker.remove { println("price $it") }

    // Right: keep the reference you registered
    val listener = OnPriceChanged { println("price $it") }
    ticker.add(listener)
    ticker.remove(listener)
}
```

### Operators that read naturally

```kotlin
data class Cell(val row: Int, val col: Int)

class Grid<T>(val rows: Int, val cols: Int, init: (Cell) -> T) {
    private val data = MutableList(rows * cols) { init(Cell(it / cols, it % cols)) }

    operator fun get(row: Int, col: Int): T = data[row * cols + col]
    operator fun set(row: Int, col: Int, value: T) { data[row * cols + col] = value }
    operator fun contains(cell: Cell) = cell.row in 0 until rows && cell.col in 0 until cols
}

class GetUserUseCase(private val repository: UserRepository) {
    operator fun invoke(id: String): User? = repository.find(id) // called as getUser(id)
}

interface UserRepository { fun find(id: String): User? }
data class User(val id: String)

fun main() {
    val board = Grid(3, 3) { "." }
    board[1, 1] = "X"
    println(board[1, 1])                  // X
    println(Cell(5, 0) in board)          // false
}
```

### Avoiding lambda allocations in a hot path

```kotlin
import android.content.Context
import android.graphics.Canvas
import android.view.View

class ChartView(context: Context) : View(context) {
    private var points: List<Pair<Float, Float>> = emptyList()

    // Allocated once: a comparator created inside onDraw would be a new object every frame
    private val byX = compareBy<Pair<Float, Float>> { it.first }

    fun setPoints(newPoints: List<Pair<Float, Float>>) {
        points = newPoints.sortedWith(byX)   // sort when data changes, not when drawing
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // forEach is inline: no lambda object here even though it looks like one (only the list's iterator)
        points.forEach { (x, y) -> canvas.drawCircle(x, y, 4f, paint) }
    }

    private val paint = android.graphics.Paint()
}
```

## Pitfalls and interview traps

> [!TRAP]
> **A bare `return` inside `forEach` "continues the loop".** `forEach` is inline, so `return` returns from the **enclosing function**. To skip an element use `return@forEach`; to stop the loop use a regular `for` loop, or `break` from the inline lambda (stable since Kotlin 2.2).

> [!TRAP]
> **"Lambdas always allocate."** A lambda passed to an inline function is not an object at all, and a non-capturing lambda needs only one shared instance on the JVM (recent D8 versions create a tiny object instead). The cost that matters is a capturing lambda passed to a non-inline function: one object per evaluation, plus a `Ref` box per captured `var`.

> [!TRAP]
> **"`inline` makes everything faster."** It removes the lambda object and call for functions that take lambdas. Inlining a function without function-type parameters gains nothing (the JIT and R8 already inline small methods) and grows code at every call site. Large public inline functions also freeze their bodies into consumers' bytecode.

> [!TRAP]
> **Mixing up `noinline` and `crossinline`.** `noinline` means "keep this lambda as an object" (to store or pass it on). `crossinline` means "inline it, but it runs in another context, so forbid non-local returns". The first changes cost; the second changes allowed control flow.

> [!TRAP]
> **Removing a SAM-converted lambda.** `addListener { }` followed by `removeListener { }` with the same text removes nothing: each lambda expression is a different object, and each conversion to a Java SAM type can be too. Store the listener in a `val` and pass the same reference to both calls.

> [!TRAP]
> **Declaring defaults on an override.** An overriding function cannot declare default values; it always uses the base declaration's defaults. If a subclass needs different defaults, it needs a different function (or a factory), not an override.

> [!TRAP]
> **Assuming `tailrec` fixes any recursion.** It applies only when the recursive call is the last operation. `n * factorial(n - 1)` is not a tail call (the multiplication happens after), and a call inside `try` is not either; the compiler warns and keeps the recursion.

> [!WARNING]
> **Non-local return skipping cleanup.** In a custom inline helper that does work after calling the lambda (commit a transaction, `apply()` an editor, end a trace section), a non-local `return` in the caller's lambda skips that work. Put cleanup in `try`/`finally` inside the inline function, as `use` and `measure`-style helpers do, or make the parameter `crossinline` if returns should be impossible.

> [!WARNING]
> **Lambdas that capture an Activity or Fragment.** A listener lambda that calls a member captures `this`. Registered with something longer-lived (a singleton, a repository callback, a static event bus), it keeps the whole screen alive. Unregister in the matching lifecycle callback, or expose a `Flow` and collect it with a lifecycle-aware scope.

## Interview questions

### Q1. How are default arguments implemented, and what does Java see?

The compiler emits the method with all parameters plus a synthetic static method, `name$default`, that takes the same parameters, an `int` bit mask and a marker object. A call that omits arguments calls the synthetic method with placeholder values and the mask; the synthetic method computes the defaults for the masked parameters and calls the real method. Defaults are evaluated on each call and can refer to earlier parameters.

Java sees only the full-arity method, so Java callers must pass every argument. `@JvmOverloads` generates overloads that drop trailing defaulted parameters one by one; it is common on custom `View` constructors (`context`, `attrs = null`, `defStyleAttr = 0`), with the known caveat that a `View` subclass should pass the right default style rather than `0` when that matters for theming.

### Q2. What does this print?

```kotlin
fun findFirstEven(values: List<Int>): String {
    values.forEach {
        if (it % 2 == 0) return "found $it"
        println("checked $it")
    }
    return "none"
}

fun main() {
    println(findFirstEven(listOf(1, 3, 4, 5)))
}
```

It prints `checked 1`, `checked 3`, then `found 4`.

`forEach` is an inline function, so the lambda's body is copied into `findFirstEven`, and the bare `return` is a non-local return from `findFirstEven` itself. The loop stops at 4, and 5 is never checked. If the lambda were passed to a non-inline function, a bare `return` would not compile; with `return@forEach` it would act like `continue` and the function would return `"none"` after checking every element.

### Q3. What is the difference between a lambda and an anonymous function?

Both create function values. A lambda (`{ x -> x * 2 }`) infers its return type from the last expression; a bare `return` inside it returns from the enclosing function, which is only allowed when the lambda is inlined. An anonymous function (`fun(x: Int): Int { return x * 2 }`) can declare its return type, and its `return` always returns from itself.

I reach for anonymous functions when a callback has several early exits that should leave only the callback, because `return@label` in a long lambda is easy to misread. Otherwise lambdas are idiomatic.

### Q4. How can a Kotlin lambda modify a captured local variable when Java does not allow it?

Java requires captured locals to be effectively final because the lambda receives a copy. Kotlin allows mutation by moving a captured `var` into a heap box: `Ref.IntRef`, `Ref.ObjectRef` and similar classes from `kotlin.jvm.internal`. The enclosing function and every lambda that captures the variable share the same box, so writes are visible on both sides.

The trade-offs: an extra allocation per captured `var`, and no thread safety, because the box is a plain field. If the lambda runs on another thread, increments race. For shared state I use `AtomicInteger` or a confined `MutableStateFlow`, and the compiler signals the risk by refusing smart casts on locals captured and modified in lambdas.

### Q5. What does a lambda compile to, and what does it cost on Android?

Since Kotlin 2.0, non-inlined lambdas compile by default to an `invokedynamic` call site bootstrapped by `LambdaMetafactory`, with the body in a private static method (SAM conversions have done this since 1.5). On Android, D8 desugars those call sites into synthetic classes at build time, so on device a lambda is an object of a generated class implementing `FunctionN` or the SAM interface.

The cost: next to nothing for a non-capturing lambda (a shared instance on the JVM; recent D8 versions create a tiny object instead), one allocation per evaluation for a capturing lambda, an extra `Ref` box per captured `var`, boxing of primitive arguments when invoked through the generic `FunctionN` interface, and some DEX size per lambda class (R8 merges many in release). A lambda passed to an inline function costs nothing: it is not an object.

> [!SENIOR]
> I relate this to measurable outcomes rather than folklore: lambda allocation rarely matters, except in per-frame or per-item code (`onDraw`, scroll listeners, comparators inside sorts, `RecyclerView` binding, hot Compose code). There I check with the Allocation tracker in the Android Studio profiler or a Perfetto trace, hoist the lambda to a field or make the helper inline, and let Compose's strong skipping handle callback lambdas in composables.

### Q6. What does `inline` do, and when should you not use it?

`inline` copies the function's body and the bodies of its lambda arguments into each call site. That removes the lambda object, the virtual `invoke` call and primitive boxing, and it enables non-local returns, `break`/`continue` from the lambda and `reified` type parameters.

I avoid it when the function has no function-type parameters (no lambda to remove, and the compiler warns), when the body is large (every call site grows, and DEX size and instruction cache suffer), when it is recursive (not allowed), and for public library functions whose body might change, because inline bodies are compiled into consumers and changes need a recompile. A public inline function also cannot use private or internal API unless it is marked `@PublishedApi internal`.

### Q7. Explain `noinline` and `crossinline` with an example of each.

`noinline` keeps one lambda parameter of an inline function as a real function object. You need it when the lambda is stored (`callbacks += onDone`), passed to a non-inline function, or returned. It loses non-local returns and pays the object cost.

`crossinline` keeps the lambda inlined but forbids non-local returns, because the lambda is invoked from another execution context: inside a `Runnable`, an anonymous object, a `setOnClickListener` lambda or a `Handler.post`. A non-local return from there would try to return from a function frame that has already finished, so the compiler requires `crossinline` before it will inline into a nested lambda. Example: `inline fun View.onDebouncedClick(crossinline action: (View) -> Unit)`, where `action` runs inside the click listener.

### Q8. How do reified type parameters work, and what are their limits?

Because an inline function's body is copied to each call site, the compiler knows the concrete type argument there and can substitute it. Marking a type parameter `reified` allows `T::class`, `T::class.java`, `is T` and `as T` with a real check. This is how `viewModels<MyViewModel>()`, `startActivity<T>()` helpers, Gson or Moshi adapters by type, and `inject<T>()` in Koin work without passing a `Class`.

Limits: only `inline` functions can declare reified parameters; Java cannot call them usefully (the compiled method throws `UnsupportedOperationException` if invoked directly); a non-reified `T` from an outer generic function cannot be passed through; and nested generic arguments still depend on the API (`typeOf<List<User>>()` gives a full `KType`, but a `Class` loses the `User`).

### Q9. `fun interface` or a function type: how do you choose?

Both accept lambdas. A function type such as `(Long) -> Long` is structural: concise, composable with standard library utilities, and any lambda with that shape fits. A `fun interface` is nominal: it has a name that documents intent and appears in stack traces, it can have default methods and KDoc, it cannot be accidentally confused with another function of the same shape, and Java callers implement a named interface instead of `Function1` with a `Unit` return.

I use function types for short-lived callbacks inside a module, and `fun interface` for public SDK callbacks, strategies bound in DI, and any API Java code calls. For anything that produces values over time, I prefer `Flow` or `suspend` functions to callbacks altogether.

### Q10. Why might `removeListener` not remove a listener that was added with a lambda?

Because the two lambdas are different objects. Two lambda expressions are two objects even when their text is the same, and converting a Kotlin function value to a Java SAM interface can create a new wrapper object each time. `addListener { handle() }` followed by `removeListener { handle() }` passes two distinct instances, and `equals` on them is identity.

The fix is to create the listener once, store it in a property, and pass that reference to both calls. Bound method references (`this::onChange`) are compared with `equals` that considers the receiver and the function in Kotlin, but after a SAM conversion you still get a new wrapper, so I store the converted object as well.

### Q11. What does this print?

```kotlin
open class Greeter {
    open fun greet(name: String = "guest") = "Hello, $name"
}

class LoudGreeter : Greeter() {
    override fun greet(name: String) = super.greet(name).uppercase()
}

fun main() {
    val a: Greeter = LoudGreeter()
    val b = LoudGreeter()
    println(a.greet())
    println(b.greet())
}
```

It prints `HELLO, GUEST` twice.

Default values belong to the base declaration and are inherited by overrides, which cannot redeclare them. Both calls go through the synthetic `greet$default` that fills `"guest"`, and dispatch is virtual, so `LoudGreeter.greet` runs in both cases. Contrast with extension functions, where dispatch is static by declared type; that is covered in the Extensions topic.

### Q12. What is `tailrec`, and when does it apply?

`tailrec` asks the compiler to replace a self-recursive call in tail position (the last operation of the function) with a jump back to the start, producing a loop. It prevents `StackOverflowError` for deep recursion and removes the call overhead.

It applies only to direct self-recursion where nothing happens after the call: `gcd(b, a % b)` qualifies, `n * fact(n - 1)` does not (the multiplication follows the call), and a call inside a `try`/`catch`/`finally` does not. It cannot be used on open functions. The compiler warns when the annotation has no effect. In practice, an explicit loop is usually just as clear, so I use `tailrec` when the recursive form is the natural specification of the algorithm.

### Q13. When is operator overloading a good idea?

When the operator's meaning is the obvious mathematical or collection meaning for the type: `+` on `Money` or vectors, `[]` on a grid or matrix, `in` for membership, `..` for ranges of a domain type, `compareTo` via `Comparable`. Readers understand them without looking up the implementation.

It is a bad idea when the operator encodes a domain action (`cart + item` that mutates, `user - permission`), when `plus` mutates its receiver, or when both `plus` and `plusAssign` exist on a type used as a `var` (then `a += b` is ambiguous and does not compile). `invoke` is a special case that is widely accepted on Android for use cases: `getUser(id)` reads like a function call and keeps the class injectable.

### Q14. What rules does an `infix` function follow?

It must be a member or an extension, have exactly one parameter, with no default value and no `vararg`, and be marked `infix`. Then `a to b` is `a.to(b)`.

Precedence matters: infix calls bind more loosely than arithmetic and range operators and more tightly than the elvis operator, `in`/`is` checks, comparisons, equality and boolean operators. So `1 + 2 to 3` is `Pair(3, 3)`, and `x shl 1 == y` compares the shifted value. Infix suits DSLs and readable builders (`"a" to 1`, `assertThat(x) isEqualTo y`, `1 until 10`); it should not be used for operations with side effects.

### Q15. What is the difference between a bound and an unbound function reference?

An unbound reference, `String::length` or `User::displayName`, takes the receiver as its first parameter: its type is `(String) -> Int`. A bound reference, `user::displayName` or `this::onClick`, captures a specific receiver object, so its type has no receiver parameter: `() -> String`.

The practical effect: unbound references are stateless and are often used with collections (`users.map(User::name)`), while bound references capture an object and therefore keep it alive like a lambda that uses `this`. In Compose, passing `viewModel::onSearch` as a callback is common; it is stable as long as the receiver is the same instance, and strong skipping compares such captured values when deciding whether a lambda changed.

### Q16. How would you find and fix lambda-related performance problems in an Android app?

I start from symptoms, not code: jank in a list or a custom view, GC churn visible in a Perfetto or system trace, or allocation spikes in the Android Studio memory profiler during scrolling. I record allocations for the scenario and group by allocation site.

Typical findings and fixes: a capturing lambda or `Comparator` created per frame or per bind (hoist to a field); `Sequence` chains used for small lists in hot code (use inline collection operations or a plain loop); non-inline higher-order helpers in a hot path that box primitives through `FunctionN` (make them `inline` or specialise them); listeners re-registered on each bind; and in Compose, lambdas capturing unstable values, which strong skipping handles in most cases but still shows up when the captured value changes identity every recomposition.

> [!SENIOR]
> I would stress verification and guardrails: a Macrobenchmark or a frame-timing test for the screen before and after, so the fix is measured rather than assumed; release builds with R8 for any measurement; and a lint or detekt rule, or a review checklist item, for allocation in `onDraw` and binding code. Micro-optimising lambdas outside hot paths is not worth the readability cost.

### Q17. A library exposes a public inline function. What are the risks for maintainers?

The function's body is copied into every consumer's bytecode at compile time. If a bug is fixed in the body, consumers keep the old code until they recompile against the new version. If the body calls internal API through `@PublishedApi`, that internal API becomes part of the binary contract: removing or changing it breaks consumers compiled against older versions at runtime with `NoSuchMethodError`.

So I keep public inline functions small and stable: thin wrappers that take a lambda and delegate the real work to a non-inline `@PublishedApi internal` function that can evolve. I treat `@PublishedApi` declarations as public API in the binary compatibility dump, and I avoid making a function inline just for micro-performance in a library. The legitimate reasons are reified types, non-local control flow and lambda-heavy hot paths.

### Q18. How do you design the callback surface of an Android SDK in Kotlin today?

I separate three shapes. A one-shot result is a `suspend` function returning a result type (`suspend fun pay(request): PaymentResult`), with a callback overload only for Java callers. A stream of values is a `Flow` (cold) or a `StateFlow` for observable state. A synchronous extension point the host app implements, such as a logger or an auth token provider, is a `fun interface`, because it is nominal, documentable, has default methods and is natural to implement from Java.

I avoid raw Kotlin function types in a public API that Java consumes (`Function1<String, Unit>` with `Unit.INSTANCE` returns is awkward), avoid callbacks that capture host objects without a clear unregister path, and avoid `inline` or `reified` entry points except for small convenience wrappers. For Java callers I add `@JvmOverloads` where defaults matter, and I check the API surface with the Binary Compatibility Validator.

> [!SENIOR]
> The lead-level point is that API shape decides misuse and support cost for years. A `suspend` + `Flow` surface ties cancellation to the caller's lifecycle and removes a whole class of leaks that callback SDKs create; a `fun interface` gives a stable, versionable extension point. I write those decisions down as API guidelines so that every team publishing a module follows the same rules.

## Problem solving

### Problem 1: A type-safe, version-aware `Bundle` helper

Write a helper to read a `Parcelable` from a `Bundle` without passing a `Class` argument, using the type-safe API where it is reliable, and explain each modifier you use.

#### Solution

```kotlin
import android.os.Build
import android.os.Bundle
import android.os.Parcelable

inline fun <reified T : Parcelable> Bundle.parcelable(key: String): T? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        getParcelable(key, T::class.java)
    } else {
        @Suppress("DEPRECATION")
        getParcelable(key) as? T
    }

inline fun <reified T : Parcelable> Bundle.requireParcelable(key: String): T =
    requireNotNull(parcelable<T>(key)) { "Missing ${T::class.java.simpleName} for key '$key'" }

// Usage in a Fragment:
// private val args by lazy { requireArguments().requireParcelable<CheckoutArgs>("args") }
```

Explanation:

- `reified` is what makes `T::class.java` legal: each call site gets a copy of the body with the concrete class. Without it, the caller would have to pass `CheckoutArgs::class.java`.
- `inline` is required for `reified`; it also means the tiny body is copied into callers, which is fine at this size.
- The API 34 check follows AndroidX's `BundleCompat`, which uses the type-safe overload only from API 34 because of a bug in the API 33 implementation. On older versions, `as? T` performs a real checked cast because `T` is reified.
- `requireParcelable` turns a missing argument into an error with a clear message instead of a `NullPointerException` later.

Each call is O(1) plus the cost of unparcelling. In production I would delegate to `BundleCompat.getParcelable(this, key, T::class.java)` inside the reified wrapper, so the version logic stays in one maintained place.

### Problem 2: Memoise a function with closures

Write `memoize` that wraps a pure function `(K) -> V` and caches results. Make it safe to call from several threads, and explain what the closure captures.

#### Solution

```kotlin
import java.util.concurrent.ConcurrentHashMap

fun <K : Any, V : Any> memoize(function: (K) -> V): (K) -> V {
    val cache = ConcurrentHashMap<K, V>()         // captured val: one map per memoized function
    return { key -> cache.getOrPut(key) { function(key) } }
}

// A local function can be recursive, which a lambda cannot do by name
fun fibonacci(n: Int): Long {
    val cache = HashMap<Int, Long>()
    fun fib(k: Int): Long = if (k < 2) k.toLong() else cache.getOrPut(k) { fib(k - 1) + fib(k - 2) }
    return fib(n)
}

fun main() {
    val slowSquare: (Int) -> Int = { Thread.sleep(100); it * it }
    val fastSquare = memoize(slowSquare)
    println(fastSquare(12))   // slow the first time
    println(fastSquare(12))   // cached
    println(fibonacci(80))    // 23416728348467685
}
```

What to explain:

- The returned lambda captures `cache` and `function`. `cache` is a `val`, so it is copied into the lambda object as a field; no `Ref` box is needed because the reference never changes, only the map's contents.
- `ConcurrentHashMap.getOrPut` (a Kotlin extension on `ConcurrentMap`) is safe to call concurrently, but two threads can both compute the value for the same key and one result wins. That is acceptable for pure functions. If computing twice is expensive or has side effects, use `computeIfAbsent`, which runs the function at most once per key (but must not recurse into the same map).
- `V : Any` excludes `null` results, because `getOrPut` cannot distinguish a cached `null` from a missing key.
- The recursive Fibonacci uses a local function and a `HashMap`, which is O(n) time and space, versus O(2^n) without the cache. It is single-threaded by design.
- The cache is unbounded. For production use on Android, I would use `LruCache` with a size limit.

### Problem 3: Composable validators with operators and infix

Build a tiny validation library: a validator takes a value and returns a list of error messages. Provide built-in rules, combine validators with `and`, and let callers write rules as lambdas. Usage should read like `notBlank and maxLength(20) and matches(Regex(...), "message")`.

#### Solution

```kotlin
fun interface Validator<in T> {
    fun validate(value: T): List<String>
}

// infix: reads naturally and keeps the composition visible
infix fun <T> Validator<T>.and(other: Validator<T>): Validator<T> =
    Validator { value -> this.validate(value) + other.validate(value) }

// operator invoke: lets a validator be called like a function
operator fun <T> Validator<T>.invoke(value: T): List<String> = validate(value)

val notBlank = Validator<String> { if (it.isBlank()) listOf("must not be blank") else emptyList() }

fun maxLength(max: Int) = Validator<String> {
    if (it.length > max) listOf("must be at most $max characters") else emptyList()
}

fun matches(regex: Regex, message: String) = Validator<String> {
    if (regex.matches(it)) emptyList() else listOf(message)
}

val username: Validator<String> =
    notBlank and maxLength(20) and matches(Regex("[a-z0-9_]+"), "only lowercase letters, digits and _")

fun main() {
    println(username("faye_99"))         // []
    println(username("Not Valid Name!")) // [only lowercase letters, digits and _]
    println(username(""))                // [must not be blank, only lowercase letters, digits and _]
}
```

Design points:

- `fun interface Validator<in T>` gives the concept a name, lets callers write rules as lambdas through SAM conversion, and the `in` variance lets a `Validator<CharSequence>` be used where a `Validator<String>` is needed (see the Generics topic).
- `and` is `infix` because the composition is the point of the API; it returns a new validator and mutates nothing.
- `invoke` is an operator because calling a validator is its only operation.
- Each validator is a lambda converted to the interface: one allocation per created rule, once, not per validation. Validation is O(total rule cost), and `+` on lists allocates a new list per combination step, which is fine for form-sized inputs. For large rule sets, collect into one `buildList` instead.
- A real form would return structured errors (an error code per field) rather than strings, so the UI can localise them; the composition design stays the same.

## Recap

- Default arguments compile to a synthetic `$default` method with a bit mask; overrides inherit the base defaults; Java needs `@JvmOverloads`.
- Named arguments document intent and skip defaults, but cannot be used when calling Java methods; spreading a `vararg` array copies it.
- Function types are `FunctionN` interfaces on the JVM; `A.(B) -> C` and `(A, B) -> C` are interchangeable values; non-inlined calls box primitives.
- Bare `return` in a lambda is non-local and needs an inline function; `return@label` is local; anonymous functions always return from themselves.
- Captured `var`s live in `Ref` boxes shared by the function and its lambdas, with no thread safety.
- Since Kotlin 2.0 lambdas use `invokedynamic`, which D8 desugars into classes on Android: capturing lambdas allocate per evaluation, non-capturing ones cost next to nothing.
- `inline` copies the function and its lambdas into callers: no objects, non-local returns, `reified` types; the costs are code size and bodies frozen into consumers.
- `noinline` keeps a lambda as an object; `crossinline` inlines it but forbids non-local returns because it runs in another context.
- `fun interface` enables SAM conversion for Kotlin interfaces; store converted listeners to remove them later.
- `tailrec` turns tail self-recursion into a loop; operators and `infix` should only express meanings that are obvious to every reader.
