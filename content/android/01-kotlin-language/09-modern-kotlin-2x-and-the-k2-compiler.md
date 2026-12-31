---
title: Modern Kotlin 2.x & the K2 Compiler
summary: What K2 changed under the hood, the Kotlin 2.0 to 2.5 language features with their stability as of December 2026, compiler plugins and KSP vs kapt, opt-in APIs, and how to migrate a large Android codebase.
level: senior
tags: [android, kotlin, k2, compiler, context-parameters, ksp, compiler-plugins, migration]
checked: 2026-12-23
---

## Overview

Kotlin 2.0 (May 2024) shipped the **K2 compiler**: a rewritten frontend that became the default and, since Kotlin 2.4, the only compiler. Every release since has added language features in stages (Experimental, Beta, Stable), and by late 2026 several of them have landed in everyday Android code: guard conditions in `when`, context parameters, explicit backing fields, the unused return value checker.

Senior interviews use this topic in two ways:

1. **"What's new and do you use it?"** They want to know you follow the language, can say which features are stable, and have an opinion on when an experimental feature is worth it.
2. **"How would you upgrade a 300-module app?"** This is really a question about compiler plugins, annotation processing, build tooling (AGP 9 built-in Kotlin, KSP), binary compatibility and risk management.

The current line as of December 2026: Kotlin **2.4.x** (2.4.0 mid-2026, 2.4.20 in September) is what most Android teams run, and **Kotlin 2.5.0** was released on 2 December 2026. Stability facts below come from the kotlinlang.org "What's new" pages; always check them again before an interview, because features graduate every release.

## How it works under the hood

### Why K2 exists

The old compiler (K1) analysed code by walking the PSI tree (the same syntax tree the IDE uses) and recording results in a giant `BindingContext`: a set of maps from syntax nodes to types, resolved calls and smart cast information. It worked, but it was hard to make fast, hard to keep consistent between the IDE and the command line, and every compiler plugin had to poke into those maps.

K2 replaces the frontend with **FIR** (Frontend Intermediate Representation): a dedicated tree that is built from the source and then progressively resolved in phases. Results live on the tree itself, not in side maps. The backend (Kotlin IR, already shared by JVM, Native, JS and Wasm since 1.5 to 1.8) was kept.

```mermaid
flowchart LR
  subgraph K1["K1 frontend"]
    A1["Source"] --> B1["PSI tree"]
    B1 --> C1["Resolution into BindingContext maps"]
  end
  subgraph K2["K2 frontend"]
    A2["Source"] --> B2["LightTree or PSI"]
    B2 --> C2["Raw FIR"]
    C2 --> D2["FIR phases: imports, supertypes, types, status, bodies"]
  end
  C1 --> IR["Kotlin IR"]
  D2 -->|"FIR to IR"| IR
  IR --> J["JVM bytecode"]
  IR --> N["Kotlin/Native"]
  IR --> W["JS and Wasm"]
```

What that buys you:

- **Speed.** Fewer passes over unrelated data, LightTree parsing on the command line instead of full PSI, and phase-based resolution. JetBrains reported large compile-time improvements on real projects at the 2.0 launch; the gain depends on the project, so measure your own build.
- **One frontend for everything.** The IDE's K2 mode uses the same analysis as the compiler, so the "red in the IDE, compiles in Gradle" class of bugs shrinks.
- **A cleaner plugin API.** Plugins hook into FIR (to generate declarations or add checkers) and into IR (to transform code), instead of mutating `BindingContext`.
- **A consistent multiplatform model.** Common code is analysed strictly separately from platform code, so it cannot accidentally see platform declarations.

### Smart casts in K2

K2's data-flow analysis is more precise. The cases interviewers like:

| Case | K1 | K2 |
| --- | --- | --- |
| Type check stored in a local `val isCat = a is Cat`, then `if (isCat) a.purr()` | No smart cast | Smart cast |
| `if (s is Postponed or s is Declined)` | Cast to `Any` | Cast to the closest common supertype |
| Variable captured by a lambda passed to an inline function | Often refused | Allowed: inline functions get an implicit `callsInPlace` |
| Nullable property of function type: `if (provider != null) provider()` | Refused, needed `provider?.invoke()` | Allowed |
| Information after `try`/`catch`/`finally` with reassignments | Conservative | More precise |

Smart casts still never apply to `var` properties that another thread or a custom getter could change, or to `open` properties: the compiler cannot prove the value is the same on the second read.

### What changed for compiler plugins

K1 plugins do not run on K2. Every plugin had to be ported to the FIR and IR extension points. On Android that affected:

| Plugin | Status in the K2 world |
| --- | --- |
| Compose compiler | Moved into the Kotlin repository with 2.0. Applied with `org.jetbrains.kotlin.plugin.compose`, versioned with Kotlin, no separate compatibility table. Strong skipping on by default since 2.0.20 |
| kotlinx.serialization | `org.jetbrains.kotlin.plugin.serialization`, ships with Kotlin |
| Parcelize | `org.jetbrains.kotlin.plugin.parcelize`, ships with Kotlin |
| kapt | Works with K2 through a K2 implementation, but runs Java annotation processors over generated Java stubs. In maintenance mode: no new features |
| KSP | Separate Google project. KSP2 runs on the Kotlin Analysis API; versions are now independent of the Kotlin version, with a published compatibility range |
| `kotlin-android-extensions` (synthetics) | Long removed. Use View Binding or Compose |

### KSP vs kapt

kapt makes Kotlin look like Java to old annotation processors: it generates Java stub files for every Kotlin class, compiles enough to let `javac` processors run, then compiles the generated code. That stub generation is expensive and invalidates easily.

KSP gives processors a Kotlin-native symbol model (declarations, types, annotations) without stubs. It cannot see expressions or modify code, which is fine for code generators such as Room, Hilt and Moshi. Typical build-time savings come from skipping stub generation and from better incremental processing.

On Android in 2026:

- Hilt and Dagger, Room, Moshi codegen, Glide and most popular processors support KSP. Room 3.0 (stable since July 2026) is KSP-only.
- With AGP 9 built-in Kotlin, kapt is applied through AGP's `com.android.legacy-kapt` plugin rather than `kotlin-kapt`, which signals where it is heading.
- The migration is usually mechanical (`kapt(...)` to `ksp(...)`), but every processor in a module must support KSP before you can drop kapt from that module, because running both doubles the work.

### Language version, API version and compiler version

Three separate knobs:

| Setting | Controls | Example |
| --- | --- | --- |
| Compiler (KGP) version | Which compiler binary runs | Kotlin 2.4.20 |
| `languageVersion` | Which language features and rules apply | 2.4 |
| `apiVersion` | Which standard library APIs you may call | 2.3, if consumers might run an older stdlib |

You can run a new compiler with an older language version during a migration. Since Kotlin 2.4, `-language-version=1.9` is gone, and with it the last way to run K1 semantics: the minimum became 2.0. Kotlin 2.5 raised it again, to 2.2.

### Stability levels and opt-in

```mermaid
stateDiagram-v2
  state "Experimental, opt-in, may change or be dropped" as EXP
  state "Alpha, direction set, still changing" as ALPHA
  state "Beta, nearly done, migration help promised" as BETA
  state "Stable, compatibility guarantees" as STABLE
  [*] --> EXP
  EXP --> ALPHA
  ALPHA --> BETA
  BETA --> STABLE
  EXP --> [*]
```

There are two different opt-in mechanisms and people mix them up:

- **Experimental language features** (syntax and semantics) are enabled with compiler flags such as `-Xcollection-literals` or `-Xexplicit-context-arguments`. Some produce **pre-release binaries** that a stable compiler refuses to consume, which matters for published libraries.
- **Experimental APIs** are library declarations marked with an annotation that is itself annotated `@RequiresOptIn` (for example `@ExperimentalStdlibApi`, `@ExperimentalCoroutinesApi`). Callers must write `@OptIn(...)` or enable `optIn` module-wide. Your own libraries can use the same mechanism, including `@SubclassOptInRequired` (stable since 2.1) to stop outsiders implementing an interface you plan to change.

### Kotlin 2.x feature map (stability as of December 2026)

| Feature | Introduced | Status now |
| --- | --- | --- |
| K2 compiler | 2.0 | Default since 2.0, only compiler since 2.4 |
| Lambdas compiled with `invokedynamic` | Default in 2.0 | Stable (lambdas are no longer serializable, `reflect()` unsupported) |
| Guard conditions in `when` (`is X if cond ->`) | 2.1 | Stable since 2.2 |
| Non-local `break` and `continue` in inline lambdas | 2.1 | Stable since 2.2 |
| Multi-dollar string interpolation (`$$"..."`) | 2.1 | Stable since 2.2 |
| `@SubclassOptInRequired` | 2.0 | Stable since 2.1 |
| Base64 and HexFormat APIs | 1.8 to 1.9 | Stable since 2.2 |
| Interface functions compiled to JVM default methods (`-jvm-default`) | 2.2 | Default |
| Nested type aliases | 2.2 | Stable since 2.3 |
| Data-flow-based `when` exhaustiveness | 2.2.20 | Stable since 2.3 |
| `return` in expression bodies with explicit type | 2.2.20 | Default since 2.3 |
| `kotlin.time.Instant` and `Clock` | 2.1 | Stable since 2.3 |
| Context parameters (replace context receivers) | 2.2 | **Stable in 2.4**, except explicit context arguments and callable references |
| Explicit backing fields (`field = ...`) | 2.3 | **Stable in 2.4** |
| `@all` annotation meta-target, new use-site defaulting rules | 2.2 | Stable in 2.4 |
| `kotlin.uuid.Uuid` | 2.0.20 | Stable in 2.4; the V4 and V7 generator functions are stable since 2.5 |
| `isSorted()` family | 2.4 | Stable |
| `when` compiled with `invokedynamic` (JVM 21+ targets) | 2.2.20 | Stable and default in 2.4.20 |
| Unused return value checker | 2.3 | Experimental in 2.3 and 2.4; **stable and on by default in `check` mode in 2.5** |
| Improved compile-time constants (`IntrinsicConstEvaluation`) | 2.4 | Experimental in 2.4, stable in 2.5 |
| `@IntroducedAt` version overloads | 2.4 | Experimental in 2.4, stable in 2.5 |
| Name-based destructuring | 2.3.20 | Stable in 2.5 in `only-syntax` mode: `val (a, b)` stays positional, `(val a, val b)` is name-based |
| Collection literals (`[1, 2, 3]`) | 2.4 | Experimental |
| Explicit context arguments | 2.4 | Experimental |
| `allDistinct()`, `allEqual()` family | 2.4.20 | Experimental |
| Companion blocks and companion extensions | 2.5 | Experimental |
| Full (multi-field) value classes | 2.5 | Experimental |
| Context-sensitive resolution | 2.2 | Experimental |
| Rich Errors (error union types) | Proposal | KEEP discussion, not available |
| Swift export | 2.1 (available by default since 2.2.20) | Alpha in 2.4, Beta in 2.5 |
| Kotlin/Native concurrent mark-and-sweep GC | 2.0.20 | Default since 2.4 |

### AGP 9 and built-in Kotlin

AGP 9.0 (January 2026) compiles Kotlin itself: you no longer apply `org.jetbrains.kotlin.android`. AGP 9.0 to 9.5 bring KGP 2.2.10 and upgrade older versions to it automatically; AGP 9.6 defaults to KGP 2.5.0 and rejects anything below 2.2.10. To compile with another version, declare `kotlin-gradle-plugin` with that version on the root build script classpath. Kotlin Multiplatform modules must move to the Android-KMP library plugin (`com.android.kotlin.multiplatform.library`), because the KMP plugin no longer works with `com.android.library` or `com.android.application` on AGP 9. In the other direction, Kotlin 2.4 requires at least AGP 8.5.2 and Kotlin 2.5 at least AGP 8.8.2.

## Code examples

### Build configuration for a modern Android module

```toml
# gradle/libs.versions.toml (versions are examples, use the current ones)
[versions]
agp = "9.1.2"
kotlin = "2.4.20"   # AGP 9.0-9.5 default to 2.2.10: also put kotlin-gradle-plugin 2.4.20 on the root classpath
ksp = "2.3.15"

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
kotlin-serialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref = "kotlin" }
kotlin-parcelize = { id = "org.jetbrains.kotlin.plugin.parcelize", version.ref = "kotlin" }
ksp = { id = "com.google.devtools.ksp", version.ref = "ksp" }
```

```kotlin
// app/build.gradle.kts
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    // No org.jetbrains.kotlin.android: AGP 9 compiles Kotlin itself.
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.kotlin.parcelize)
    alias(libs.plugins.ksp)
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        // Experimental APIs this module has agreed to use, in one visible place.
        optIn.add("kotlinx.coroutines.ExperimentalCoroutinesApi")
        // Experimental LANGUAGE features need -X flags. Keep the list short and reviewed.
        // freeCompilerArgs.add("-Xcollection-literals")
        // Stage stricter diagnostics: promote one warning to an error at a time.
        // freeCompilerArgs.add("-Xwarning-level=NOTHING_TO_INLINE:error")
        allWarningsAsErrors.set(providers.gradleProperty("warningsAsErrors").map(String::toBoolean).orElse(false))
    }
}

dependencies {
    // ksp(...) instead of kapt(...) for every processor that supports it.
    ksp(libs.hilt.compiler)
}
```

### Guard conditions, multi-dollar strings and non-local `break`/`continue`

```kotlin
sealed interface UploadState {
    data object Idle : UploadState
    data class Running(val percent: Int) : UploadState
    data class Failed(val error: Throwable, val retryable: Boolean) : UploadState
    data object Done : UploadState
}

// Guard conditions (stable since 2.2): an extra `if` on a branch, with the subject smart cast.
fun label(state: UploadState): String = when (state) {
    UploadState.Idle -> "Waiting"
    is UploadState.Running if state.percent >= 99 -> "Finishing"
    is UploadState.Running -> "Uploading ${state.percent}%"
    is UploadState.Failed if state.retryable -> "Failed, tap to retry"
    is UploadState.Failed -> "Failed"
    UploadState.Done -> "Done"
}

// Multi-dollar interpolation (stable since 2.2): with $$, a single $ is literal
// and $$name interpolates. Handy for JSON schemas, GraphQL, shell snippets in tests.
fun schemaFor(name: String): String = $$"""
    {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "title": "$$name",
      "type": "object"
    }
""".trimIndent()

// Non-local break and continue (stable since 2.2) inside lambdas passed to inline functions.
fun firstValidBatch(batches: List<List<String>>): List<String>? {
    var found: List<String>? = null
    for (batch in batches) {
        batch.forEach { item ->
            if (item.isBlank()) continue      // skips to the next batch in the outer for loop
        }
        found = batch
        break
    }
    return found
}
```

### Context parameters (stable in Kotlin 2.4)

```kotlin
interface Logger { fun log(message: String) }
interface Analytics { fun track(event: String, props: Map<String, Any> = emptyMap()) }

// The function declares what it needs from its CALLER'S context,
// without making those values part of the regular parameter list.
context(logger: Logger, analytics: Analytics)
fun checkout(cartId: String, totalCents: Long) {
    logger.log("Checkout $cartId")
    analytics.track("checkout_started", mapOf("total" to totalCents))
    applyCoupons(cartId)                     // context is passed along implicitly
}

// `_` means: needed for resolution, but not referenced by name in the body.
context(_: Logger)
fun applyCoupons(cartId: String) {
    contextOf<Logger>().log("Applying coupons to $cartId")
}

// At the edge, provide values with the stdlib `context(...)` function.
class CheckoutViewModel(private val logger: Logger, private val analytics: Analytics) {
    fun onPay(cartId: String, total: Long) {
        context(logger, analytics) {
            checkout(cartId, total)
        }
    }
}
```

Unlike the old context receivers, a context parameter does not become an implicit `this` in the body: you access it by name (or `contextOf<T>()`), which avoids ambiguous member resolution. Good uses are cross-cutting capabilities that flow through many calls (a logger, a transaction scope, a `Raise<E>` error context, a DSL scope). It is not a replacement for dependency injection of a class's collaborators.

### Explicit backing fields (stable in Kotlin 2.4)

```kotlin
import androidx.lifecycle.ViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

class SearchViewModel : ViewModel() {

    // Before: two properties, _query and query.
    // private val _query = MutableStateFlow("")
    // val query: StateFlow<String> = _query

    // Now: one property. Public type StateFlow, private field type MutableStateFlow.
    val query: StateFlow<String>
        field = MutableStateFlow("")

    val results: StateFlow<List<String>>
        field = MutableStateFlow(emptyList())

    fun onQueryChanged(text: String) {
        query.value = text                    // smart cast to MutableStateFlow inside the class
        results.update { all -> all.filter { it.contains(text, ignoreCase = true) } }
    }
}
```

Outside the class, `query` is only a `StateFlow`; the mutable type is visible only in the private scope. This removes the most common boilerplate in Android ViewModels.

### K2 smart casts in practice

```kotlin
interface Status { fun describe(): String }
class Postponed(val until: Long) : Status { override fun describe() = "postponed until $until" }
class Declined(val reason: String) : Status { override fun describe() = "declined: $reason" }

fun render(value: Any) {
    // Stored type check: K2 remembers what isStatus implies about value.
    val isStatus = value is Status
    if (isStatus) println(value.describe())
}

fun handle(signal: Any) {
    // Smart cast to the common supertype Status, not to Any.
    if (signal is Postponed || signal is Declined) {
        println(signal.describe())
    }
}

class RetryButton(private val onClick: (() -> Unit)?) {
    fun press() {
        // Smart cast of a nullable function-typed property, then invoke it.
        // (`x is () -> Unit` on an Any does not compile: function types are erased.)
        if (onClick != null) onClick()
    }
}
```

### Defining your own opt-in API

```kotlin
@RequiresOptIn(
    message = "The offline sync API is still changing. Talk to the platform team before using it.",
    level = RequiresOptIn.Level.ERROR,
)
@Retention(AnnotationRetention.BINARY)
@Target(AnnotationTarget.CLASS, AnnotationTarget.FUNCTION)
annotation class ExperimentalOfflineSync

@ExperimentalOfflineSync
class OfflineSyncEngine {
    fun syncNow() { /* ... */ }
}

// Consumers must opt in explicitly. The annotation documents the decision in code review.
@OptIn(ExperimentalOfflineSync::class)
fun scheduleSync(engine: OfflineSyncEngine) = engine.syncNow()

// Stop other modules implementing an interface whose shape may still change.
@RequiresOptIn
annotation class InternalPlatformApi

@SubclassOptInRequired(InternalPlatformApi::class)
interface FeatureFlagSource {
    fun isEnabled(key: String): Boolean
}
```

### Experimental features, clearly marked

```kotlin
// Needs -Xcollection-literals (still experimental in 2.5). Do not use in published libraries.
val tabs: List<String> = ["Home", "Search", "Profile"]
val counters: MutableList<Int> = [0, 0, 0]

// Unused return value checker (stable and on by default in check mode in 2.5):
fun normalise(tags: List<String>): List<String> {
    tags.map { it.lowercase() }              // reported: the mapped list is ignored
    return tags.map { it.lowercase() }       // fine
}

fun cacheWarmup(cache: MutableMap<String, String>) {
    val _ = cache.getOrPut("k") { "v" }      // explicit "I mean to ignore this"
    cache.put("k2", "v2")                    // not reported: put is marked as ignorable
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"K2 is a new backend."** K2 is a new **frontend** (FIR). The IR backend already existed and is shared by JVM, Native, JS and Wasm. That is why plugins needed rewriting (they hook the frontend) but code generation looked largely the same.

> [!TRAP]
> **"Context parameters are context receivers renamed."** Context receivers became implicit `this` receivers in the body, which caused ambiguity. Context parameters are named (or `_`) and accessed by name or `contextOf<T>()`; they are never implicit receivers. Context receivers were revoked and replaced; the two flags cannot be combined.

> [!TRAP]
> **Calling something "stable" because it compiles without a flag in one version.** Check each feature's status: context parameters are stable in 2.4 except explicit context arguments and callable references; `Uuid` is stable since 2.4 but its V4/V7 generators only since 2.5; name-based destructuring is stable in 2.5 only in `only-syntax` mode.

> [!TRAP]
> **"The Compose compiler has its own version I must match."** Not since Kotlin 2.0: it lives in the Kotlin repository, is applied with `org.jetbrains.kotlin.plugin.compose`, and always matches your Kotlin version. The old Compose-to-Kotlin compatibility table only applies to pre-2.0 projects.

> [!TRAP]
> **Mixing up language opt-in and API opt-in.** `-X` compiler flags enable experimental *language* features. `@OptIn` and the `optIn` compiler option acknowledge experimental *APIs*. `@OptIn(ExperimentalContracts::class)` lets you declare a contract, but it does not enable, say, collection literals.

> [!WARNING]
> **Experimental language features in published libraries.** Some produce pre-release binaries that stable compilers refuse to read, so every consumer would be forced onto the same setup. Keep experimental language flags in application modules, behind a team decision, and never in SDKs you ship.

> [!WARNING]
> **Upgrading Kotlin without checking KSP and other compiler plugins.** KSP publishes the Kotlin range each release supports, and third-party compiler plugins (for example DI or mocking plugins) are tied to compiler internals. A Kotlin bump that outruns them fails the build or, worse, silently skips generation. Check the matrix first.

## Interview questions

### Q1. What is K2 and what actually changed?

K2 is the new Kotlin compiler frontend, stable and default since Kotlin 2.0 and the only compiler since 2.4. The frontend is the part that parses, resolves names and types, runs data-flow analysis (smart casts, nullability) and reports errors. K2 replaced K1's approach, which recorded analysis results in a huge `BindingContext` keyed by PSI nodes, with FIR: a dedicated tree that is resolved in phases and holds its own results.

The backend, Kotlin IR plus the JVM, Native, JS and Wasm code generators, was already unified before K2 and stayed.

User-visible changes: faster compilation on most projects, more precise smart casts, the same analysis in the IDE's K2 mode as in Gradle, a strict separation of common and platform code in multiplatform projects, and a new plugin API that required every compiler plugin to be ported. Some code that K1 accepted by accident became an error, which is the main migration cost.

### Q2. Why did K2 require compiler plugins to be rewritten, and what did that mean for Android?

Compiler plugins hook into the compiler's internals. K1 plugins read and wrote `BindingContext` and PSI-based descriptors, which K2 does not have. K2 provides FIR extension points (generate declarations, add supertypes, add checkers) and IR extension points (transform the code before generation), so each plugin had to be reimplemented.

For Android:

- The Compose compiler moved into the Kotlin repository at 2.0, so it now releases with Kotlin and is applied via `org.jetbrains.kotlin.plugin.compose`. The old version-matching table disappeared.
- Serialization and Parcelize also ship with Kotlin.
- kapt got a K2 implementation but is in maintenance mode.
- Third-party compiler plugins needed new releases, and some unmaintained ones became migration blockers.

> [!SENIOR]
> In a migration plan, the first step is an inventory of every compiler plugin and annotation processor across modules, with its K2-compatible version. One unmaintained plugin in a leaf module can block the whole repository from upgrading, so you either replace it or isolate it early.

### Q3. Give examples of smart casts that work in K2 but not in K1.

Four I would mention:

```kotlin
// 1. A type check stored in a local val
val isCat = animal is Cat
if (isCat) animal.purr()

// 2. || narrows to the closest common supertype
if (s is Postponed || s is Declined) s.describe()   // Status, not Any

// 3. Nullable class properties of function type
if (holder.onClick != null) holder.onClick()   // K1: holder.onClick?.invoke()

// 4. Variables captured by lambdas passed to inline functions
var current: Processor? = null
listOf(1, 2).forEach { current = next() }
if (current != null) current.process()   // safe: forEach runs in place
```

The fourth works because K2 treats inline functions as having an implicit `callsInPlace` contract, so a lambda cannot leak the variable to another thread. What still does not smart cast: `open` or custom-getter properties, mutable (`var`) properties, and public properties declared in another module, because a second read could return a different value.

### Q4. What is the difference between KSP and kapt, and why migrate?

kapt runs Java annotation processors on Kotlin code by generating Java stubs for every Kotlin declaration, then running `javac` processors on those stubs. Stub generation is a large, often non-incremental cost, and processors see a Java view of Kotlin (nullability only as annotations, no `internal`, mangled names).

KSP is a Kotlin-native processing API: processors see Kotlin symbols (declarations, types, annotations, nullability) directly, with no stubs. It cannot see expressions or modify code, which code generators do not need. KSP2 runs on the Kotlin Analysis API, and its versions are now decoupled from Kotlin's with a published compatible range.

Why migrate: build time (stub generation disappears), better incremental builds, correct Kotlin semantics in processors, and direction of travel (kapt is in maintenance; Room 3 is KSP-only; with AGP 9 built-in Kotlin, kapt comes from a "legacy" plugin). Constraint: a module can drop kapt only when every processor it uses supports KSP, otherwise you pay for both.

### Q5. What are guard conditions in `when`, and when would you use them?

Guard conditions (stable since Kotlin 2.2) add an `if` to a branch of a `when` with a subject:

```kotlin
when (state) {
    is UiState.Error if state.isRetryable -> showRetry(state)
    is UiState.Error -> showFatal(state)
    is UiState.Content if state.items.isEmpty() -> showEmpty()
    is UiState.Content -> showList(state.items)
    UiState.Loading -> showSpinner()
}
```

Inside the guard the subject is already smart cast. Before guards you had to nest a second `when` or an `if` inside the branch, or drop the subject and repeat `state is ...` on every line, losing exhaustiveness checks. With guards the `when` stays exhaustive over the sealed type, as long as there is an unguarded branch for each type (or `else`). I use them for UI state rendering and reducers.

### Q6. What problem does multi-dollar interpolation solve?

Kotlin uses `$` for templates, so writing a literal dollar sign in a raw string was awkward: `"${'$'}schema"`. Multi-dollar interpolation (stable since 2.2) lets you prefix a string with several `$` characters; only that many `$` in a row trigger interpolation.

```kotlin
val json = $$"""{ "$schema": "...", "title": "$$name" }"""
```

Here `$schema` is literal and `$$name` is interpolated. It matters for JSON schemas, GraphQL queries with `$variables`, shell scripts and test fixtures, all of which appear in Android projects (Apollo queries, CI scripts generated from Kotlin, MockWebServer fixtures).

### Q7. What are non-local `break` and `continue`?

Since Kotlin 2.2 (stable), `break` and `continue` inside a lambda passed to an **inline** function can target an enclosing loop, just as `return` could already return from the enclosing function:

```kotlin
for (section in sections) {
    section.rows.forEach { row ->
        if (row.isHeader) continue        // continues the outer for loop
        if (row.isTerminal) break         // leaves the outer for loop
        render(row)
    }
}
```

It works only because an inline lambda's body is pasted into the caller, so the loop is really there. For non-inline lambdas (or `crossinline` parameters) the compiler rejects it, because the lambda might run later, after the loop is gone.

### Q8. What are context parameters and how do they differ from context receivers?

Context parameters (stable in Kotlin 2.4) let a function or property declare values it needs from the caller's context: `context(logger: Logger) fun sync()`. Callers that have a `Logger` in their own context pass it implicitly; at the edge you provide it with `context(logger) { sync() }`.

The difference from the old experimental context receivers: receivers became implicit `this` receivers inside the body, so their members mixed with the class's own members and could resolve ambiguously. Context parameters are named and accessed by name, or by `contextOf<T>()` when declared as `_`. Context receivers were revoked; IntelliJ has a migration assist.

What is still experimental in 2.4: explicit context arguments at the call site (`sendNotification(emailSender = sender)`, added to resolve overload ambiguity) and callable references to functions with context parameters.

> [!SENIOR]
> The judgement call is where to use them. Good: cross-cutting capabilities that would otherwise be threaded through every call (logging, tracing spans, a transaction scope, Arrow's `Raise<E>`, DSL scopes). Bad: hiding a class's real dependencies, which makes code harder to read and test, and is what constructor injection is for. I would introduce them with a short guideline and a couple of reference uses, not let them spread organically.

### Q9. What are explicit backing fields and why do Android developers care?

An explicit backing field lets a property declare a different, more specific type for its storage than for its public API:

```kotlin
val uiState: StateFlow<UiState>
    field = MutableStateFlow<UiState>(UiState.Loading)   // the type argument is required here

fun refresh() { uiState.value = UiState.Loading }   // smart cast inside the class
```

Outside the class `uiState` is a `StateFlow`; inside the private scope the compiler smart casts it to `MutableStateFlow`. It replaces the `_uiState` / `uiState` pair that every ViewModel has, halving the declarations and removing a naming convention. It was experimental in 2.3 and is stable in 2.4.

Limits: with a sealed state, write the type argument. `MutableStateFlow(UiState.Loading)` alone gives the field the type `MutableStateFlow<UiState.Loading>`, and assigning any other state fails to compile. The field type must be a subtype of the property type, and the smart cast only applies where the field is accessible (the declaring class). It does not change the bytecode contract for Java callers, who still see a getter returning the property type.

### Q10. What is the unused return value checker and why does it matter?

It is a compiler check that reports an expression whose non-`Unit`, non-`Nothing` value is silently dropped. It was experimental in Kotlin 2.3 and 2.4 (`-Xreturn-value-checker=check` or `full`) and in Kotlin 2.5 it is stable and **enabled by default in `check` mode**, which reports ignored results of functions marked as must-use, including most of the standard library.

Classic bugs it catches (the last two only in `full` mode, or when those declarations are marked):

```kotlin
list.map { it.trim() }              // forgot to assign: the trimmed list is lost
text.replace("\r", "")              // Strings are immutable: nothing changed
state.copy(isLoading = false)       // copy created and dropped, state unchanged
repository.save(item)               // returns Result or Outcome, error ignored
```

You can mark your own APIs with `@MustUseReturnValues` (file, class) or switch the whole project to `full` mode, opt out per function with `@IgnorableReturnValue`, and silence a single call with `val _ = ...`. For a codebase that returns sealed results, this is the compiler finally enforcing that errors are not ignored.

### Q11. Which language features are still experimental, and would you use them?

As of December 2026: collection literals (`[1, 2, 3]`, 2.4), explicit context arguments (2.4), context-sensitive resolution, companion blocks and companion extensions (2.5), full multi-field value classes (2.5), strict equality checks for structural classes (2.5), and stdlib additions such as `allDistinct()`. Swift export is Beta in 2.5.

My policy:

- **Application code**: allowed when the benefit is real and the blast radius is small, with an agreed list in the build config, an owner, and a note in the architecture docs. Collection literals are pleasant but low value; I would wait.
- **Libraries and SDKs**: no experimental language features, because some produce pre-release binaries and force every consumer onto the same compiler setup.
- **Experimental APIs** (`@ExperimentalCoroutinesApi`, `@ExperimentalStdlibApi`): fine in app code when wrapped behind our own function, so a breaking change is one edit.

### Q12. How do `@RequiresOptIn`, `@OptIn` and `@SubclassOptInRequired` work?

`@RequiresOptIn` marks an annotation class as an opt-in marker. Any declaration annotated with that marker can only be used by code that either opts in with `@OptIn(Marker::class)` (local acceptance) or is itself annotated with the marker (propagating the requirement to its own callers). The level is `WARNING` or `ERROR`. Module-wide opt-in uses `compilerOptions.optIn`.

`@SubclassOptInRequired(Marker::class)` (stable since 2.1) applies the requirement only to **implementing or extending** a type, not to using it. It is for interfaces you expose for calling but whose shape you may still change, such as a plugin interface in a platform module.

In a multi-team codebase, I use these to mark internal or unstable platform APIs: the opt-in shows up in code review, and a grep tells you exactly who depends on the unstable surface before you change it.

### Q13. What is the difference between the Kotlin compiler version, `languageVersion` and `apiVersion`?

- The **compiler version** is the KGP and compiler binary you build with, for example 2.4.20.
- **`languageVersion`** selects language semantics and features. You can build with a 2.4 compiler but keep `languageVersion = 2.3` while you fix new errors. Kotlin 2.4 removed `-language-version=1.9`, the last route to K1 behaviour, and Kotlin 2.5 removed 2.0 and 2.1, so with a 2.5 compiler the floor is 2.2.
- **`apiVersion`** limits which standard library APIs your code may call, so a library compiled today can still run against an older `kotlin-stdlib` that consumers might have. It cannot be higher than `languageVersion`.

In an app, all three usually move together. In a library, `apiVersion` is the one that protects consumers.

### Q14. What JVM-level changes in Kotlin 2.x matter for Android?

- **Lambdas via `invokedynamic`** (default since 2.0): smaller bytecode, but the lambdas are not serializable and the experimental `reflect()` API does not support them. D8 desugars them for Android. If something relied on lambda class names or serialization, it breaks.
- **Interface default methods** (`-jvm-default=enable` default since 2.2): interface functions with bodies compile to JVM default methods, with compatibility bridges by default. Java interop and binary compatibility for library authors are what to check.
- **`when` with `invokedynamic`** (stable and default in 2.4.20) only applies when targeting JVM 21 bytecode. Most Android modules target 11 or 17, so it matters mainly for JVM modules.
- **Annotations in metadata** (default in 2.4) helps tools that read Kotlin metadata.

> [!SENIOR]
> A senior answer connects this to the build: R8 and D8 process the output, so raising `jvmTarget` or changing code generation can change shrinking and desugaring behaviour. Upgrade on a branch, compare APK size and startup with your benchmark suite, not just "it compiles".

### Q15. What does AGP 9's built-in Kotlin change for an Android project?

AGP 9 compiles Kotlin itself, so you remove `org.jetbrains.kotlin.android` from every module. AGP 9.0 to 9.5 have a runtime dependency on KGP 2.2.10 and upgrade lower versions automatically; you can pin a newer KGP to use newer language features. AGP 9.6 defaults to KGP 2.5.0 and fails the build for versions below 2.2.10. Compiler options still go in the `kotlin { compilerOptions { } }` block.

Knock-on effects:

- kapt is applied through AGP's `com.android.legacy-kapt` plugin, a nudge toward KSP.
- Kotlin Multiplatform modules must switch to the Android-KMP library plugin, and an Android app entry point inside a shared module has to move to its own module.
- Convention plugins that applied the Kotlin Android plugin or used the removed legacy variant API need updating.

It is a good moment to clean up build logic, but it is a build-wide migration: do it in a dedicated change, with the AGP Upgrade Assistant and CI green before mixing in other upgrades.

### Q16. How would you upgrade a 300-module Android app to the latest Kotlin?

A staged plan:

1. **Inventory.** List every compiler plugin, annotation processor and Gradle plugin per module, with the version that supports the target Kotlin. Check KSP's supported Kotlin range and the minimum AGP for the target KGP. Unsupported items are blockers to replace or isolate.
2. **Prepare on the current version.** Move kapt modules to KSP where possible. Fix deprecation warnings now, because the next version may turn them into errors. Remove experimental features you cannot carry forward.
3. **Upgrade the toolchain in one change.** Bump KGP (and, if needed, AGP and Gradle) on a branch; keep `languageVersion` at the old value if the new rules produce too many errors at once.
4. **Fix and ratchet.** Fix new errors module by module, then raise `languageVersion`. Use `-Xwarning-level` to promote specific warnings to errors gradually instead of a big-bang `allWarningsAsErrors`.
5. **Verify beyond compilation.** Unit and UI tests, R8 builds, APK size, startup and scroll benchmarks, a build-time comparison with build scans, and for libraries the ABI check.
6. **Roll out.** Merge behind a green CI, then let the IDE's K2 mode and new language features be adopted gradually with written guidelines.

> [!SENIOR]
> What makes this a lead answer: you name the owners (a platform team runs it, feature teams fix their modules with a deadline), you time-box blockers, you protect the release train (no Kotlin bump in the same release as a major feature), and you measure build time before and after so the business sees the payoff.

### Q17. How do you decide whether the team should adopt a new language feature?

I ask four questions:

1. **Stability.** Stable features are fair game. Experimental ones need a reason, an owner, and a removal plan if they change.
2. **Value per line.** Explicit backing fields remove boilerplate in every ViewModel: high value. Collection literals save a few characters: low value.
3. **Readability for the whole team**, including people who joined last week and engineers who mostly write Swift or TypeScript. Context parameters are powerful and easy to misuse, so they get guidelines and examples.
4. **Tooling.** Does lint, detekt, ktlint and the IDE support it? Does it affect generated code, R8 or binary compatibility?

Then I write it down: a short entry in the team's Kotlin style guide, a sample in a reference module, and if needed a lint rule. Features adopted "because someone liked them" without that tend to produce three styles in one codebase.

### Q18. Which Kotlin 2.5 changes would you highlight in an interview at the end of 2026?

Kotlin 2.5.0 was released on 2 December 2026. The highlights relevant to Android teams:

- **The unused return value checker is stable and on by default in `check` mode**, so an upgrade may surface new warnings for ignored results of standard library calls. That is mostly real bugs.
- **Name-based destructuring is stable** in `only-syntax` mode: `val (a, b) = x` keeps its positional meaning, the new `(val a, val b) = x` destructures by property name, which removes the "swapped component" bug class.
- **Improved compile-time constants** and **`@IntroducedAt`** (generating overloads for new optional parameters, useful for library authors) became stable.
- New experimental features: companion blocks and companion extensions (static-like members without a companion object) and full multi-field value classes.
- For KMP: Swift export moved to Beta (requires iOS 18 or later as the deployment target) and SwiftPM import is Beta. Kotlin/Wasm is stable.
- It requires AGP 8.8.2 or later, expects JDK 17 to run the compiler, and drops `languageVersion` 2.0 and 2.1.

I would also say I would let it settle for a patch release or two and check KSP and plugin compatibility before moving a large app.

## Problem solving

### Problem 1: Modernise a ViewModel with Kotlin 2.4 features

Rewrite this ViewModel using stable Kotlin 2.4 features, keeping the behaviour identical.

```kotlin
class OrdersViewModel(private val repo: OrdersRepository) : ViewModel() {
    private val _state = MutableStateFlow<OrdersState>(OrdersState.Loading)
    val state: StateFlow<OrdersState> = _state

    fun render(): String {
        val s = _state.value
        return when (s) {
            is OrdersState.Loaded -> {
                if (s.orders.isEmpty()) "No orders" else "${s.orders.size} orders"
            }
            is OrdersState.Error -> {
                if (s.canRetry) "Error, retry?" else "Error"
            }
            OrdersState.Loading -> "Loading"
        }
    }

    fun load() {
        viewModelScope.launch {
            _state.value = OrdersState.Loading
            _state.value = repo.load()
        }
    }
}
```

#### Solution

```kotlin
class OrdersViewModel(private val repo: OrdersRepository) : ViewModel() {

    // Explicit backing field: one declaration instead of _state + state.
    // <OrdersState> is needed: otherwise the field would be MutableStateFlow<OrdersState.Loading>.
    val state: StateFlow<OrdersState>
        field = MutableStateFlow<OrdersState>(OrdersState.Loading)

    // Guard conditions: flat, exhaustive, subject smart cast inside each guard.
    fun render(): String = when (val s = state.value) {
        is OrdersState.Loaded if s.orders.isEmpty() -> "No orders"
        is OrdersState.Loaded -> "${s.orders.size} orders"
        is OrdersState.Error if s.canRetry -> "Error, retry?"
        is OrdersState.Error -> "Error"
        OrdersState.Loading -> "Loading"
    }

    fun load() {
        viewModelScope.launch {
            state.value = OrdersState.Loading   // smart cast to MutableStateFlow inside the class
            state.value = repo.load()
        }
    }
}
```

Both features are stable in Kotlin 2.4, so no compiler flags. Behaviour is identical: the public type is still `StateFlow`, and the `when` is still exhaustive because each sealed subtype has an unguarded branch. The value for the team is readability and removing a naming convention, not performance.

### Problem 2: Plan the kapt to KSP migration

A 120-module project uses kapt in 45 modules for Hilt, Room 2.x, Moshi codegen, Data Binding and one in-house Java annotation processor. Build times are dominated by kapt stub generation. Plan the migration.

#### Solution

1. **Classify modules by processor set.** Modules using only Hilt, Room and Moshi can move now: all three support KSP. Data Binding has no KSP processor, so those modules keep kapt until they move to View Binding or Compose (Data Binding is in the same maintenance situation as the rest of the View system). The in-house processor needs a KSP rewrite, typically small, because KSP's model is close to the Java annotation processing one.
2. **Migrate in waves** through convention plugins: a `ksp` convention that applies `com.google.devtools.ksp` and maps `kapt(...)` dependencies to `ksp(...)`. Do leaf modules first, then shared ones, measuring with build scans after each wave.
3. **Do not run both in one module.** A module with one remaining kapt processor still pays for stub generation; finish modules completely.
4. **Room**: move to Room 2.x with KSP first. Room 3.0 is a separate migration (new `androidx.room3` package, coroutine-only APIs, SQLite driver APIs), so plan it on its own.
5. **Verify generated code** through the existing test suites (Hilt graph tests, Room migration tests, Moshi round-trip tests) rather than diffing generated sources.
6. **Lock it in**: a build check that fails when a new module applies kapt without an approved exception.

Expected outcome: shorter clean and incremental builds in migrated modules, and a clear list of the few modules still on kapt with an owner for each.

### Problem 3: Context parameters for tracing

You want every repository call to be traced with a span that includes a request ID, without adding a `tracer` parameter to 200 functions or making it a global. Show a design with context parameters, and say where you would not use them.

#### Solution

```kotlin
interface Tracer {
    suspend fun <T> span(name: String, attributes: Map<String, String> = emptyMap(), block: suspend () -> T): T
}

data class RequestContext(val requestId: String)

interface OrdersApi {
    suspend fun orders(userId: String): List<OrderDto>
}

data class OrderDto(val id: String)

// The data layer declares the capabilities it needs from the caller's context.
context(tracer: Tracer, request: RequestContext)
suspend fun OrdersApi.loadOrdersTraced(userId: String): List<OrderDto> =
    tracer.span("orders.load", mapOf("requestId" to request.requestId, "userId" to userId)) {
        orders(userId)
    }

// Use cases pass the context along implicitly, without naming it.
context(_: Tracer, _: RequestContext)
suspend fun refreshOrders(api: OrdersApi, userId: String): Int =
    api.loadOrdersTraced(userId).size

// The ViewModel is the edge that creates the context for one user action.
class OrdersScreenModel(private val api: OrdersApi, private val tracer: Tracer) : ViewModel() {
    fun refresh(userId: String) {
        viewModelScope.launch {
            context(tracer, RequestContext(requestId = java.util.UUID.randomUUID().toString())) {
                refreshOrders(api, userId)
            }
        }
    }
}
```

Why this design: tracing is a cross-cutting capability that every layer passes through but few layers use, which is exactly what context parameters are for. The request ID travels with the call chain without being a global or a thread-local (thread-locals are unreliable across coroutine thread switches unless you also use a `ThreadContextElement`).

Where I would not use them: for the repository's real collaborators (the API client, the DAO). Those stay constructor-injected so the class's dependencies are visible and testable. I would also keep the number of context parameters per function small; three or four implicit values on every signature becomes hard to follow.

## Recap

- K2 is a new **frontend** (FIR), default since 2.0 and the only compiler since 2.4; the IR backend was already shared. Benefits: speed, IDE and compiler consistency, better smart casts, a cleaner plugin API.
- Compiler plugins had to be ported: Compose, serialization and Parcelize now ship with Kotlin (`org.jetbrains.kotlin.plugin.compose`), kapt is in maintenance, KSP2 is the path forward with its own version line.
- Stable in 2.2: guard conditions, non-local `break`/`continue`, multi-dollar interpolation. Stable in 2.3: nested type aliases, data-flow exhaustiveness, `Instant`. Stable in 2.4: context parameters, explicit backing fields, `Uuid` (its V4/V7 generators in 2.5), `isSorted()`.
- Kotlin 2.5 (2 December 2026): unused return value checker stable and on by default, name-based destructuring stable in `only-syntax` mode, Swift export Beta.
- Still experimental: collection literals, explicit context arguments, companion blocks, full value classes, context-sensitive resolution. Rich Errors is only a proposal.
- Language features use `-X` flags (some produce pre-release binaries); APIs use `@RequiresOptIn` / `@OptIn`; `@SubclassOptInRequired` guards implementations.
- AGP 9 compiles Kotlin itself (no `kotlin-android` plugin), forces KMP modules onto the Android-KMP library plugin, and moves kapt to `legacy-kapt`.
- Migrating a large app: inventory plugins, move to KSP, fix deprecations first, upgrade the toolchain in one change, ratchet warnings, verify with tests, benchmarks and build scans.
