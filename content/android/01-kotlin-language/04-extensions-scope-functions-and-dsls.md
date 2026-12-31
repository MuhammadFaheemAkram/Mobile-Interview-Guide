---
title: Extensions, Scope Functions & DSLs
summary: How extension functions and properties compile and resolve, the five scope functions and when to use each, and how to build type-safe DSLs with lambdas with receivers and @DslMarker, with Gradle KTS and Compose as worked examples.
level: core
tags: [android, kotlin, extensions, scope-functions, dsl, dslmarker, gradle-kts, compose]
checked: 2026-12-23
---

## Overview

Extensions let you add functions and properties to a type you do not own, without inheritance and without wrappers. Scope functions (`let`, `run`, `with`, `apply`, `also`) are five tiny inline functions in the standard library that run a block with an object in scope. Lambdas with receivers, the feature that powers `apply`, also power every Kotlin DSL you use on Android: Gradle Kotlin scripts, Compose layouts, `LazyColumn` content, Navigation graphs and kotlinx.serialization's `buildJsonObject`.

The three ideas are one mechanism seen from different angles: **a function that receives an object as an implicit `this`**. Interviewers ask about them because they reveal whether you understand what the compiler does with that receiver:

- Extensions are resolved **statically**, by the declared type at the call site. "Why did my override not run?" is the classic question.
- Scope functions differ only in two things: is the object `this` or `it`, and do you get the object back or the lambda's result. Candidates who memorise a table without the reasoning stumble on "what does this print" puzzles and on the `?.let { } ?: run { }` trap.
- DSLs are judged on design: how you prevent a nested block from calling the outer builder by accident (`@DslMarker`), how you keep the result immutable, and when a DSL is the wrong tool.

At senior level the conversation moves to API design: where extensions belong in a modular codebase, how they affect discoverability and binary compatibility, and when Kotlin 2.4 context parameters are a better fit than an extension receiver.

## How it works under the hood

### An extension is a static function with a hidden first parameter

```kotlin
// File: StringExtensions.kt, package com.example.text
fun String.initials(): String =
    split(' ').filter { it.isNotBlank() }.joinToString("") { it.first().uppercase() }
```

On the JVM the compiler emits a `public static final` method in a facade class named after the file (`StringExtensionsKt`). The receiver becomes the first parameter:

```java
// Roughly what the bytecode decompiles to
public final class StringExtensionsKt {
    @NotNull
    public static final String initials(@NotNull String $this$initials) { ... }
}
```

Consequences that interviewers probe:

- **No access to private members.** The function lives outside the class, so it sees only what any other code in that file and module could see. `internal` members are visible if the extension is in the same module.
- **No new state.** You cannot add a field to a class from outside, which is why extension properties cannot have initialisers or backing fields.
- **Java sees a utility method.** From Java you call `StringExtensionsKt.initials(name)`. `@file:JvmName("StringUtils")` gives the facade a nicer name.
- **Zero runtime cost beyond a static call.** No wrapper object, no reflection. The JIT or ART's compiler can inline it like any small static method.

### Static dispatch: the declared type decides

Because the extension is a static method, the compiler picks which one to call from the **static type** of the receiver expression, not the runtime class of the object.

```kotlin
open class Shape
class Rectangle : Shape()

fun Shape.describe() = "shape"
fun Rectangle.describe() = "rectangle"

fun printDescription(s: Shape) = println(s.describe())

printDescription(Rectangle())   // prints "shape"
```

```mermaid
flowchart LR
  A["call site: s.describe"] --> B["static type of s is Shape"]
  B --> C["compiler binds to Shape.describe"]
  C --> D["runtime object is Rectangle, ignored"]
  E["member function s.area"] --> F["invokevirtual: runtime class decides"]
```

If you need polymorphism, use a member function (open, overridable) or an interface. Extensions are for behaviour that does not need to vary by subclass.

### Resolution: members always win

When a member and an extension have the **same applicable signature**, the member wins and the compiler warns that the extension is shadowed. An extension can still **overload** a member with a different parameter list, because then the member is not applicable to that call.

```kotlin
class Logger { fun log(message: String) = println("member: $message") }

fun Logger.log(message: String) = println("extension")       // warning: shadowed by member
fun Logger.log(message: String, tag: String) = println("[$tag] $message") // fine: overload

Logger().log("hi")            // member: hi
Logger().log("hi", "Auth")    // [Auth] hi
```

Among extensions, closer scopes win: local declarations, then explicit imports, then declarations in the same package, then star imports, then default imports such as the standard library. This is why importing a library extension with the same name as a stdlib one silently changes which function runs, and why shared `utils` modules full of top-level extensions cause surprises.

> [!NOTE]
> The "member wins" rule is also a library evolution hazard. If a library later adds a member with the same signature as your extension, your extension silently stops being called after you upgrade. The compiler warning is the only signal, so keep warnings visible in CI.

### Nullable receivers

An extension can be declared on a nullable type. Inside, `this` may be `null`, and the call does not need a safe call operator:

```kotlin
fun String?.orPlaceholder(): String = if (this.isNullOrBlank()) "Not set" else this
val label = user.nickname.orPlaceholder()   // no ?. needed
```

The standard library uses this for `isNullOrEmpty`, `isNullOrBlank`, `orEmpty` and `toString()` on `Any?`. Combined with contracts, a nullable-receiver extension can even teach the compiler about smart casts (see the code examples).

### Extension properties

An extension property is a pair of static getter and setter methods. There is nowhere to store a value, so:

- No initialiser: `val String.slug: String = ...` does not compile.
- No `field` in accessors.
- You must write a getter (and a setter for `var`) that derives the value from the receiver's existing state.

```kotlin
val View.isRtl: Boolean
    get() = layoutDirection == View.LAYOUT_DIRECTION_RTL

var View.isVisibleOrGone: Boolean
    get() = visibility == View.VISIBLE
    set(value) { visibility = if (value) View.VISIBLE else View.GONE }
```

If you really need per-instance state for an object you do not own, you store it somewhere else: a `View` tag (`setTag(R.id.key, value)`), a `WeakHashMap` keyed by the receiver, or better, a wrapper type. An extension property **can** be delegated (the delegate is stored once, at top level), which is exactly how `val Context.dataStore by preferencesDataStore("settings")` works; the Delegation topic covers it.

### Companion object extensions

If a class has a companion object, you can extend it and call the function on the class name:

```kotlin
class Analytics { companion object }
fun Analytics.Companion.noop(): Analytics = Analytics()

val analytics = Analytics.noop()
```

This only works when the class declares a companion, even an empty one. Library authors add `companion object` to public types precisely so users can write factory extensions.

### Member extensions: two receivers

An extension declared **inside** a class has two implicit receivers:

- The **dispatch receiver**: the instance of the class that declares the extension. Dispatch on it is **virtual**.
- The **extension receiver**: the object the extension is called on. Dispatch on it is **static**, as for any extension.

```kotlin
open class Formatter {
    open fun Int.pretty(): String = "int $this"
    fun format(value: Int) = value.pretty()     // dispatch receiver is this Formatter
}

class CurrencyFormatter : Formatter() {
    override fun Int.pretty(): String = "$$this.00"
}

println(CurrencyFormatter().format(5))   // "$5.00": virtual on the dispatch receiver
```

Member extensions are only callable where the dispatch receiver is in scope. Compose uses this to make `Modifier.weight()` exist only inside a `Row` or `Column`: `weight` is a member extension of `RowScope` and `ColumnScope`.

### Lambdas with receivers

A function type can carry a receiver: `StringBuilder.() -> Unit`. Inside a lambda of that type, `this` is the receiver and its members can be called unqualified.

```kotlin
val greet: StringBuilder.(String) -> Unit = { name -> append("Hello, ").append(name) }
val sb = StringBuilder()
sb.greet("Ada")         // call as an extension
greet(sb, "Ada")        // or pass the receiver as the first argument
```

At the bytecode level the receiver is simply the first parameter of `Function2<StringBuilder, String, Unit>`. That is why non-literal values of `A.(B) -> C` and `(A, B) -> C` are interchangeable: you can assign one to the other. Only the **lambda literal** changes meaning: in `A.() -> Unit` the object is `this`, in `(A) -> Unit` it is `it`.

### Scope functions: two questions decide everything

All five are inline extension (or top-level) functions in `kotlin/Standard.kt`. Simplified signatures:

```kotlin
inline fun <T, R> T.let(block: (T) -> R): R = block(this)
inline fun <T, R> T.run(block: T.() -> R): R = block()
inline fun <R> run(block: () -> R): R = block()
inline fun <T, R> with(receiver: T, block: T.() -> R): R = receiver.block()
inline fun <T> T.apply(block: T.() -> Unit): T { block(); return this }
inline fun <T> T.also(block: (T) -> Unit): T { block(this); return this }
inline fun <T> T.takeIf(predicate: (T) -> Boolean): T? = if (predicate(this)) this else null
inline fun <T> T.takeUnless(predicate: (T) -> Boolean): T? = if (!predicate(this)) this else null
```

Each also declares a contract `callsInPlace(block, InvocationKind.EXACTLY_ONCE)`, which lets you initialise a `val` inside the block and lets the compiler reason about definite assignment.

| Function | Object inside the block | Returns | Extension? | Typical use |
| --- | --- | --- | --- | --- |
| `let` | `it` | lambda result | yes | null-safe mapping: `x?.let { ... }` |
| `run` | `this` | lambda result | yes | compute a value using the object's members |
| `run` (no receiver) | none | lambda result | no | a scoped block that produces a value |
| `with` | `this` | lambda result | no (argument) | several calls on a non-null object |
| `apply` | `this` | the object | yes | configure an object, builder style |
| `also` | `it` | the object | yes | side effects in a chain: log, validate, assert |
| `takeIf` | `it` | object or `null` | yes | keep the value only if a predicate holds |

```mermaid
flowchart TD
  Q1["Do you need the object back?"] -->|"yes"| Q2["Configure it via its members?"]
  Q2 -->|"yes"| APPLY["apply"]
  Q2 -->|"no, side effect"| ALSO["also"]
  Q1 -->|"no, a result"| Q3["Is the object nullable or do you want it named?"]
  Q3 -->|"yes"| LET["let"]
  Q3 -->|"no"| Q4["Already have the object as an argument?"]
  Q4 -->|"yes"| WITH["with"]
  Q4 -->|"no"| RUN["run"]
```

Because they are `inline`, scope functions allocate nothing: the lambda body is pasted at the call site. A `return` inside them is a **non-local** return from the enclosing function, which is legal and occasionally surprising (use `return@let` for a local one).

### How a type-safe DSL is built

A Kotlin DSL is ordinary code that combines four features:

1. **Lambdas with receivers**, so that inside `section { ... }` the builder's functions are callable without a prefix.
2. **Builder classes** that collect configuration and produce an immutable result at the end.
3. **`@DslMarker`**, to stop inner blocks from implicitly calling outer builders.
4. Optional syntax sugar: `infix` functions, `operator fun invoke`, `operator fun String.unaryPlus()`, default and named arguments.

```kotlin
fun menu(build: MenuBuilder.() -> Unit): Menu = MenuBuilder().apply(build).build()
```

The pattern `Builder().apply(block).build()` is the heart of almost every DSL. `apply` runs the user's lambda with the builder as `this`, then the builder turns its mutable state into an immutable value.

### `@DslMarker`: controlling implicit receivers

Inside nested lambdas with receivers, **all** outer receivers stay in scope as implicit receivers. Without protection, this compiles and does the wrong thing:

```kotlin
menu {
    section("Account") {
        item("Profile")
        section("Oops")   // resolves to the OUTER MenuBuilder.section: a sibling, not a child
    }
}
```

`@DslMarker` fixes this. You declare an annotation class annotated with `@DslMarker` and put it on every builder type. When two implicit receivers carry the same marker, only the innermost one can be used implicitly. Outer ones are still reachable explicitly with a labelled `this@menu`.

```mermaid
flowchart TD
  M["menu lambda: this is MenuBuilder"] --> S["section lambda: this is SectionBuilder"]
  S --> I["item call: resolves on SectionBuilder"]
  S -.->|"blocked by DslMarker"| X["implicit call on outer MenuBuilder"]
  S -->|"allowed"| E["explicit this@menu.section"]
```

The rule applies to receivers whose **types** are annotated with the same marker, including through supertypes. It does not restrict explicit receivers, `it` parameters, or receivers from different markers.

### Gradle Kotlin DSL under the hood

`build.gradle.kts` files are Kotlin scripts compiled against the Gradle API plus generated code:

- Blocks such as `android { }` and `kotlin { }` are calls to functions that take an `Action<T>` (a few, such as `dependencies { }`, are Kotlin DSL functions that take a lambda with receiver directly). Gradle compiles scripts with the **SAM-with-receiver** compiler plugin, so a lambda passed where `Action<T>` is expected gets `T` as its receiver rather than as `it`.
- **Type-safe model accessors** (`android { }`, `implementation(...)`, `libs.androidx.core.ktx`) are extension functions and properties that Gradle generates for the plugins applied in the `plugins { }` block and for the version catalog. They do not exist for plugins applied imperatively, and they are not generated inside binary convention plugins, where you write `extensions.configure<ApplicationExtension> { }` instead.
- The `plugins { }` block is extracted and evaluated first, in a restricted mode, which is why you cannot use arbitrary variables in it.

### Compose as a DSL

Compose looks like a builder DSL but works differently: composable functions **emit** nodes into the composition as a side effect instead of returning values. Its DSL-like parts are built from the same Kotlin features:

- Layout content lambdas have receivers: `Column(content: @Composable ColumnScope.() -> Unit)`. The scope gives access to `Modifier.weight()` and `Modifier.align()` as member extensions, so they only compile in the right parent.
- The layout scopes are annotated with `@LayoutScopeMarker`, a `@DslMarker`. Inside a `Box` nested in a `Row`, the `Row`'s `weight` is not implicitly available.
- `LazyColumn { item { } items(list) { } }` is a genuine builder: `LazyListScope` is not composable, its functions record item intervals, and only the item content lambdas are composable. It is annotated with `@LazyScopeMarker`.
- Navigation Compose's `NavHost { composable<Route> { } }` builds a `NavGraph` through `NavGraphBuilder`, marked with `@NavDestinationDsl`.

## Code examples

### A small, well-behaved Android extension file

```kotlin
// core/ui/src/main/kotlin/com/example/core/ui/ViewExtensions.kt
package com.example.core.ui

import android.content.Context
import android.util.TypedValue
import android.view.View
import android.widget.Toast
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

/** Converts dp to pixels using this context's display metrics. */
fun Context.dpToPx(dp: Float): Float =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, dp, resources.displayMetrics)

fun Context.toast(message: CharSequence, long: Boolean = false) {
    Toast.makeText(this, message, if (long) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show()
}

/** Visible when the condition holds, GONE otherwise. Reads better than if/else at call sites. */
fun View.showIf(condition: Boolean) {
    visibility = if (condition) View.VISIBLE else View.GONE
}

/**
 * Collects this flow while the owner is at least [minState].
 * Wraps the repeatOnLifecycle boilerplate that every View-based screen repeats.
 */
fun <T> Flow<T>.collectIn(
    owner: LifecycleOwner,
    minState: Lifecycle.State = Lifecycle.State.STARTED,
    action: suspend (T) -> Unit,
): Job = owner.lifecycleScope.launch {
    owner.repeatOnLifecycle(minState) {
        collect { action(it) }
    }
}
```

Usage in a Fragment: `viewModel.state.collectIn(viewLifecycleOwner) { render(it) }`. Note the receiver choice: `collectIn` extends `Flow<T>` because the flow is the subject of the sentence, and the lifecycle owner is a parameter. Picking the receiver that reads naturally is most of the design work. Android KTX (`core-ktx`, `fragment-ktx`, `lifecycle-runtime-ktx`) is built the same way: `View.isVisible`, `bundleOf`, `SharedPreferences.edit { }`, `Context.getSystemService<T>()`.

### Static dispatch and member precedence, demonstrated

```kotlin
open class Screen { open fun title() = "Screen" }
class HomeScreen : Screen() { override fun title() = "Home" }

fun Screen.analyticsName() = "screen_generic"
fun HomeScreen.analyticsName() = "screen_home"

fun track(screen: Screen) {
    // Member: virtual dispatch on the runtime class
    println(screen.title())          // "Home"
    // Extension: static dispatch on the declared type (Screen)
    println(screen.analyticsName())  // "screen_generic"
}

fun main() {
    track(HomeScreen())
    // Fix: make analyticsName a member (open/abstract) or dispatch explicitly
    val name = when (val s: Screen = HomeScreen()) {
        is HomeScreen -> s.analyticsName()   // smart cast: static type is now HomeScreen
        else -> s.analyticsName()
    }
    println(name)                        // "screen_home"
}
```

### Nullable receiver with a contract

```kotlin
import kotlin.contracts.ExperimentalContracts
import kotlin.contracts.contract

@OptIn(ExperimentalContracts::class)
fun String?.isPresent(): Boolean {
    contract { returns(true) implies (this@isPresent != null) }
    return !this.isNullOrBlank()
}

fun greet(name: String?) {
    if (name.isPresent()) {
        // Smart cast to String thanks to the contract: no !! or ?. needed
        println("Hello, ${name.uppercase()}")
    }
}
```

The standard library's `isNullOrEmpty` and `isNullOrBlank` use the same contract (`returns(false) implies (this != null)`), which is why `if (!s.isNullOrEmpty()) s.length` compiles. Contracts still require the `ExperimentalContracts` opt-in for your own declarations.

### Scope functions in realistic Android code

```kotlin
import android.app.Notification
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.os.Bundle
import android.util.Log
import androidx.core.app.NotificationCompat

class Example(private val context: Context) {

    // apply: configure an object and keep it
    val outlinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 4f
    }

    // apply on Intent and Bundle: builder style for mutable framework objects
    fun detailIntent(id: String): Intent =
        Intent(context, DetailActivity::class.java).apply {
            putExtra(EXTRA_ID, id)
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }

    // let: map a nullable value, null stays null
    fun restoreQuery(state: Bundle?): String? =
        state?.getString(KEY_QUERY)?.let { it.trim().ifEmpty { null } }

    // also: a side effect in a chain without breaking it
    fun buildNotification(title: String): Notification =
        NotificationCompat.Builder(context, CHANNEL_ID)
            .setContentTitle(title)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .build()
            .also { Log.d(TAG, "Built notification ${it.hashCode()}") }

    // run: compute a value from the receiver's members (disk I/O: call it off the main thread)
    fun cacheSizeLabel(): String = context.cacheDir.run {
        val bytes = walkTopDown().filter { it.isFile }.sumOf { it.length() }
        "$name: ${bytes / 1024} KB"
    }

    // with: several calls on an object you already have as a value
    fun describe(paint: Paint): String = with(paint) {
        "style=$style width=$strokeWidth alpha=$alpha"
    }

    // takeIf: keep only a valid value, then continue with let or elvis
    fun parsePort(raw: String): Int =
        raw.toIntOrNull()?.takeIf { it in 1..65_535 } ?: DEFAULT_PORT

    companion object {
        private const val TAG = "Example"
        private const val EXTRA_ID = "id"
        private const val KEY_QUERY = "query"
        private const val CHANNEL_ID = "sync"
        private const val DEFAULT_PORT = 443
    }
}

class DetailActivity : android.app.Activity()
```

### A type-safe settings DSL with `@DslMarker`

A realistic DSL: feature teams describe a settings screen declaratively, and one Compose renderer draws every screen consistently.

```kotlin
// The marker: every builder in this DSL carries it
@DslMarker
annotation class SettingsDsl

// The immutable model the DSL produces
data class SettingsScreen(val title: String, val sections: List<Section>)
data class Section(val title: String, val rows: List<Row>)

sealed interface Row {
    val key: String
    data class Toggle(override val key: String, val label: String, val default: Boolean) : Row
    data class Link(override val key: String, val label: String, val route: String) : Row
    data class Choice(
        override val key: String,
        val label: String,
        val options: List<String>,
        val default: String,
    ) : Row
}

@SettingsDsl
class SettingsScreenBuilder(private val title: String) {
    private val sections = mutableListOf<Section>()

    fun section(title: String, build: SectionBuilder.() -> Unit) {
        sections += SectionBuilder(title).apply(build).build()
    }

    fun build(): SettingsScreen {
        val keys = sections.flatMap { s -> s.rows.map { it.key } }
        val duplicates = keys.groupingBy { it }.eachCount().filterValues { it > 1 }.keys
        require(duplicates.isEmpty()) { "Duplicate setting keys: $duplicates" }
        return SettingsScreen(title, sections.toList())
    }
}

@SettingsDsl
class SectionBuilder(private val title: String) {
    private val rows = mutableListOf<Row>()

    fun toggle(key: String, label: String, default: Boolean = false) {
        rows += Row.Toggle(key, label, default)
    }

    fun link(key: String, label: String, route: String) {
        rows += Row.Link(key, label, route)
    }

    fun choice(key: String, label: String, build: ChoiceBuilder.() -> Unit) {
        val choice = ChoiceBuilder().apply(build)
        val default = requireNotNull(choice.default) { "choice '$key' needs a default" }
        require(default in choice.options) { "default '$default' is not an option of '$key'" }
        rows += Row.Choice(key, label, choice.options.toList(), default)
    }

    fun build(): Section = Section(title, rows.toList())
}

@SettingsDsl
class ChoiceBuilder {
    internal val options = mutableListOf<String>()
    var default: String? = null

    // Unary plus as sugar: +"Light" adds an option
    operator fun String.unaryPlus() { options += this }
}

fun settingsScreen(title: String, build: SettingsScreenBuilder.() -> Unit): SettingsScreen =
    SettingsScreenBuilder(title).apply(build).build()

// Usage
val accountSettings = settingsScreen("Settings") {
    section("Appearance") {
        choice("theme", "Theme") {
            +"System"
            +"Light"
            +"Dark"
            default = "System"
        }
        toggle("dynamic_color", "Dynamic colour", default = true)
    }
    section("Account") {
        link("profile", "Profile", route = "profile")
        // section("Nested") { }  // does not compile: DslMarker blocks the outer receiver
    }
}
```

Design notes worth saying out loud:

- The builders are mutable, the product (`SettingsScreen`) is immutable data. Callers can never mutate a screen after it is built.
- Validation happens in `build()`, at the moment the whole structure is known, with clear messages.
- `@SettingsDsl` turns the classic nesting bug into a compile error.
- The model is plain data, so it is trivially unit-tested: assert on `accountSettings.sections` without any UI.

### Gradle Kotlin DSL and a convention plugin

The same `android { }` block, first in a module script (generated accessors), then inside a binary convention plugin (no accessors, explicit extension lookup).

```kotlin
// feature/profile/build.gradle.kts
plugins {
    alias(libs.plugins.android.library)   // AGP 9: Kotlin support is built in
}

android {                         // generated accessor: Project.android(Action<LibraryExtension>)
    namespace = "com.example.feature.profile"
    compileSdk = 37
    defaultConfig {               // Action<...> lambda with receiver thanks to SAM-with-receiver
        minSdk = 24
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)   // accessor generated from the version catalog
    testImplementation(libs.junit)
}
```

```kotlin
// build-logic/convention/src/main/kotlin/AndroidLibraryConventionPlugin.kt
import com.android.build.api.dsl.LibraryExtension
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.kotlin.dsl.configure

class AndroidLibraryConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("com.android.library")

        // No generated "android { }" accessor here: look the extension up by type
        extensions.configure<LibraryExtension> {
            compileSdk = 37
            defaultConfig.minSdk = 24
            testOptions.unitTests.isReturnDefaultValues = true
        }
    }
}
```

`with(target) { ... }` is a scope function doing real work here: it makes `Project` the receiver so the plugin body reads like a build script. `configure<T>` is a reified inline extension from `org.gradle.kotlin.dsl`.

### Compose: scoped modifiers through member extensions

```kotlin
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.LayoutScopeMarker
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

// A scope that exists only inside InfoCard's content lambda
@LayoutScopeMarker
@Immutable
interface InfoCardScope {
    // Member extension: callable only where an InfoCardScope receiver is in scope
    fun Modifier.cardBody(): Modifier = this.padding(horizontal = 16.dp, vertical = 8.dp)
}

private object InfoCardScopeInstance : InfoCardScope

@Composable
fun InfoCard(title: String, content: @Composable InfoCardScope.() -> Unit) {
    Card {
        Column {
            Text(title, modifier = Modifier.padding(16.dp))
            InfoCardScopeInstance.content()   // invoke the lambda with the scope as receiver
        }
    }
}

@Composable
fun ProfileCard() {
    InfoCard(title = "Profile") {
        Text("Signed in", modifier = Modifier.cardBody())   // compiles: InfoCardScope is a receiver
    }
    // Text("x", Modifier.cardBody())  // outside the lambda: unresolved reference
}
```

This is the same technique `RowScope.weight` uses. The API makes a wrong call impossible instead of documenting "only use inside InfoCard".

## Pitfalls and interview traps

> [!TRAP]
> **"Extensions are overridden like methods."** They are not. An extension is chosen at compile time from the declared type of the receiver expression. `fun Shape.describe()` and `fun Rectangle.describe()` called through a `Shape` reference always call the `Shape` version. If behaviour must vary by runtime type, make it a member or put it behind an interface.

> [!TRAP]
> **"`x?.let { a() } ?: run { b() }` is an if/else."** Only when `a()` never returns `null`. The elvis applies to the **result of `let`**, so if the `let` block evaluates to `null`, `b()` runs as well. `prefs.token?.let { cache.get(it) } ?: run { refresh() }` refreshes whenever the cache misses, not only when the token is absent. Use a plain `if (x != null) ... else ...` when you mean if/else.

> [!TRAP]
> **"Inside `apply`, `action = action` copies my value."** Unqualified names resolve to a local variable or parameter first, then to the **closest receiver**. If your `action` is a property of the enclosing class, both sides of `Intent().apply { action = action }` refer to `Intent.action`, so the line is a no-op. If it is a function parameter, both sides refer to the parameter and the line does not compile (parameters cannot be reassigned). The same happens with `text`, `id`, `tag` and `title` on Android types. Write `action = this@Outer.action` for a property and `this.action = action` for a parameter.

> [!TRAP]
> **"`?.let` and an `if (x != null)` check are equivalent."** Not for mutable properties. `if (user != null) user.name` does not compile when `user` is a `var` property (another thread could set it to `null`), while `user?.let { it.name }` reads the property **once** and works on that snapshot. Snapshotting is the real reason `?.let` exists, not style.

> [!TRAP]
> **"Scope functions allocate a lambda."** They are `inline`, so the lambda body is copied to the call site with no `Function` object. The cost is readability, not performance. A `return` inside them returns from the enclosing function (non-local return); use `return@let` to leave only the block.

> [!WARNING]
> **Extension properties that pretend to have state.** A `var View.analyticsId: String` that writes to a global `HashMap<View, String>` leaks every view it touches. Use `View.setTag(R.id.analytics_id, value)` (scoped to the view's lifetime) or a `WeakHashMap`, or do not use an extension property at all.

> [!TRAP]
> **"`@DslMarker` stops me from calling outer builders entirely."** It only blocks **implicit** access to an outer receiver annotated with the same marker. `this@menu.section(...)` still works, which is the intended escape hatch. It also does nothing for builders that lack the annotation, so forgetting it on one class reopens the hole.

> [!WARNING]
> **Library evolution and shadowing.** If you write `fun <T> Flow<T>.chunked(size: Int)` and a later kotlinx.coroutines release adds its own (1.9 did), call sites can silently switch to the library's version after an import change; if the library adds a **member** with that signature, they switch without any change on your side. Prefix project-specific helpers or keep them in narrowly imported packages, and treat "extension is shadowed by a member" warnings as errors.

> [!TRAP]
> **"`with(nullable) { ... }` is null-safe."** `with` is not an extension, so it happily takes a nullable argument and you end up writing `this?.foo` inside. Use `nullable?.run { ... }` instead.

## Interview questions

### Q1. What is an extension function and what does the compiler generate for it?

An extension function adds a callable to an existing type without modifying it or subclassing it. Syntactically you write `fun Receiver.name()` and call it as `receiver.name()`.

The compiler turns it into a static method on a facade class named after the file, with the receiver as the first parameter. `fun String.initials()` in `TextExt.kt` becomes `TextExtKt.initials(String)`. Nothing changes in the receiver's class: no new method, no new field.

That explains every rule. Extensions cannot touch private members, because they are outside the class. They cannot add state, because there is no field to put it in. They are resolved statically, because a static call is bound at compile time. And they cost exactly one static call, which the runtime can inline.

From Java you call them as static utilities; `@file:JvmName("TextUtils")` gives the facade a readable name.

### Q2. What does this print, and why?

```kotlin
open class Base
class Derived : Base()

fun Base.name() = "Base"
fun Derived.name() = "Derived"

fun show(b: Base) = println(b.name())

fun main() {
    show(Derived())
    val d = Derived()
    println(d.name())
}
```

It prints `Base`, then `Derived`. Extensions are dispatched statically on the **declared** type of the receiver expression. Inside `show`, `b` has static type `Base`, so the compiler binds `Base.name()` regardless of the runtime object. In `main`, `d` has static type `Derived`, so the more specific extension is chosen.

If you want the runtime type to decide, use a member function with `open`/`override`, or an interface method. Extensions add behaviour, they do not participate in polymorphism.

### Q3. A class has a member and an extension with the same signature. Which one is called?

The member, always. The compiler reports that the extension is shadowed. Extensions only fill gaps: if the member is not applicable (different parameter list), the extension is chosen, so an extension can add an overload but never replace a method.

This is a library upgrade risk: an extension you wrote today stops being called the day the library adds a member with the same signature. The warning is the only signal, so senior teams keep that warning visible or promote it to an error.

Among extensions with the same name, resolution goes from the closest scope outward: local declarations, explicit imports, same package, star imports, default imports (stdlib). An explicit import of a library extension therefore beats the stdlib function with the same name.

### Q4. Why and when would you declare an extension on a nullable receiver?

`fun T?.foo()` can be called on a nullable value without `?.`, and inside the body `this` may be `null`. Use it when "null" has a sensible meaning for the operation: `String?.isNullOrBlank()`, `String?.orEmpty()`, `List<T>?.orEmpty()`, or a domain helper like `Price?.formatOrDash()`.

Pair it with a contract (`returns(true) implies (this@foo != null)`) when the function's result proves non-nullness, so callers get a smart cast.

Do not overuse it. A nullable-receiver extension hides the null check at the call site, which is good for "display fallback" helpers and bad for business logic, where the reader should see that a value may be missing.

### Q5. Why can't an extension property have an initialiser or a backing field? How do you attach state to an object you don't own?

An extension property compiles to static getter and setter methods. There is no instance field in the receiver's class (the class is not changed) and a static field would be shared by every instance. So the compiler forbids initialisers and `field`; the getter must derive its value from the receiver.

To attach state you need storage keyed by the instance:

- On `View`, use `setTag(R.id.my_key, value)`. Storage lives and dies with the view.
- In general, a `WeakHashMap<Receiver, Value>` so the map does not keep receivers alive (keys must have sane `equals`/`hashCode`, ideally identity).
- Usually best: a wrapper or a real field in a type you control. If you need state, you probably need a class.

The exception is delegation: `val Context.dataStore by preferencesDataStore("settings")` is legal because the delegate is stored once at top level. That is a process-wide singleton, not per-instance state, which is exactly what DataStore needs.

### Q6. Explain member extensions and the difference between the dispatch receiver and the extension receiver.

A member extension is an extension declared inside a class or interface. It has two implicit receivers: the instance of the declaring class (the dispatch receiver) and the object you call it on (the extension receiver).

Dispatch is virtual on the dispatch receiver: a subclass can override the member extension and calls through the base type pick the override. Dispatch is static on the extension receiver, as for any extension.

The practical use is **scoping**: the extension only exists where an instance of the declaring type is in scope as a receiver. Compose's `Modifier.weight()` is a member extension of `RowScope` and `ColumnScope`, so it compiles inside a `Row` content lambda and nowhere else. The `operator fun String.unaryPlus()` that HTML-style DSLs declare inside a builder works the same way: `+"text"` only compiles inside that builder's block.

### Q7. Walk me through `let`, `run`, `with`, `apply` and `also`. How do you choose?

They differ on two axes:

| | Object as `this` | Object as `it` |
| --- | --- | --- |
| Returns lambda result | `run`, `with` | `let` |
| Returns the object | `apply` | `also` |

Then the choice is about intent:

- `apply`: configure an object and keep it. `Paint().apply { strokeWidth = 4f }`, `Intent(...).apply { putExtra(...) }`.
- `also`: do a side effect without breaking a chain: logging, validation, registering.
- `let`: transform a value, especially a nullable one: `bundle?.getString(KEY)?.let(::parse)`.
- `run`: compute a result from an object's members: `file.run { "$name ${length()}" }`. The non-extension `run { }` creates a scoped block that returns a value.
- `with`: like `run`, but for an object you already hold as a non-null value and want to call several members on.

`this` versus `it` is a readability choice: `this` is concise for configuring, but it shadows the outer `this`; `it` (or a named parameter) is clearer when the block also uses the outer class.

> [!SENIOR]
> Mention the limits a team should set: no more than one level of nested scope functions, always name the parameter (`?.let { user -> ... }`) in multi-line blocks, never use a scope function where a plain `if` is clearer. The goal is that a reviewer never has to work out what `this` means.

### Q8. What does this print?

```kotlin
fun main() {
    val result = StringBuilder("a")
        .apply { append("b") }
        .also { it.append("c") }
        .run { append("d"); length }
        .let { it * 10 }
    println(result)
}
```

`40`. `apply` appends `b` and returns the builder, `also` appends `c` and returns the builder, `run` appends `d` and returns the lambda result, `length` = 4, and `let` maps it to 40. The question tests that you know which functions return the receiver (`apply`, `also`) and which return the lambda result (`run`, `let`, `with`).

### Q9. What is wrong with `value?.let { doA(it) } ?: run { doB() }`?

It is not an if/else. The elvis operator checks the result of the whole `?.let { ... }` expression. If `value` is `null`, `doB()` runs, as intended. But if `value` is non-null and `doA(it)` returns `null`, `doB()` also runs.

```kotlin
val cached = token?.let { cache[it] } ?: run { refreshToken() }
// Refreshes when token is null AND when the cache simply misses
```

Write `if (value != null) doA(value) else doB()` when you mean branching. Reserve `?.let ... ?:` for genuine "map or default" expressions where both outcomes are values and a null from the mapping should fall back too.

### Q10. Do scope functions have a runtime cost? Why can you initialise a `val` inside `run`?

No measurable cost: they are `inline`, so the lambda is copied into the call site and no `Function` object is created. The bytecode is essentially what you would get by writing the block by hand.

Initialising a `val` inside the block works because each scope function declares a contract `callsInPlace(block, InvocationKind.EXACTLY_ONCE)`. The compiler then knows the block runs exactly once, immediately, so definite assignment analysis succeeds:

```kotlin
val config: Config
run {
    val raw = readFile()
    config = parse(raw)   // allowed: the contract guarantees exactly-once execution
}
```

Two side effects of inlining: a bare `return` inside a scope function returns from the enclosing function, and stack traces show the enclosing function rather than `let` or `apply`.

### Q11. What is a lambda with a receiver, and how is it different from a lambda that takes a parameter?

A lambda with a receiver has a type like `Builder.() -> Unit`. Inside it, the receiver is `this`, so members are callable unqualified. That is the building block of `apply`, `with`, `buildString`, Gradle blocks and every DSL.

At runtime it is the same thing as a function that takes the receiver as its first parameter. Non-literal values of `A.(B) -> C` and `(A, B) -> C` are interchangeable, and you can invoke a receiver lambda either as `a.block(b)` or `block(a, b)`.

The difference is only at the **literal** level: in `{ append("x") }` typed as `StringBuilder.() -> Unit`, `append` resolves on the receiver. Typed as `(StringBuilder) -> Unit`, you would write `{ it.append("x") }`. The receiver form reads better for configuration and declarative structure, the parameter form is clearer when the block mostly works with other objects.

### Q12. How do you build a type-safe DSL in Kotlin? What are the moving parts?

1. An entry function that takes a lambda with receiver: `fun settings(build: SettingsBuilder.() -> Unit): Settings = SettingsBuilder().apply(build).build()`.
2. Builder classes with functions that add children, each taking its own receiver lambda for nested structure.
3. An immutable result type produced in `build()`, where cross-field validation happens.
4. A `@DslMarker` annotation on every builder so inner blocks cannot implicitly call outer builders.
5. Optional sugar: named and default arguments, `infix` functions, `operator fun String.unaryPlus()`, `operator fun invoke`.

The trade-offs: DSLs read beautifully and are hard to misuse when designed well, but they are harder to discover (autocomplete shows everything in scope), harder to debug (deep lambdas), and each builder function is public API you must keep stable. I reach for a DSL when the structure is genuinely hierarchical and written often (navigation graphs, test fixtures, screen descriptions, build configuration), and use plain data classes with named arguments when it is flat.

### Q13. What exactly does `@DslMarker` do?

`@DslMarker` is a meta-annotation. You declare `@DslMarker annotation class HtmlDsl` and annotate builder types with `@HtmlDsl`. When several implicit receivers are in scope and two of them have types annotated with the same marker, only the **innermost** can be used implicitly.

Without it, inside `table { tr { tr { } } }` the inner `tr` would resolve on the outer `table` receiver and silently create a sibling row. With the marker, that line fails to compile, and you can still reach the outer receiver deliberately with `this@table.tr { }`.

It works through supertypes (annotate a common base interface once) and also on function types (`@HtmlDsl T.() -> Unit`) if the marker declares `AnnotationTarget.TYPE` among its targets. Compose uses `@LayoutScopeMarker` and `@LazyScopeMarker`, and Navigation uses `@NavDestinationDsl`, for the same reason.

### Q14. How does the Gradle Kotlin DSL work? Why is `android { }` unavailable inside a convention plugin class?

`build.gradle.kts` is a Kotlin script compiled against the Gradle API. Most blocks are function calls taking `Action<T>`; Gradle compiles scripts with the SAM-with-receiver plugin so the lambda's parameter becomes its receiver, which is why you write `minSdk = 24` rather than `it.minSdk = 24`.

Names like `android { }`, `implementation(...)` and `libs.androidx.core.ktx` are **generated type-safe accessors**: extension functions and properties Gradle generates for plugins applied in the `plugins { }` block and for version catalogs. A binary convention plugin is a regular Kotlin class compiled before any project applies plugins, so no accessors exist for it. You write `extensions.configure<LibraryExtension> { ... }` and `dependencies.add("implementation", ...)`, or look up the catalog through `VersionCatalogsExtension`.

> [!SENIOR]
> The senior angle is build performance and consistency: convention plugins in `build-logic` replace copy-pasted `android { }` blocks across N modules, keep configuration-cache compatibility, and turn AGP upgrades (such as AGP 9 removing the legacy variant API) into changes in one place. Accessors in `.kts` scripts are convenient but tie scripts to script compilation, which is one reason teams keep module scripts tiny.

### Q15. Is Jetpack Compose a DSL? How do its scopes work?

Partly. UI composables are not builders: they emit nodes into the composition as a side effect and return `Unit`. But Compose uses DSL techniques heavily:

- Layout content lambdas have receivers (`@Composable ColumnScope.() -> Unit`). The scope interface declares member extensions like `Modifier.weight()` and `Modifier.align()`, so they only compile inside the right parent.
- The layout scopes carry `@LayoutScopeMarker`, a `@DslMarker`, so a `Box` nested in a `Row` cannot implicitly use the `Row`'s `weight`.
- `LazyListScope` is a real builder DSL: `item { }` and `items(list) { }` are not composable, they record item intervals that the lazy layout composes on demand. That is why you cannot call `Text()` directly inside `LazyColumn { }`.
- `NavHost { composable<Route> { } }` builds a graph through `NavGraphBuilder`.

Understanding this explains common errors: "@Composable invocations can only happen from the context of a @Composable function" inside `LazyColumn { }`, and why `weight` is unresolved inside a custom composable that has no `RowScope` receiver.

### Q16. Extensions versus utility classes versus inheritance: how do you decide, and where do extensions live in a modular app?

Use an extension when the behaviour is a natural verb on the type, does not need private state, and does not need to vary by subtype: `Context.dpToPx`, `Flow.collectIn`, `Instant.toRelativeLabel()`. Use a member when it needs private state or polymorphism. Use a class (a wrapper or a service) when it needs dependencies, configuration or its own state. Inheritance is the last resort, and on Android many framework types are hard to subclass anyway.

In a modular codebase:

- Put extensions next to the code that needs them and keep them `internal` or `private` by default. A public extension on `String` or `Context` in a core module shows up in autocomplete in every module and becomes accidental API.
- Group shared ones by receiver and purpose (`core:ui` for View and Compose helpers, `core:common` for pure Kotlin), not in a single `Extensions.kt`.
- Avoid extensions on very general types (`Any`, `String`) for domain logic: `String.toUserId()` is better as `UserId(value)`.

> [!SENIOR]
> A lead also thinks about binary compatibility: changing a public extension's parameters breaks callers in other modules exactly like a method. Adding a parameter with a default value is source compatible but not binary compatible for already compiled callers, which matters for SDKs. Tools like the Kotlin binary-compatibility validator catch this in CI.

### Q17. How do Kotlin 2.4 context parameters relate to extension receivers?

Context parameters (stable in Kotlin 2.4) let a function require values from the caller's context without making them the receiver: `context(logger: Logger) fun Order.submit()`. The caller provides them implicitly by having a matching value in context, for example inside `with(logger) { order.submit() }` or another function that has `logger` as a context parameter.

The distinction is semantic. The **receiver** is the subject of the operation (`order.submit()`). **Context** is ambient capability: a logger, a transaction, a coroutine scope, a DSL scope. Before context parameters, people abused extension receivers for capabilities (`fun Logger.submit(order: Order)`), which reads backwards and allows only one receiver.

In DSLs, context parameters let a helper function work inside any builder that provides a scope, without being a member of that builder. They replace the older experimental context receivers. The Modern Kotlin topic covers syntax and migration details.

### Q18. You are designing an internal DSL for your team (for example, UI test robots or feature flags). What do you get right, and when would you refuse to build a DSL?

What I get right:

- **A clear product.** The DSL builds immutable data (a test scenario, a flag definition). Execution is separate, so the data can be validated, logged and unit-tested.
- **`@DslMarker` on every builder**, defaults for optional fields, validation in `build()` with messages that name the field.
- **Small surface.** Every builder function is API. Fewer, composable functions beat a large vocabulary.
- **Escape hatches.** Plain constructors or data classes for cases the DSL does not cover, so nobody fights it.
- **IDE friendliness.** Avoid clever operators that autocomplete cannot discover; `+"text"` is fine in an HTML-style DSL, `infix` chains of five words are not.

When I refuse: when the structure is flat (named arguments on a data class are clearer), when only one or two places would use it, or when it hides control flow that people need to step through in a debugger. A DSL is a mini language; its cost is onboarding and maintenance.

> [!SENIOR]
> Show that you measured adoption: a DSL is successful when new team members write correct code with it from examples alone, and when invalid states fail at compile time or in `build()` rather than at runtime in production.

## Problem solving

### Problem 1: Spot the bugs

The following code compiles (assume `cache` is a field of the fragment). Find the bugs.

```kotlin
class ProfileFragment : Fragment(R.layout.fragment_profile) {
    private var userName: String? = null

    fun bind(view: View, userName: String?) {
        view.findViewById<TextView>(R.id.name).apply {
            text = userName ?: return
            contentDescription = text
        }
        this.userName?.let { saveToCache(it) } ?: run { showEmptyState() }
        with(view.findViewById<TextView?>(R.id.subtitle)) {
            this?.text = userName
        }
    }

    private fun saveToCache(name: String): Unit? = cache.put(name)
    private fun showEmptyState() { /* ... */ }
}
```

#### Solution

1. `text = userName ?: return` is a **non-local return** from `bind`, not from `apply`. When `userName` is null the whole function exits, so the cache and subtitle code never run. If that is intended, write an explicit `if (userName == null) return` at the top; if not, use `text = userName.orEmpty()`.
2. `contentDescription = text`: inside `apply`, `text` resolves to `TextView.text` (closest receiver), which happens to be the value just set, so this one is correct, but it relies on resolution order. Writing `contentDescription = userName` makes the intent explicit.
3. `this.userName?.let { saveToCache(it) } ?: run { showEmptyState() }`: `saveToCache` returns `Unit?` (the result of `cache.put`), which may be `null`, so `showEmptyState()` runs whenever the cache returns null, even though a user name exists. Also it uses the **field** `this.userName`, not the parameter, which is probably a bug: the field is never assigned. Use `if (userName != null) saveToCache(userName) else showEmptyState()`.
4. `with(nullable) { this?.text = ... }`: `with` accepts null, so every access needs `?.`. Use `view.findViewById<TextView?>(R.id.subtitle)?.text = userName` or `?.run { }`.

The lesson: scope functions change what `this` and `return` mean. Most bugs in review come from those two.

### Problem 2: A debounced click extension without leaks

Write `View.setOnSafeClickListener(intervalMs: Long = 600, onClick: (View) -> Unit)` that ignores clicks arriving within `intervalMs` of the last accepted click on **that view**. It must not leak views, and it must work for many views at once.

#### Solution

```kotlin
import android.os.SystemClock
import android.view.View

fun View.setOnSafeClickListener(intervalMs: Long = 600, onClick: (View) -> Unit) {
    // State lives in the listener object, which is owned by this view. No global map, no leak.
    setOnClickListener(object : View.OnClickListener {
        private var lastClickAt = 0L

        override fun onClick(v: View) {
            val now = SystemClock.elapsedRealtime()   // monotonic, unaffected by clock changes
            if (now - lastClickAt < intervalMs) return
            lastClickAt = now
            onClick(v)
        }
    })
}
```

Why this shape:

- An extension cannot have per-instance fields, so the state goes **inside the listener**. The view holds the listener, the listener holds the state, and both die with the view.
- `SystemClock.elapsedRealtime()` is monotonic, unlike `System.currentTimeMillis()`, which jumps when the user changes the time.
- A global `HashMap<View, Long>` would keep every clicked view (and its Activity) alive: a textbook leak. `View.setTag(R.id.last_click, now)` would also work, but the closure is simpler.
- Complexity: O(1) per click, one small object per view.

In Compose the same idea is a `Modifier` built on `pointerInput` or a remembered timestamp inside a wrapper around `clickable`.

### Problem 3: Design a small route-builder DSL

Build a DSL that declares deep-link routes for a feature module:

```kotlin
val routes = deepLinks(host = "example.com") {
    path("/orders") { screen = "orders" }
    path("/orders/{id}") {
        screen = "orderDetail"
        requiredParam("id")
    }
}
```

`deepLinks` returns an immutable list of `DeepLink(pattern, screen, requiredParams)`. A `path` without a `screen` must fail with a clear message, a nested `path` inside a `path` must not compile, and a required parameter must appear in the pattern.

#### Solution

```kotlin
@DslMarker
annotation class DeepLinkDsl

data class DeepLink(val pattern: String, val screen: String, val requiredParams: Set<String>)

@DeepLinkDsl
class DeepLinksBuilder(private val host: String) {
    private val links = mutableListOf<DeepLink>()

    fun path(path: String, build: PathBuilder.() -> Unit) {
        require(path.startsWith("/")) { "path must start with '/': $path" }
        links += PathBuilder("https://$host$path").apply(build).build()
    }

    fun build(): List<DeepLink> {
        val duplicates = links.groupBy { it.pattern }.filterValues { it.size > 1 }.keys
        require(duplicates.isEmpty()) { "Duplicate patterns: $duplicates" }
        return links.toList()
    }
}

@DeepLinkDsl
class PathBuilder(private val pattern: String) {
    var screen: String? = null
    private val params = linkedSetOf<String>()

    fun requiredParam(name: String) {
        require("{$name}" in pattern) { "Param '$name' is not in pattern $pattern" }
        params += name
    }

    fun build(): DeepLink = DeepLink(
        pattern = pattern,
        screen = requireNotNull(screen) { "No screen set for $pattern" },
        requiredParams = params.toSet(),
    )
}

fun deepLinks(host: String, build: DeepLinksBuilder.() -> Unit): List<DeepLink> =
    DeepLinksBuilder(host).apply(build).build()
```

- Nested `path` inside `path` fails to compile because both builders carry `@DeepLinkDsl`: inside the `PathBuilder` lambda, the outer `DeepLinksBuilder` is not an implicit receiver.
- Validation runs where the information is complete: parameter names when they are declared, missing screens and duplicates in `build()`.
- The output is plain data, so the routing table can be unit-tested and also used to generate `<intent-filter>` documentation or to check against the `assetlinks.json` paths in CI.
- Building is O(n) in the number of routes; the duplicate check is O(n) with hashing.

## Recap

- Extensions compile to static methods with the receiver as the first parameter; they see only public (and same-module `internal`) members and cannot add state.
- Extensions are dispatched statically by the declared type; members always win over extensions with the same signature, and closer scopes win among extensions.
- Nullable-receiver extensions plus contracts give safe call-site APIs like `isNullOrBlank` with smart casts.
- Member extensions have a virtual dispatch receiver and a static extension receiver; they scope APIs, as `RowScope.weight` does.
- Scope functions differ on two axes: `this` versus `it`, and object versus lambda result. They are inline, allocate nothing and allow non-local returns.
- `?.let { } ?: run { }` is not if/else, inside `apply` the receiver's members hide the outer class's properties, `with` accepts nulls.
- DSLs are `Builder().apply(block).build()` plus `@DslMarker`, producing immutable, validated data.
- Gradle KTS uses generated accessors and SAM-with-receiver; convention plugins use `extensions.configure<T>`.
- Compose uses receiver scopes, member extensions and DSL markers (`@LayoutScopeMarker`, `@LazyScopeMarker`); `LazyListScope` is a real builder.
- Context parameters (stable in Kotlin 2.4) model ambient capabilities; keep receivers for the subject of the operation.
