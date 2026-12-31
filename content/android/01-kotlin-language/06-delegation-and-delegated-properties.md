---
title: Delegation & Delegated Properties
summary: Class delegation with by, property delegates and the getValue/setValue convention, lazy and its thread-safety modes, observable, vetoable, notNull and map delegates, custom delegates and provideDelegate, how delegates compile, and the Android delegates you use daily (viewModels, remember, mutableStateOf, DataStore, SavedStateHandle).
level: advanced
tags: [android, kotlin, delegation, delegated-properties, lazy, compose, viewmodel, datastore]
checked: 2026-12-23
---

## Overview

Kotlin has two features that share the keyword `by`:

- **Class delegation**: `class LoggingRepo(inner: Repo) : Repo by inner`. The compiler implements an interface by forwarding every member to another object. It is composition over inheritance without the boilerplate.
- **Delegated properties**: `val user by lazy { ... }`. The property's getter and setter call `getValue` and `setValue` on a delegate object. Laziness, observation, validation, storage in a map, in `SharedPreferences` or in Compose snapshot state all become reusable objects.

Android code is full of both: `by viewModels()`, `by activityViewModels()`, `by navArgs()`, `var count by remember { mutableStateOf(0) }`, `val Context.dataStore by preferencesDataStore("settings")`, `by savedStateHandle.saveable { ... }`. Interviewers ask about delegation to check whether you know what those one-liners do at runtime: when the ViewModel is actually created, why `lazy` is synchronised by default, why a `by lazy` view in a Fragment is a bug, what the compiler generates and what it costs.

At senior level the questions shift to design: decorators built with class delegation and their self-call trap, safe custom delegates for preferences or feature flags, and when a delegate hides too much.

## How it works under the hood

### Class delegation: generated forwarding methods

```kotlin
interface Analytics {
    fun track(event: String)
    fun flush()
}

class CountingAnalytics(private val inner: Analytics) : Analytics by inner {
    var count = 0
        private set

    override fun track(event: String) {
        count++
        inner.track(event)
    }
}
```

The compiler:

1. Stores the delegate expression in a private synthetic field (named `$$delegate_0` in the bytecode). When the delegate is a `val` constructor property, as `inner` is here, K2 reuses that property's field instead.
2. Generates an override for **every member of the interface** that you did not override yourself. Each body is a one-line forward: `override fun flush() = $$delegate_0.flush()`.
3. Leaves your explicit overrides alone.

```mermaid
flowchart LR
  C["caller"] --> W["CountingAnalytics"]
  W -->|"track: your override"| T["count plus one, then inner.track"]
  W -->|"flush: generated forward"| D["delegate_0.flush"]
  T --> I["inner Analytics"]
  D --> I
```

Rules that follow from this design:

- **Only interfaces** can be delegated. You cannot write `: SomeClass by x`, because the compiler needs a contract of abstract members to forward.
- **The delegate expression is evaluated once**, at construction, and stored. `class A(var impl: I) : I by impl` keeps forwarding to the original object even after `impl` is reassigned.
- **Members of `Any` are not delegated.** `equals`, `hashCode` and `toString` come from your class (or `Any`), not from the delegate.
- **No virtual self-calls.** If the delegate's own `trackAll()` calls `this.track()`, `this` is the delegate, not your wrapper, so your override of `track` is not called. This is the most important difference from inheritance (see the traps).
- Members with a default body in a **Kotlin** interface are forwarded to the delegate like abstract ones. **Java** default methods are not forwarded: the interface's default body runs on your wrapper, even if the delegate overrides it. The IDE flags this case.
- If two delegated interfaces declare the same member, you must override it to resolve the conflict.

### Why delegation instead of inheritance

| | Inheritance | Class delegation |
| --- | --- | --- |
| Works with final classes | No (Kotlin classes are final by default) | Yes: only the interface matters |
| Number of "parents" | One class | Many interfaces, each to its own delegate |
| Coupling | Subclass depends on base implementation details | Wrapper depends only on the interface |
| Self-calls through overrides | Yes (template method pattern) | No: the delegate never sees your overrides |
| Swapping implementation at runtime | No | Yes, pass a different delegate at construction |
| Boilerplate | None | None, the compiler writes the forwards |

Class delegation is the idiomatic way to write decorators (logging, caching, metrics, retry) around repositories and services, and to implement big interfaces such as `List<T>` or `Map<K, V>` while customising one or two members.

### The property delegate convention

For a property `val p: T by d` or `var p: T by d`, the delegate `d` must provide operator functions (as members or extensions):

```kotlin
operator fun getValue(thisRef: R, property: KProperty<*>): T
operator fun setValue(thisRef: R, property: KProperty<*>, value: T)   // only for var
```

- `thisRef` is the object that owns the property (its type `R` must be the owner type or a supertype; use `Any?` to allow any owner, `Nothing?` for top-level and local properties). Declaring `thisRef: Fragment` makes the delegate usable only in Fragments.
- `property` is a `KProperty<*>` describing the property, mainly used for `property.name`.

The standard library offers the convention as interfaces: `ReadOnlyProperty<in T, out V>`, `ReadWriteProperty<in T, V>` and `PropertyDelegateProvider<in T, out D>`. `ReadOnlyProperty` and `PropertyDelegateProvider` are `fun interface`s, so small read-only delegates can be lambdas; `ReadWriteProperty` has two abstract methods and needs an object or class.

### What the compiler generates

```kotlin
class Profile {
    var name: String by Validated("anonymous")
}
```

Conceptually becomes:

```kotlin
class Profile {
    private val name$delegate = Validated("anonymous")
    var name: String
        get() = name$delegate.getValue(this, this::name)
        set(value) = name$delegate.setValue(this, this::name, value)
}
```

On the JVM that means one extra field per delegated property (the delegate object), a getter and setter that call through it, and `KProperty` reference objects for `this::name`. The JVM backend historically materialises these references in a static array (`$$delegatedProperties`) on the owning class, created once per class rather than per access. Exact bytecode varies with the compiler version; check it with "Show Kotlin Bytecode" when it matters.

```mermaid
flowchart TD
  P["val name by Validated"] --> F["private field name delegate"]
  P --> G["getter calls getValue with this and the KProperty"]
  P --> S["setter calls setValue"]
  G --> K["KProperty reference created once per class"]
  F --> O["delegate object allocated once per instance"]
```

The compiler skips the `$delegate` field in some cases: when the delegate is a property reference (`by ::other`), a named `object`, a final `val` with a backing field and default getter in the same module, a constant, an enum entry, `this` or `null`. Delegating to another property (`var newName by ::oldName`) is compiled to direct access to `oldName`, so no `getValue` call and no `KProperty` object are needed.

Local variables can be delegated too: `val config by lazy { load() }` inside a function creates a local delegate and computes `load()` only if the variable is read.

### `provideDelegate`: hooking delegate creation

If the object on the right of `by` has an `operator fun provideDelegate(thisRef, property)`, the compiler calls it **once, when the property is initialised**, and uses its return value as the delegate:

```kotlin
private val name$delegate = Spec("x").provideDelegate(this, this::name)
```

It is the place to validate the property (its name, its owner), register it somewhere (a key registry, a list of settings), or choose an implementation based on the property. It runs at owner construction time, not at first access.

### `lazy` and its three thread-safety modes

`lazy(initializer)` returns a `Lazy<T>` whose `getValue` operator returns `value`. The first read runs the initializer and caches the result; later reads return the cached value. `Lazy` also exposes `isInitialized()`.

| Mode | Implementation idea | Initializer runs | Use when |
| --- | --- | --- | --- |
| `SYNCHRONIZED` (default) | `@Volatile` field plus double-checked locking on a lock (the `Lazy` itself unless you pass one) | Exactly once, other threads block | Value may be read from several threads |
| `PUBLICATION` | Compare-and-set on a volatile field, no lock | Possibly several times concurrently, first stored value wins | Initializer is cheap, side-effect free, contention is rare |
| `NONE` | Plain field, no synchronisation | Once if single-threaded; undefined under races | Only ever read on one thread, such as UI code on the main thread |

```mermaid
sequenceDiagram
  participant T1 as Thread1
  participant T2 as Thread2
  participant L as SynchronizedLazy
  T1->>L: read value, still uninitialised
  T1->>L: enter lock
  T2->>L: read value, still uninitialised
  T2->>L: wait for lock
  T1->>L: run initializer, store value, drop initializer
  T1->>L: leave lock
  T2->>L: enter lock, value now set, return it
```

Details that come up:

- **Exceptions**: if the initializer throws, nothing is cached. The exception propagates, and the next read runs the initializer again.
- **The initializer is released** after a successful run, so objects it captured can be garbage collected.
- **Recursion**: if the initializer reads its own property, the default mode re-enters on the same thread (the lock is reentrant) and recurses until `StackOverflowError`.
- **Cost**: one `Lazy` object per property per instance plus the captured lambda, and a volatile read on every access in the synchronised and publication modes. Negligible for most code, measurable in a hot loop or for thousands of small objects.

### `Delegates.observable`, `vetoable` and `notNull`

- `observable(initial) { property, old, new -> }`: the callback runs **after** every assignment. There is no equality check: assigning the same value calls the callback again.
- `vetoable(initial) { property, old, new -> Boolean }`: the callback runs **before** the assignment and returns whether to accept it.
- `notNull<T>()`: a non-null `var` without an initial value. Reading before the first write throws `IllegalStateException` ("Property x should be initialized before get."). Unlike `lateinit`, it works for primitive types, at the cost of boxing them and an extra object.

| | `lateinit var` | `Delegates.notNull()` | `by lazy` |
| --- | --- | --- | --- |
| `val` or `var` | `var` | `var` | `val` |
| Primitive types | Not allowed | Allowed (boxed) | Allowed (boxed in `Lazy<T>`) |
| Extra object | No, a plain field | Yes, the delegate | Yes, the `Lazy` and the lambda |
| Check if set | `::x.isInitialized` | No | `isInitialized()` on the `Lazy` instance |
| Who initialises | Any code, later (DI, `onCreate`) | Any code, later | The initializer, on first read |
| Error before init | `UninitializedPropertyAccessException` | `IllegalStateException` | none, it computes |

### Map-backed properties

A `Map<String, Any?>` has a `getValue` extension operator, and `MutableMap` has `setValue`, so a property can read and write a map entry named after the property:

```kotlin
class Payload(map: Map<String, Any?>) {
    val type: String by map      // map["type"] as String
    val count: Int by map        // map["count"] as Int
}
```

A missing key throws `NoSuchElementException`, and a value of the wrong type throws `ClassCastException` on read. It suits dynamic data (feature flag payloads, analytics params) when you control both sides, and is a poor substitute for real parsing at API boundaries.

### The Android delegates you use every day

| Delegate | Returns | What happens on first read |
| --- | --- | --- |
| `by viewModels()` (Activity or Fragment) | `Lazy<VM>` (`ViewModelLazy`) | Gets the owner's `ViewModelStore`, creates or reuses the ViewModel through the factory, caches it in the lazy |
| `by activityViewModels()` | `Lazy<VM>` | Same, with the host Activity's store |
| `by navArgs()` | `Lazy<Args>` (Safe Args) | Reads the Fragment's arguments bundle and builds the generated args class |
| `var x by remember { mutableStateOf(v) }` | the `MutableState<T>` itself, via `getValue`/`setValue` extensions | Each read goes to `state.value`, which the snapshot system records for recomposition |
| `var x by mutableStateOf(v)` in a ViewModel or state holder | `MutableState<T>` | Same read tracking, owned by the class instead of the composition |
| `val Context.dataStore by preferencesDataStore("settings")` | `ReadOnlyProperty<Context, DataStore<Preferences>>` | Creates the single DataStore for that file, then returns the same instance |
| `var text by savedStateHandle.saveable { mutableStateOf("") }` | a delegate backed by `SavedStateHandle` | Nothing new: at construction (through `provideDelegate`) it already restored the saved value or ran the initializer. The value is written whenever instance state is saved |

The common theme: the delegate decides **when** work happens (usually lazily, on first read) and **where** state lives (ViewModelStore, snapshot state, a file, a saved-state bundle). That is why reading a delegated property at the wrong lifecycle moment crashes even though the declaration compiled.

## Code examples

### Class delegation for decorators

```kotlin
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class Article(val id: String, val title: String)

interface ArticleRepository {
    suspend fun article(id: String): Article
    suspend fun search(query: String): List<Article>
    suspend fun bookmark(id: String)
}

/** Caches article() only. search() and bookmark() are forwarded unchanged by the compiler. */
class CachingArticleRepository(
    private val inner: ArticleRepository,
) : ArticleRepository by inner {

    private val mutex = Mutex()
    private val cache = HashMap<String, Article>()

    override suspend fun article(id: String): Article {
        mutex.withLock { cache[id] }?.let { return it }
        val fresh = inner.article(id)              // call outside the lock: no I/O while holding it
        mutex.withLock { cache[id] = fresh }
        return fresh
    }
}

/** Decorators compose: timing wraps caching wraps network. */
class TimedArticleRepository(
    private val inner: ArticleRepository,
    private val report: (name: String, millis: Long) -> Unit,
) : ArticleRepository by inner {
    override suspend fun search(query: String): List<Article> {
        val start = System.nanoTime()
        try {
            return inner.search(query)
        } finally {
            report("search", (System.nanoTime() - start) / 1_000_000)
        }
    }
}

// Wiring, for example in a Hilt @Provides function:
// val repo: ArticleRepository = TimedArticleRepository(CachingArticleRepository(network), metrics::record)
```

The Hilt module returns the interface type, so every consumer gets the decorated stack and none of them knows it is decorated.

### The self-call trap, demonstrated

```kotlin
interface Greeter {
    fun name(): String
    fun greet(): String = "Hello, ${name()}"   // calls name() on ITS OWN this
}

class DefaultGreeter : Greeter {
    override fun name() = "world"
}

class PoliteGreeter(inner: Greeter) : Greeter by inner {
    override fun name() = "dear guest"
}

fun main() {
    val polite = PoliteGreeter(DefaultGreeter())
    println(polite.name())    // "dear guest": your override
    println(polite.greet())   // "Hello, world": greet() is forwarded to the delegate,
                              // and the delegate's name() is DefaultGreeter.name()
}
```

With inheritance (`open class DefaultGreeter` and `class PoliteGreeter : DefaultGreeter()` overriding `name()`), `greet()` would print "Hello, dear guest". If you need the template-method behaviour, override `greet()` too, or restructure so the varying part is passed in.

### `lazy` modes and failure behaviour

```kotlin
import kotlin.concurrent.thread

class Graph {
    // Default SYNCHRONIZED: safe to read from any thread, runs exactly once
    val parser: Parser by lazy { Parser(loadGrammar()) }

    // NONE: only ever touched on the main thread, avoids the lock
    val formatter by lazy(LazyThreadSafetyMode.NONE) { java.text.NumberFormat.getInstance() }

    // PUBLICATION: cheap, idempotent, may run twice under contention, first value wins
    val cacheKey by lazy(LazyThreadSafetyMode.PUBLICATION) { listOf("graph", "v3", parser.grammar).joinToString("-") }

    private fun loadGrammar(): String = "grammar"
}

class Parser(val grammar: String)

var attempts = 0
val flaky: String by lazy {
    attempts++
    if (attempts < 3) error("not yet") else "ready after $attempts"
}

fun main() {
    repeat(3) {
        runCatching { flaky }.onFailure { println("failed: ${it.message}") }
    }
    println(flaky)   // "ready after 3": failures were not cached, each read retried

    val graph = Graph()
    val threads = List(4) { thread { println(graph.parser.grammar) } }
    threads.forEach { it.join() }   // Parser constructed once
}
```

### `observable` and `vetoable` in a custom View

```kotlin
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.util.AttributeSet
import android.view.View
import kotlin.properties.Delegates

class ProgressRing @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 8f }

    // vetoable: reject out-of-range values before they are stored
    var progress: Float by Delegates.vetoable(0f) { _, _, new -> new in 0f..1f }

    // observable: redraw after a change. The callback fires on EVERY assignment,
    // so compare old and new to avoid redundant invalidations.
    var ringColor: Int by Delegates.observable(0xFF6200EE.toInt()) { _, old, new ->
        if (old != new) {
            paint.color = new
            invalidate()
        }
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        paint.color = ringColor
        val inset = paint.strokeWidth
        canvas.drawArc(inset, inset, width - inset, height - inset, -90f, 360f * progress, false, paint)
    }
}
```

`vetoable` silently ignores a rejected value, which can hide caller bugs. When an invalid value is a programming error, a custom setter with `require(...)` is more honest. Note that `progress` above never calls `invalidate()`; combining validation and observation is a job for a small custom delegate or a plain setter.

### A custom delegate family for `SharedPreferences`

```kotlin
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

/** Delegates keyed by property name unless a key is given. thisRef is Any? so any owner can use them. */
class PrefDelegate<T>(
    private val prefs: SharedPreferences,
    private val key: String?,
    private val read: SharedPreferences.(String) -> T,
    private val write: SharedPreferences.Editor.(String, T) -> Unit,
) : ReadWriteProperty<Any?, T> {

    override fun getValue(thisRef: Any?, property: KProperty<*>): T =
        prefs.read(key ?: property.name)

    override fun setValue(thisRef: Any?, property: KProperty<*>, value: T) {
        prefs.edit { this.write(key ?: property.name, value) }   // edit {} commits with apply(): async disk write
    }
}

fun SharedPreferences.boolean(default: Boolean = false, key: String? = null) =
    PrefDelegate(this, key, { getBoolean(it, default) }, { k, v -> putBoolean(k, v) })

fun SharedPreferences.int(default: Int = 0, key: String? = null) =
    PrefDelegate(this, key, { getInt(it, default) }, { k, v -> putInt(k, v) })

fun SharedPreferences.string(default: String? = null, key: String? = null) =
    PrefDelegate(this, key, { getString(it, default) }, { k, v -> putString(k, v) })

class OnboardingPrefs(prefs: SharedPreferences) {
    var completed by prefs.boolean()                       // key "completed"
    var launchCount by prefs.int()                         // key "launchCount"
    var lastSeenVersion by prefs.string(key = "last_seen_version")
}
```

Trade-offs to state in an interview: reads are synchronous and hit an in-memory map after `SharedPreferences` has loaded, but the **first** access blocks until the file is read, which can cause main-thread jank or StrictMode violations. Keys derived from property names break silently if someone renames the property, which is why stable explicit keys are safer for anything persisted. For new code, Jetpack DataStore (asynchronous, `Flow`-based, transactional) is the recommended replacement; delegates still help when migrating legacy code.

### `provideDelegate`: catching duplicate keys at construction

```kotlin
import kotlin.properties.PropertyDelegateProvider
import kotlin.properties.ReadOnlyProperty
import kotlin.reflect.KProperty

data class Flag(val key: String, val default: Boolean)

/** Registry of feature flags declared as properties. */
abstract class FlagRegistry(private val overrides: Map<String, Boolean>) {
    private val _all = linkedMapOf<String, Flag>()
    val all: Collection<Flag> get() = _all.values

    // provideDelegate runs once per property when the registry is constructed
    protected fun flag(default: Boolean = false, key: String? = null) =
        PropertyDelegateProvider<FlagRegistry, ReadOnlyProperty<FlagRegistry, Boolean>> { _, property ->
            val flagKey = key ?: property.name
            check(flagKey !in _all) { "Duplicate flag key '$flagKey' on ${property.name}" }
            _all[flagKey] = Flag(flagKey, default)
            ReadOnlyProperty { _, _ -> overrides[flagKey] ?: default }
        }
}

class AppFlags(overrides: Map<String, Boolean>) : FlagRegistry(overrides) {
    val newCheckout by flag()
    val composeSettings by flag(default = true)
    // val oops by flag(key = "newCheckout")   // throws at construction: duplicate key
}

fun main() {
    val flags = AppFlags(overrides = mapOf("newCheckout" to true))
    println(flags.all.map { it.key })   // [newCheckout, composeSettings]: registered eagerly
    println(flags.newCheckout)          // true
}
```

Without `provideDelegate`, registration would only happen on first read, so a debug screen listing "all flags" would miss any flag nobody had read yet. Note the initialisation order: the base class's `_all` map is initialised before the subclass's delegated properties, so registration is safe.

### Compose and ViewModel delegates

```kotlin
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.SavedStateHandleSaveableApi
import androidx.lifecycle.viewmodel.compose.saveable

@Composable
fun Counter() {
    // remember keeps the MutableIntState across recompositions;
    // "by" calls getValue/setValue extensions that read and write intValue (no boxing)
    var count by remember { mutableIntStateOf(0) }
    Button(onClick = { count++ }) { Text("Clicked $count times") }
}

class SearchViewModel(savedStateHandle: SavedStateHandle) : ViewModel() {

    // Snapshot state owned by the ViewModel. The private setter keeps writes inside the class.
    var isLoading by mutableStateOf(false)
        private set

    // Survives configuration changes (ViewModel) AND process death (SavedStateHandle)
    @OptIn(SavedStateHandleSaveableApi::class)
    var query by savedStateHandle.saveable { mutableStateOf("") }
        private set

    fun onQueryChange(value: String) {
        query = value
    }
}

@Composable
fun SearchField(viewModel: SearchViewModel) {
    TextField(value = viewModel.query, onValueChange = viewModel::onQueryChange)
}
```

The two imports `androidx.compose.runtime.getValue` and `setValue` are required because the delegate operators are **extension functions** on `State` and `MutableState`. Forgetting them produces "Property delegate must have a 'getValue(Nothing?, KProperty0<*>)' method".

### Fragment delegates done right

```kotlin
import android.os.Bundle
import android.view.View
import androidx.fragment.app.Fragment
import androidx.fragment.app.activityViewModels
import androidx.fragment.app.viewModels
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ViewModel
import androidx.viewbinding.ViewBinding
import kotlin.properties.ReadOnlyProperty
import kotlin.reflect.KProperty

/** A ViewBinding delegate that drops the binding when the Fragment's view is destroyed. */
class FragmentViewBindingDelegate<T : ViewBinding>(
    private val bind: (View) -> T,
) : ReadOnlyProperty<Fragment, T> {

    private var binding: T? = null

    override fun getValue(thisRef: Fragment, property: KProperty<*>): T {
        binding?.let { return it }
        val view = checkNotNull(thisRef.view) { "${property.name} accessed outside the view lifecycle" }
        val bound = bind(view)
        val lifecycle = thisRef.viewLifecycleOwner.lifecycle
        // In onDestroyView the view lifecycle is already DESTROYED: return the binding, do not cache it
        if (lifecycle.currentState != Lifecycle.State.DESTROYED) {
            binding = bound
            lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) { binding = null }
            })
        }
        return bound
    }
}

fun <T : ViewBinding> Fragment.viewBinding(bind: (View) -> T) =
    FragmentViewBindingDelegate(bind)

class CartViewModel : ViewModel()
class SessionViewModel : ViewModel()

class CartFragment : Fragment(R.layout.fragment_cart) {
    private val viewModel: CartViewModel by viewModels()                 // scoped to this Fragment
    private val session: SessionViewModel by activityViewModels()        // shared with the Activity
    private val binding by viewBinding(FragmentCartBinding::bind)        // cleared when the view is destroyed

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        binding.checkout.setOnClickListener { /* viewModel.checkout() */ }
    }
}
```

`FragmentCartBinding` and `R.layout.fragment_cart` stand for the generated binding and layout of your module. The delegate observes the view lifecycle, so the binding (and therefore the whole view hierarchy) is not retained while the Fragment sits on the back stack without a view. Contrast with `private val title by lazy { requireView().findViewById<TextView>(R.id.title) }`, which caches the **first** view forever.

### Top-level extension delegates: DataStore

```kotlin
import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

// Declared ONCE at top level. The delegate instance is a single top-level object,
// so every Context in the process gets the same DataStore for "settings".
val Context.settingsDataStore: DataStore<Preferences> by preferencesDataStore(name = "settings")

private val DarkMode = booleanPreferencesKey("dark_mode")

class SettingsRepository(private val context: Context) {
    val darkMode: Flow<Boolean> = context.settingsDataStore.data.map { it[DarkMode] ?: false }

    suspend fun setDarkMode(enabled: Boolean) {
        context.settingsDataStore.edit { it[DarkMode] = enabled }
    }
}
```

This is the one legal way to "add state" to `Context` with an extension property: the state is not per-instance, it is a process-wide singleton created on first access. DataStore requires one active instance per file; creating a second one for the same file (for example by calling a factory in two places) fails with an `IllegalStateException` when both are used. The top-level delegate is how the library makes the right thing easy.

### Delegating to another property for safe renames

```kotlin
class Session {
    var accessToken: String? = null

    @Deprecated("Use accessToken", ReplaceWith("accessToken"))
    var token: String? by this::accessToken   // compiled to direct access, no delegate object
}
```

A cheap migration path for public API: old callers keep compiling with a deprecation warning and IDE quick fix, and the compiler generates plain accessors to `accessToken`.

## Pitfalls and interview traps

> [!TRAP]
> **"Class delegation works like inheritance, so my override is used everywhere."** Only for calls that come through your wrapper. When the delegate calls its own methods internally, `this` is the delegate, and your overrides are invisible to it. A `PoliteGreeter : Greeter by inner` that overrides `name()` still greets with the inner `name()` if `greet()` is forwarded. Override every member whose behaviour depends on the one you changed.

> [!TRAP]
> **"`class Wrapper(var impl: Api) : Api by impl` lets me swap implementations later."** The delegate expression is evaluated once in the constructor and stored in a hidden field. Reassigning `impl` changes the property, not the delegate. For runtime swapping, write the forwarding yourself or delegate to a stable proxy that reads a mutable reference.

> [!WARNING]
> **`by lazy` for views in a Fragment.** `val title by lazy { requireView().findViewById<TextView>(R.id.title) }` caches the view from the **first** `onCreateView`. After the Fragment goes to the back stack and comes back, it has a new view hierarchy, but `title` still points at the old, detached `TextView`: updates go nowhere, and the old hierarchy (with its Context) is leaked. Use a binding that is cleared in `onDestroyView`, or look views up in `onViewCreated`.

> [!TRAP]
> **"`lazy` is cheap, so use it everywhere."** The default mode takes a lock on first access and does a volatile read on every access, and every instance carries a `Lazy` object and a lambda. Fine for a few properties, wasteful on small objects created in thousands (list items, data models). For UI-only state, `LazyThreadSafetyMode.NONE` removes the synchronisation; for objects that are always needed, a plain `val` is simpler.

> [!TRAP]
> **"`Delegates.observable` only fires when the value changes."** It fires on every assignment, including assigning the same value. Compare `old != new` in the callback if you trigger expensive work (redraws, network calls). Compose's `mutableStateOf` is different: its default `structuralEqualityPolicy()` ignores writes of an equal value for invalidation purposes.

> [!TRAP]
> **"`by viewModels()` creates the ViewModel when the Fragment is created."** It returns a `Lazy`. The ViewModel is created (or fetched from the `ViewModelStore`) on first access. Accessing it too early fails: before the Fragment is attached you get "Can't access ViewModels from detached fragment", and in an Activity before `onCreate` the store is not available. Accessing it from a background thread is also wrong: `ViewModelProvider.get()` is `@MainThread`.

> [!WARNING]
> **Property-name keys in persisted delegates.** A `SharedPreferences` or `SavedStateHandle` delegate that uses `property.name` as the key breaks silently when someone renames the property in a refactor: the old value is orphaned and users lose their setting. Use explicit, stable keys for anything that survives an app update.

> [!TRAP]
> **"`by remember { mutableStateOf(x) }` and `= remember { mutableStateOf(x) }` are different features."** They store the same `MutableState`. With `by`, the property's getter and setter call `value` for you; with `=`, you write `.value` yourself. Recomposition tracking happens on reading `value` either way. The only real differences are syntax and that `by` needs the `getValue` and `setValue` imports.

## Interview questions

### Q1. What is class delegation in Kotlin and what does the compiler generate?

Class delegation lets a class implement an interface by forwarding the interface's members to another object: `class CachingRepo(inner: Repo) : Repo by inner`.

The compiler stores the delegate in a private synthetic field and generates an override for every interface member you did not write yourself. Each generated override simply calls the same member on the delegate. Your own overrides replace the generated ones.

It only works for interfaces, the delegate expression is evaluated once at construction, and `equals`, `hashCode` and `toString` are not delegated. It is the Kotlin way to write decorators and adapters without hand-writing forwarding methods.

### Q2. Why prefer delegation over inheritance? Give an Android example.

Inheritance couples you to the base class's implementation: protected state, the order of internal calls, its constructor. It requires the class to be open, which Kotlin classes are not by default, and you get only one superclass.

Delegation couples you only to the interface. It works with final implementations, you can delegate several interfaces to different objects, and you can stack wrappers in any order at wiring time.

Android example: a `TimedRepository(CachingRepository(NetworkRepository(api)))` stack, built in a Hilt module and exposed as the `Repository` interface. Metrics, caching and networking are separate, individually testable classes; each wrapper overrides only the members it changes.

> [!SENIOR]
> Mention the trade-off honestly: delegation loses template-method behaviour (no virtual self-calls), and deep decorator stacks make stack traces and debugging longer. I use it for cross-cutting concerns with a clear boundary (cache, metrics, retry, logging), not to share business logic.

### Q3. What does this print, and why?

```kotlin
interface Counter {
    fun increment()
    fun incrementTwice() { increment(); increment() }
}

class SimpleCounter : Counter {
    var value = 0
    override fun increment() { value++ }
}

class LoggingCounter(val inner: SimpleCounter) : Counter by inner {
    var logged = 0
    override fun increment() { logged++; inner.increment() }
}

fun main() {
    val c = LoggingCounter(SimpleCounter())
    c.incrementTwice()
    println("${c.inner.value} ${c.logged}")
}
```

It prints `2 0`. `incrementTwice()` is not overridden in `LoggingCounter`, so the compiler forwards it to `inner`. Inside `SimpleCounter.incrementTwice()` (the interface default it inherited), `increment()` is called on `this`, which is the `SimpleCounter`, not the wrapper. The logging override never runs.

With inheritance (`open class SimpleCounter`, `class LoggingCounter : SimpleCounter()`), the same code would print `2 2`, because the self-call would dispatch virtually to the subclass. The fix with delegation is to override `incrementTwice()` too, so it calls the wrapper's `increment()`.

One twist worth knowing: this forwarding applies to members with default bodies declared in Kotlin interfaces. If `Counter` were a Java interface with a `default` method, Kotlin would not forward it, the default body would run on the wrapper, and you would get `2 2`. Mixed Java and Kotlin interfaces are exactly where decorator bugs hide.

### Q4. How do delegated properties work? What must a delegate provide?

`val p: T by d` tells the compiler to implement `p`'s accessors by calling the delegate. The delegate must provide `operator fun getValue(thisRef: R, property: KProperty<*>): T`, and for a `var` also `operator fun setValue(thisRef: R, property: KProperty<*>, value: T)`. They can be members or extensions, which is how `Map`, `State` and `Lazy` are delegates without implementing an interface.

The compiler generates a hidden `p$delegate` field holding the delegate, a getter calling `getValue(this, ::p)` and a setter calling `setValue(this, ::p, value)`. `thisRef` is the owner (its declared type restricts where the delegate can be used), `property` gives metadata such as the name.

The stdlib's `ReadOnlyProperty`, `ReadWriteProperty` and `PropertyDelegateProvider` spell out the same contract. The first and last are `fun interface`s, so small read-only delegates can be lambdas.

### Q5. Explain `lazy`'s thread-safety modes. Which one would you use on Android?

`lazy` computes the value on first read and caches it. The mode controls what happens when several threads race on the first read:

- `SYNCHRONIZED` (default): double-checked locking with a volatile field. The initializer runs exactly once; other threads block until it finishes.
- `PUBLICATION`: no lock. Racing threads may each run the initializer; a compare-and-set stores the first result and everyone returns that value. Good for cheap, side-effect-free initialisers.
- `NONE`: no synchronisation at all. Fastest, and correct only if the property is only ever accessed from one thread.

On Android: keep the default for anything that can be touched from background threads (repositories, singletons built lazily, things used from coroutines on `Dispatchers.IO`). Use `NONE` for UI-only properties in Views, Activities and composable-adjacent classes that live on the main thread. Use `PUBLICATION` rarely, for cheap idempotent values where blocking a thread is worse than computing twice (after the first read it costs the same as the default).

> [!SENIOR]
> Add the caveats: the default mode locks on the `Lazy` object itself unless you pass a lock, so do not synchronise on that object elsewhere; and a slow initializer under `SYNCHRONIZED` read from the main thread blocks the UI, so heavy lazy work belongs behind a suspend function or an injected `Lazy<T>` resolved off the main thread.

### Q6. What happens if a `lazy` initializer throws? What if it reads its own property?

If the initializer throws, nothing is cached. The exception propagates to the reader, the `Lazy` stays uninitialised and keeps the initializer, and the next read runs the initializer again. That is useful for transient failures, but it means an expensive failing initializer is retried on every access, so callers may need their own back-off.

If the initializer reads its own property, the default mode is re-entered on the same thread (Java monitors are reentrant), finds the value still uninitialised, and runs the initializer again, recursing until `StackOverflowError`. With `NONE` the same recursion happens without the lock. Recursive lazy initialisation is a design bug, usually a cycle in the object graph.

### Q7. `lateinit`, `Delegates.notNull()` or `by lazy`: how do you choose?

- `lateinit var`: a non-null reference that some other code assigns later, such as field injection with Hilt (`@Inject lateinit var analytics: Analytics`) or a value set in `onCreate`. No extra object, no primitives, `::x.isInitialized` available, `UninitializedPropertyAccessException` if read early.
- `Delegates.notNull()`: the same idea for primitive types (`var port: Int by Delegates.notNull()`), at the cost of a delegate object and boxing. Rarely needed.
- `by lazy`: a `val` whose value the property itself knows how to compute, on first use. Thread-safe by default.

Rule of thumb: if the class can compute it, `lazy`; if someone outside provides it later, `lateinit`; if it is a primitive provided later, consider a nullable type or a sensible default before `notNull()`.

### Q8. What is the difference between `observable` and `vetoable`? What is a common bug with `observable`?

`Delegates.observable(initial) { prop, old, new -> }` runs its callback **after** each assignment. `Delegates.vetoable(initial) { prop, old, new -> Boolean }` runs **before** the assignment and stores the new value only if the callback returns `true`.

The common bug: assuming `observable` fires only on change. It fires on every assignment, even with an equal value. In a custom View, `var color by observable(...) { invalidate() }` redraws every time the binding code reassigns the same colour. Compare `old != new` inside the callback.

A second subtlety: `vetoable` rejects silently. If an invalid value means a caller bug, `require()` in a custom setter fails loudly and is easier to debug.

### Q9. How do map-backed delegated properties work, and when would you use them?

`Map<String, Any?>` has a `getValue` extension operator, and `MutableMap` has `setValue`. A property delegated to a map reads (and writes) the entry whose key is the property name, casting to the property type.

```kotlin
class FlagPayload(map: Map<String, Any?>) {
    val variant: String by map
    val rolloutPercent: Int by map
}
```

Good uses: dynamic payloads you control both sides of (remote config values, analytics parameters), quick prototyping, wrapping a `Bundle`-like structure. Pitfalls: a missing key throws `NoSuchElementException`, a wrong type throws `ClassCastException`, both at read time and often far from the source of the data, and renaming the property changes the key. At API boundaries, parse into a data class with a real serialiser instead.

### Q10. How do you write a custom property delegate? Show one.

Implement `ReadOnlyProperty<Owner, T>` or `ReadWriteProperty<Owner, T>` (or write the operator functions directly). Choose the `thisRef` type deliberately: `Any?` for a delegate usable anywhere, a specific type such as `Fragment` when the delegate needs the owner.

```kotlin
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

/** Trims and limits length on every write. */
class Sanitised(private val maxLength: Int, initial: String = "") : ReadWriteProperty<Any?, String> {
    private var value = initial
    override fun getValue(thisRef: Any?, property: KProperty<*>): String = value
    override fun setValue(thisRef: Any?, property: KProperty<*>, value: String) {
        this.value = value.trim().take(maxLength)
    }
}

class ProfileForm {
    var displayName by Sanitised(maxLength = 30)
    var bio by Sanitised(maxLength = 160)
}
```

The delegate encapsulates one rule and is reusable across properties and classes. Each delegated property gets its own delegate instance here, so state is per property, per owner instance.

### Q11. What is `provideDelegate` and when is it useful?

`provideDelegate` is an operator that, if present on the object to the right of `by`, is called once when the property is initialised (at owner construction), and its return value becomes the actual delegate. It receives the owner and the `KProperty`.

Use it to do work at declaration time rather than at first access: validate that a key is unique, register the property in a list (all feature flags, all settings shown on a debug screen), or choose a delegate implementation based on the property's name or annotations. Without it, such registration would only happen when someone reads the property, which is too late for "list all flags".

The stdlib's `PropertyDelegateProvider` fun interface makes it a lambda: `PropertyDelegateProvider { owner, property -> ReadOnlyProperty { _, _ -> ... } }`. `savedStateHandle.saveable { }` is built this way: it derives the saved-state key from the owner's class name and the property name.

### Q12. How does `by viewModels()` work? When is the ViewModel actually created?

`viewModels()` is a reified inline extension on `ComponentActivity` or `Fragment` that returns a `ViewModelLazy<VM>`, a `Lazy<VM>` holding three lambdas: how to get the `ViewModelStore`, how to get the factory, and how to get `CreationExtras`. Nothing happens at declaration.

On first access, `ViewModelLazy` asks a `ViewModelProvider` for the ViewModel class. The provider looks it up in the store by a key derived from the class name. If it exists (for example after a configuration change), it is returned; otherwise the factory creates it and the store keeps it. The result is cached in the lazy.

So the ViewModel is created on first access, and it must be accessed when the owner has a store: after the Fragment is attached, or in an Activity from `onCreate` on. `activityViewModels()` uses the Activity's store, and `viewModels(ownerProducer = { requireParentFragment() })` or Navigation's `navGraphViewModels()` change the scope.

> [!SENIOR]
> Point out what the delegate does not do: it does not make the ViewModel survive process death (that is `SavedStateHandle`), and it does not decide the scope for you. Choosing between Fragment, parent Fragment, nav graph and Activity scope is an architectural decision with memory and data-sharing consequences.

### Q13. Why is `by lazy { findViewById(...) }` in a Fragment a bug? How do you hold view references safely?

A Fragment's view hierarchy can be destroyed and recreated while the Fragment instance lives on (it goes to the back stack, `onDestroyView` runs, later `onCreateView` runs again). `lazy` caches the first `TextView` forever. After the view is recreated, the property still points at the old, detached view: UI updates go nowhere, and the old hierarchy, with its Context, cannot be collected until the Fragment dies.

Safe options:

- A nullable `_binding` set in `onCreateView` and cleared in `onDestroyView`, exposed through a non-null getter.
- A view binding delegate that observes `viewLifecycleOwner` and clears itself on destroy (as in the code example).
- Not storing views at all: pass the binding into a `render` function from `onViewCreated`, or move the screen to Compose.

The same reasoning applies to anything bound to the view lifecycle, including adapters that reference views and collectors started without `viewLifecycleOwner`.

### Q14. What exactly happens with `var count by remember { mutableStateOf(0) }`?

Three separate things:

1. `mutableStateOf(0)` creates a `MutableState<Int>`, a snapshot state object.
2. `remember { }` stores that object in the composition's slot table so the same instance comes back on every recomposition of this call site, until it leaves the composition.
3. `by` delegates the local variable `count` to that `MutableState`. Compose provides `getValue` and `setValue` as extension operators on `State` and `MutableState` (hence the two imports), which read and write `.value`.

Reading `count` reads `state.value`, and the snapshot system records that read so the current recompose scope is invalidated when the value changes. Writing `count++` writes `value`, which schedules recomposition of the scopes that read it (if the new value is not equal under the default structural equality policy).

Use `mutableIntStateOf` for primitives to avoid boxing; its delegate operators use `intValue`. `rememberSaveable` survives configuration changes and process death through the saved-state registry; `retain` (Compose 1.10) keeps values across configuration changes without serialisation but not across process death.

### Q15. What does a delegated property cost at runtime? When does it matter?

Per instance: one delegate object per delegated property (for example a `Lazy` plus its lambda, or an `ObservableProperty`), stored in a hidden field. Per access: a call to `getValue` or `setValue`, which is usually inlined by ART's compilers when the delegate is final and small. Per class: the `KProperty` reference objects, created once. Generic delegates box primitives (`Delegates.notNull<Int>()`, `lazy { 42 }` stores an `Integer`).

The compiler avoids the delegate field for property references, named objects, constants and similar optimised cases, and inline operator functions (such as Compose's `State.getValue`) are inlined at the call site.

It matters for objects created in large numbers (list item models, entities mapped by the thousand, objects allocated per frame) and in tight loops. It does not matter for screens, ViewModels or repositories. Measure with an allocation tracker before replacing delegates with hand-written code.

### Q16. Why is `preferencesDataStore` used as a top-level extension property delegate?

`val Context.settingsDataStore by preferencesDataStore("settings")` declares an extension property on `Context`, which on its own could not have state. The delegate (a `ReadOnlyProperty<Context, DataStore<Preferences>>`) is a single top-level object, so it can hold state: on first access it creates the DataStore, using the application context, and returns the same instance on every later access from any `Context`.

That design enforces DataStore's key rule: only one active instance per file in a process. Two instances writing the same file would corrupt each other, so DataStore detects it and throws. A top-level delegate makes the singleton the easiest thing to write.

In a Hilt codebase, I still expose the DataStore through a `@Singleton` provider rather than calling the extension everywhere, so tests can replace it with an instance backed by a temporary file.

### Q17. How do you migrate a renamed property without breaking callers? What does delegating to another property compile to?

Declare the old name as a deprecated property delegated to the new one:

```kotlin
var accessToken: String? = null

@Deprecated("Use accessToken", ReplaceWith("accessToken"))
var token: String? by this::accessToken
```

Callers keep compiling, get a warning with an automatic quick fix, and the compiler generates direct accessors to `accessToken`: no delegate field, no `getValue` call, no `KProperty` object. It is the cheapest form of delegation and a clean tool for API evolution in shared modules. For persisted data, though, a rename is a data migration, not a code alias.

### Q18. As a lead, what guidelines would you set for delegation in a codebase?

- **Class delegation for cross-cutting decorators only** (caching, metrics, logging, retries), always wired behind an interface, and always with a test that checks the members the decorator changes. Call out the self-call limitation in review.
- **Standard delegates are fine and expected**: `lazy`, `viewModels`, `remember`, `mutableStateOf`, `saveable`. Choose `lazy` modes deliberately in hot or shared code.
- **Custom delegates must earn their place**: they hide control flow and I/O behind a property read. A delegate that does disk or network I/O on access is a red flag; expose a suspend function or a `Flow` instead.
- **Explicit keys for persisted delegates**, never `property.name` alone.
- **No delegated view references with a lifetime longer than the view.**
- **Test custom delegates directly**, outside the classes that use them.

> [!SENIOR]
> The underlying principle: a property read should look cheap and side-effect free, because that is how every reader of the code will treat it. Delegation is excellent when it keeps that promise (laziness, observation, state tracking) and harmful when it breaks it (blocking I/O, hidden network calls, surprising crashes when read at the wrong lifecycle moment).

## Problem solving

### Problem 1: A resettable lazy

You cache an expensive per-user object (for example a configured API client) with `by lazy`. On logout it must be rebuilt for the next user. `lazy` cannot be reset. Write a thread-safe `resettableLazy` delegate with a `reset()` method.

#### Solution

```kotlin
import kotlin.properties.ReadOnlyProperty
import kotlin.reflect.KProperty

class ResettableLazy<T>(private val initializer: () -> T) : ReadOnlyProperty<Any?, T> {
    private object Uninitialised

    @Volatile private var value: Any? = Uninitialised
    private val lock = Any()

    override fun getValue(thisRef: Any?, property: KProperty<*>): T {
        val first = value
        if (first !== Uninitialised) {
            @Suppress("UNCHECKED_CAST")
            return first as T
        }
        return synchronized(lock) {
            val second = value
            if (second !== Uninitialised) {
                @Suppress("UNCHECKED_CAST")
                second as T
            } else {
                initializer().also { value = it }   // if it throws, nothing is cached
            }
        }
    }

    fun reset() {
        synchronized(lock) { value = Uninitialised }
    }
}

fun <T> resettableLazy(initializer: () -> T) = ResettableLazy(initializer)

class SessionScope(private val tokenProvider: () -> String) {
    private val clientDelegate = resettableLazy { ApiClient(tokenProvider()) }
    val client: ApiClient by clientDelegate

    fun onLogout() = clientDelegate.reset()
}

class ApiClient(val token: String)
```

How it works: double-checked locking, like `lazy`'s default mode. The volatile read on the fast path avoids taking the lock after initialisation. A private sentinel object distinguishes "not initialised" from a legitimately `null` value, so `T` can be nullable. Keeping a reference to the delegate object (`clientDelegate`) is how the owner reaches `reset()`, because a delegated property hides its delegate.

Trade-offs: a thread that read the old client just before `reset()` keeps using it until it finishes its call, which is usually acceptable; if not, the client itself needs a closed state. Cost: one volatile read per access after initialisation.

### Problem 2: What prints?

```kotlin
import kotlin.properties.Delegates

class Screen {
    var title: String by Delegates.observable("Home") { _, old, new ->
        println("title: $old -> $new")
    }
    val subtitle: String by lazy {
        println("computing subtitle")
        "for $title"
    }
}

fun main() {
    val s = Screen()
    s.title = "Home"
    println(s.subtitle)
    s.title = "Cart"
    println(s.subtitle)
}
```

#### Solution

```text
title: Home -> Home
computing subtitle
for Home
title: Home -> Cart
for Home
```

`observable` fires on every assignment, even when the value is equal, so the first line appears although nothing changed. `subtitle` is computed once, on first read, using the title at that moment; `lazy` does not track dependencies, so after the title changes it still returns `for Home`. If a value must follow its inputs, use a computed getter (`val subtitle get() = "for $title"`), or in Compose `derivedStateOf`, which does track the state it reads.

### Problem 3: A typed settings delegate with stable keys and change notifications

Design a delegate for user settings that: uses explicit keys, supports `Boolean`, `Int` and `String`, notifies a listener on actual changes only, and is unit-testable without Android.

#### Solution

```kotlin
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

/** Storage abstraction: SharedPreferences in production, a map in tests. */
interface KeyValueStore {
    fun <T> get(key: String, type: Class<T>): T?
    fun <T> put(key: String, value: T)
}

class InMemoryStore : KeyValueStore {
    private val map = HashMap<String, Any?>()
    override fun <T> get(key: String, type: Class<T>): T? = map[key]?.let(type::cast)
    override fun <T> put(key: String, value: T) { map[key] = value }
}

class Setting<T : Any>(
    private val store: KeyValueStore,
    private val key: String,
    private val default: T,
    private val type: Class<T>,
    private val onChange: (key: String, value: T) -> Unit,
) : ReadWriteProperty<Any?, T> {

    override fun getValue(thisRef: Any?, property: KProperty<*>): T = store.get(key, type) ?: default

    override fun setValue(thisRef: Any?, property: KProperty<*>, value: T) {
        val old = getValue(thisRef, property)
        if (old == value) return              // notify on real changes only
        store.put(key, value)
        onChange(key, value)
    }
}

// Reified factory: callers never pass Class objects
inline fun <reified T : Any> KeyValueStore.setting(
    key: String,
    default: T,
    noinline onChange: (String, T) -> Unit = { _, _ -> },
): Setting<T> = Setting(this, key, default, T::class.javaObjectType, onChange)

class UserSettings(store: KeyValueStore, onChange: (String, Any) -> Unit) {
    var notificationsEnabled by store.setting("notifications_enabled", true, onChange)
    var fontScalePercent by store.setting("font_scale_percent", 100, onChange)
    var language by store.setting("language", "en", onChange)
}

fun main() {
    val changes = mutableListOf<String>()
    val settings = UserSettings(InMemoryStore()) { key, value -> changes += "$key=$value" }
    settings.fontScalePercent = 100      // equal to default: no notification
    settings.fontScalePercent = 120
    settings.language = "de"
    println(changes)                     // [font_scale_percent=120, language=de]
}
```

Design points: explicit keys survive refactors; `T::class.javaObjectType` maps `Int` to `Integer` so `Class.cast` works on boxed values; the equality check gives the "real changes only" semantics that `Delegates.observable` lacks; the `KeyValueStore` seam keeps the delegate testable on the JVM, while the production implementation wraps `SharedPreferences` or, better, sits in front of DataStore with an in-memory cache. Each access is O(1). Passing `onChange: (String, Any) -> Unit` into `setting<T>` works because function types are contravariant in their parameters: a `(String, Any) -> Unit` is a `(String, T) -> Unit`.

## Recap

- Class delegation (`: I by d`) generates forwarding overrides for every interface member you do not override; the delegate is evaluated once, `Any` members are not delegated, and only interfaces can be delegated.
- Delegation has no virtual self-calls: the delegate never sees your overrides. Override every member whose behaviour depends on the ones you change.
- A delegated property compiles to a hidden `$delegate` field plus accessors calling `getValue`/`setValue` with `this` and a `KProperty`; property references, objects and constants are optimised.
- `provideDelegate` runs once at owner construction: use it to validate and register properties.
- `lazy` defaults to `SYNCHRONIZED`; `PUBLICATION` may run the initializer several times; `NONE` is for single-thread (UI) use. Failures are not cached; self-reads recurse.
- `observable` fires after every assignment with no equality check; `vetoable` rejects silently; `notNull` covers primitives that `lateinit` cannot.
- `by viewModels()` is a `ViewModelLazy`: creation on first access, from the owner's `ViewModelStore`, only once the owner is attached.
- Never cache Fragment views with `lazy`; clear bindings in `onDestroyView` or use a lifecycle-aware delegate.
- `by remember { mutableStateOf() }` delegates to a `MutableState` through extension operators; reads are tracked for recomposition. Use `mutableIntStateOf` for primitives.
- Top-level delegates such as `preferencesDataStore` give extension properties process-wide singleton state; persisted delegates need explicit, stable keys.
