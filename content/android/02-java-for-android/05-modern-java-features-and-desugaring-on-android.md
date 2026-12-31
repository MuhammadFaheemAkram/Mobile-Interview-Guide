---
title: Modern Java Features & Desugaring
summary: Java 8 to 21 features from an Android point of view, how D8 and R8 desugar language features, how core library desugaring backports java.time and streams, the difference between language level, JDK toolchain and API level, why there are no virtual threads, and Streams versus Kotlin collections and sequences.
level: advanced
tags: [android, java, desugaring, d8, r8, java-time, streams, records, toolchain, kotlin]
checked: 2026-12-23
---

## Overview

Android does not run a JVM and does not ship a full JDK. Your Java and Kotlin code is compiled to JVM bytecode, then converted to DEX by D8, and runs on ART against Android's own implementation of the core libraries (`libcore`, based on OpenJDK but versioned by **Android API level**, not by Java version). That split creates questions that only Android developers face: "can I use records with minSdk 24?", "why does `LocalDate` crash on Android 7 when it compiles fine?", "why did `list.removeFirst()` start crashing older devices after we raised compileSdk?".

The answer is **desugaring**, which comes in two kinds:

1. **Language feature desugaring**: D8 and R8 rewrite bytecode that uses newer language constructs (lambdas, default methods, records, string concatenation via `invokedynamic`) into constructs every supported device can run. Always on, no setup.
2. **Core library desugaring**: an opt-in step that rewrites calls to newer `java.*` APIs (`java.time`, `java.util.stream`, `Optional`, parts of `java.nio.file`) to a backported implementation bundled into your APK.

Interviewers ask this to see whether you understand the toolchain rather than only the language: what the three "versions" (language level, toolchain JDK, API level) each control, where a `NoSuchMethodError` really comes from, and when a Kotlin team should care about Java features at all. Senior candidates are also expected to compare Java Streams with Kotlin collections and sequences, and to explain why virtual threads are not an Android answer to concurrency.

Neighbouring topics: the D8 and R8 pipeline and DEX format are covered in Runtime, ART & Memory (ART, DEX & compilation); R8 keep rules and shrinking in Build, Gradle & Modularization; threads and executors in the previous topic of this section.

## How it works under the hood

### Three different version numbers

Most confusion comes from mixing up three settings that control different things.

| Setting | Where | What it controls | Typical value in 2026 |
| --- | --- | --- | --- |
| Java language level (`sourceCompatibility`, `targetCompatibility`) and Kotlin `jvmTarget` | `compileOptions`, `kotlin { compilerOptions }` | Which syntax javac accepts and which class file version and bytecode it emits | 17 (some teams 21) |
| JDK toolchain | `java { toolchain }` or `kotlin { jvmToolchain() }`, Gradle's JDK | Which JDK runs javac, kotlinc and the build itself | 17 or 21 (AGP 9 needs JDK 17 or newer) |
| Android API level (`compileSdk`, `minSdk`, `targetSdk`) | `android { }` | Which `java.*` and `android.*` APIs exist at compile time and on devices, and which behaviour changes apply | compileSdk 37, minSdk 23 to 26 is common |

The key insight: **the language level decides syntax, the API level decides which library classes and methods exist on the device**. Setting `targetCompatibility` to 21 does not make Java 21 library methods available on an Android 8 phone. The `java.*` classes your app calls at run time come from the device's ART module, and `android.jar` for your `compileSdk` tells the compiler which ones exist, annotated with the API level that added them.

```mermaid
flowchart LR
  J["Java sources"] --> JC["javac, language level 17 or 21"]
  K["Kotlin sources"] --> KC["kotlinc, jvmTarget"]
  JC --> CF["class files"]
  KC --> CF
  CF --> D8["D8 or R8: language desugaring, DEX"]
  LIB["desugar_jdk_libs"] --> L8["L8: backported java.time, streams"]
  D8 --> APK["DEX files in the APK"]
  L8 --> APK
  APK --> ART["ART on device: libcore for that API level"]
```

### Language feature desugaring in D8

D8 reads class files and must produce DEX that runs on your `minSdk`. When the bytecode uses something the target runtime cannot execute, D8 rewrites it.

| Feature | What javac emits | What D8 does |
| --- | --- | --- |
| Lambdas and method references (Java 8) | `invokedynamic` with `LambdaMetafactory` | Generates a synthetic class implementing the functional interface (`ExternalSyntheticLambda` in recent D8). Older versions cached one instance of a non-capturing lambda; recent ones create a new instance each time |
| Default and static interface methods (Java 8) | Interface method bodies | Native on API 24+; below that, moves bodies into a companion class and rewrites calls |
| try-with-resources | Calls to `Throwable.addSuppressed` and `close()` | Supported on all API levels; backports `addSuppressed` where missing |
| String concatenation (Java 9+) | `invokedynamic` with `StringConcatFactory` | Rewrites to `StringBuilder` calls |
| Private interface methods (Java 9) | Private method in an interface | Handled like default methods |
| Nest-based access (Java 11) | `NestHost` and `NestMembers` attributes | Adds bridges where needed |
| Records (Java 16) | `java.lang.Record` subclass, `ObjectMethods` bootstrap | Rewrites into an ordinary class with generated `equals`, `hashCode`, `toString` (AGP 8.1+, compileSdk 34+) |
| Sealed classes (Java 17) | `PermittedSubclasses` attribute | Accepted; the runtime restriction is not something older ART enforces |
| Pattern matching for `switch` (Java 21) | `invokedynamic` with `SwitchBootstraps.typeSwitch` | Recent D8 and R8 versions desugar it into `instanceof` chains |
| `var`, switch expressions, text blocks, `instanceof` patterns | Ordinary bytecode | Nothing to do: these are purely compile-time |

Kotlin benefits from the same work. Since Kotlin 2.0, Kotlin lambdas are compiled with `invokedynamic` by default, and D8 desugars them exactly like Java lambdas. That is why a Kotlin app with minSdk 23 can use indy lambdas without caring.

Things desugaring **cannot** do: `MethodHandle.invoke` and `invokeExact` are not desugared and need minSdk 26, and lambdas are not serialisable on Android.

### Core library desugaring

Language desugaring changes how code is expressed; it cannot create classes that do not exist on the device. `java.time.LocalDate` appeared on Android in API 26, and `java.util.stream` in API 24. Calling them on older devices throws `NoClassDefFoundError` or `NoSuchMethodError`.

**Core library desugaring** fixes that:

1. You enable `isCoreLibraryDesugaringEnabled` and add the `coreLibraryDesugaring` dependency on `com.android.tools:desugar_jdk_libs`.
2. D8 rewrites references to supported APIs (for example `java.time.LocalDate`) to a backported copy in the `j$` package (`j$.time.LocalDate`), but only where the API would be missing on your `minSdk`.
3. A separate tool, **L8**, compiles the backported library into its own DEX file and, in release builds, shrinks it with R8 using the keep rules your app's usage generates, so you only ship what you call.
4. Wrapper and conversion code handles the boundary with Android framework APIs that already take or return the real `java.*` types on newer devices.

What the default specification covers, per the Android documentation: sequential streams (`java.util.stream`), a large subset of `java.time`, `java.util.function`, `Optional` and its primitive variants, newer `Map`, `Collection` and `Comparator` methods, some atomic additions and a fixed `ConcurrentHashMap`. Desugared library 2.x (AGP 7.4+) adds Java 11 APIs. There are three artifacts:

| Artifact | Contents | Use when |
| --- | --- | --- |
| `desugar_jdk_libs_minimal` | A small subset, mostly `java.util.function` and a few others | You need very little and care about size |
| `desugar_jdk_libs` | The default specification above | Most apps |
| `desugar_jdk_libs_nio` | Default plus a subset of `java.nio.file` | You use `Path` and `Files` on old devices |

Costs: extra DEX code (shrunk in release), a slightly longer build, and the requirement that shrinking go through R8 rather than another shrinker. Parallel streams are only supported on API 21+. Anything not in the specification (for example `CompletableFuture`, which is a platform API from 24) still needs a runtime check.

### When the platform already has the API

Android's core libraries have been catching up with OpenJDK LTS releases:

| Android release | Core library alignment |
| --- | --- |
| 7.0 (API 24) | Java 8 streams, `java.util.function`, `Optional`, default methods natively, `CompletableFuture` |
| 8.0 (API 26) | `java.time`, `MethodHandle` |
| 11 (API 30) | Java 9 collection factories such as `List.of`, `Set.of`, `Map.of` |
| 14 (API 34) | About 300 `java.base` classes updated toward Java 17, including `java.lang.Record`; Java 17 language support |
| 15 (API 35) | More OpenJDK 17-aligned APIs, including sequenced collections (`SequencedCollection`, `addFirst`, `getFirst`, `removeFirst`) |

Since Android 12, ART and the core libraries ship as a **Mainline module** updated through Google Play system updates, so newer `java.*` code reaches devices without a full OS update. That does **not** change what your code may call: the SDK still annotates each API with the level that added it, and lint's `NewApi` check still requires a `Build.VERSION.SDK_INT` guard or a minSdk at least that high.

### The `removeFirst()` trap: Kotlin resolving to a JDK method

Kotlin's stdlib has had `MutableList.removeFirst()` and `removeLast()` extension functions for years. When `compileSdk` is 35 or higher, `android.jar` contains Java 21's `List.removeFirst()` as a **member** method. Members win over extensions, so the same Kotlin source now compiles to a call to the JDK method, which does not exist on devices below API 35. The result is a `NoSuchMethodError` on older phones after a change that only raised `compileSdk`.

The fix is to call something that is not ambiguous: `removeAt(0)` and `removeAt(lastIndex)`, or `first()` and `last()` for reads. Recent Android lint flags these calls. The general lesson: raising `compileSdk` can silently change which method a Kotlin call resolves to, so review lint `NewApi` results after every compileSdk bump.

### Java 8 to 21 at a glance, from the Android side

| Java | Feature | On Android | Kotlin equivalent |
| --- | --- | --- | --- |
| 8 | Lambdas, method references | Desugared, any API level | Lambdas, function references |
| 8 | Default and static interface methods | Desugared below 24 | Interface bodies, companion objects |
| 8 | Streams | API 24, or core library desugaring | Collection operators, `Sequence` |
| 8 | `Optional` | API 24, or desugaring | Nullable types |
| 8 | `java.time` | API 26, or desugaring | Same API, or `kotlinx-datetime` |
| 9 | `List.of`, `Set.of`, `Map.of` | API 30; D8 backports them below that, without core library desugaring | `listOf`, `mapOf` |
| 9 | Modules (JPMS) | Not applicable | Gradle modules, `internal` |
| 10 | `var` | Compile time only | `val`, `var` |
| 11 | `HttpClient` | Not available | OkHttp, Ktor |
| 14 | Switch expressions | Compile time only | `when` expression |
| 15 | Text blocks | Compile time only | Raw strings `"""` with `trimIndent()` |
| 16 | Records | Desugared (AGP 8.1+, compileSdk 34+) | `data class`, `@JvmRecord` |
| 16 | Pattern matching for `instanceof` | Compile time only | Smart casts |
| 17 | Sealed classes and interfaces | Supported | `sealed class`, `sealed interface` |
| 21 | Pattern matching for `switch`, record patterns | Desugared by recent D8/R8 | `when` with smart casts and guards |
| 21 | Sequenced collections | API 35 | `first()`, `last()`, `asReversed()` |
| 21 | Virtual threads | Not available | Coroutines |

### Why there are no virtual threads on Android

Virtual threads (Project Loom, final in Java 21) are lightweight threads scheduled by the JVM onto a small pool of carrier threads. When a virtual thread blocks on I/O, the JVM unmounts its stack and runs another one. That needs deep runtime support: continuations in the VM, a scheduler, and a rewritten blocking I/O layer.

ART offers apps no such machinery (some hidden, unfinished classes exist in recent platform builds, but you cannot use them), and the Android SDK, API 37 included, does not expose `Thread.ofVirtual()` or `Executors.newVirtualThreadPerTaskExecutor()`. No desugaring can add it, because it is a runtime feature, not syntax or a library. The Android answer to "cheap concurrent tasks that wait on I/O" is Kotlin coroutines: suspension is compiled into state machines, so it needs nothing from the runtime. The trade-off is that coroutines need `suspend` to be "coloured" through the call chain, while virtual threads make blocking code cheap without changing signatures. For server-side Kotlin on JDK 21+, both coexist (`Executors.newVirtualThreadPerTaskExecutor().asCoroutineDispatcher()`), but on Android the question does not arise.

### Streams versus Kotlin collections and sequences

All three express pipelines of `map`, `filter` and friends, but they evaluate differently.

| | Java Stream | Kotlin collection operators | Kotlin `Sequence` |
| --- | --- | --- | --- |
| Evaluation | Lazy, element by element, runs on the terminal operation | Eager: each step builds a full intermediate list | Lazy, element by element |
| Reuse | Single use: a second terminal op throws `IllegalStateException` | Results are plain lists | Usually re-iterable (depends on the source) |
| Parallelism | `parallelStream()` on the common ForkJoinPool | None | None (use coroutines) |
| Primitives | `IntStream`, `LongStream`, `DoubleStream` avoid boxing | `IntArray` helpers; `List<Int>` boxes | Boxes |
| Nullability | `Optional`, nulls inside streams are allowed but awkward | Nullable types, `mapNotNull`, `filterNotNull` | Same as collections |
| Availability on Android | API 24 or desugaring | Always (Kotlin stdlib) | Always |
| Best for | Java code, interop | Small and medium collections, most UI code | Long chains on large data, early termination, infinite generators |

Order of evaluation is the classic question. With collections, `map` runs on every element, then `filter` runs on every mapped element. With streams and sequences, each element goes through the whole chain before the next one starts, and a short-circuiting operation (`first`, `findFirst`, `take`, `limit`) stops early.

```mermaid
flowchart LR
  subgraph E["Eager list: step by step"]
    E1["map all 1,2,3"] --> E2["filter all"] --> E3["first"]
  end
  subgraph L["Stream or Sequence: element by element"]
    L1["1: map, filter"] --> L2["2: map, filter, match"] --> L3["stop"]
  end
```

Laziness is not free: each element passes through iterator objects and lambdas, so for a list of 20 items an eager chain is usually faster and simpler. Sequences and streams win when the data is large, the chain is long, or you stop early.

## Code examples

### Build configuration: language level, toolchain and desugaring

```kotlin
// app/build.gradle.kts (AGP 9: Kotlin support is built in, no separate kotlin-android plugin)
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
}

android {
    namespace = "com.example.app"
    compileSdk = 37

    defaultConfig {
        minSdk = 24          // below 26, java.time needs desugaring
        targetSdk = 37
    }

    compileOptions {
        // Language level: which syntax javac accepts and which bytecode version it emits.
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // Backport java.time, streams, Optional and friends to old API levels.
        isCoreLibraryDesugaringEnabled = true
    }
}

kotlin {
    // Which JDK runs kotlinc and javac. Independent of what runs on the device.
    jvmToolchain(17)
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17   // keep equal to targetCompatibility; a mismatch fails the build
    }
}

dependencies {
    coreLibraryDesugaring(libs.desugar.jdk.libs)
}
```

```toml
# gradle/libs.versions.toml
[versions]
desugarJdkLibs = "2.1.4"   # check the latest release; 2.x needs AGP 7.4+

[libraries]
desugar-jdk-libs = { module = "com.android.tools:desugar_jdk_libs", version.ref = "desugarJdkLibs" }
```

Library modules that use desugared APIs in instrumented tests, or that are linted on their own, need the same `compileOptions` and dependency. A library published as an AAR that relies on desugaring records that fact in its AAR metadata, and an app that consumes it without enabling desugaring fails the `checkAarMetadata` task instead of crashing on old devices at run time.

### What D8 does to a lambda

```java
public final class Greeter {
    public void greetAll(java.util.List<String> names) {
        names.forEach(name -> System.out.println("Hi " + name));   // lambda + string concat
    }
}
```

```text
javac output (simplified)
  invokedynamic accept()Ljava/util/function/Consumer;  // bootstrap: LambdaMetafactory
  invokeinterface java/util/List.forEach
  in lambda$greetAll$0: invokedynamic makeConcatWithConstants  // bootstrap: StringConcatFactory

D8 output for minSdk 21 (simplified)
  class Greeter$$ExternalSyntheticLambda0 implements Consumer {
      void accept(Object o) { Greeter.lambda$greetAll$0((String) o); }
  }
  greetAll passes a new Greeter$$ExternalSyntheticLambda0 to forEach (older D8 cached one INSTANCE)
  lambda$greetAll$0 builds the string with StringBuilder.append calls
  List.forEach is a default method from API 24; below that it is rewritten
  to a desugared helper (with core library desugaring) or must not be called
```

The last line is the subtle part: the lambda syntax is always fine, but `Iterable.forEach` itself is an **API**. On minSdk 21 it needs core library desugaring, or lint reports `NewApi`. In Kotlin, `names.forEach {}` is the stdlib inline function, compiled to a plain loop, so it has no such issue.

### java.time on minSdk 24 with desugaring

```kotlin
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

class SubscriptionFormatter(private val zone: ZoneId = ZoneId.systemDefault()) {

    private val formatter = DateTimeFormatter.ofPattern("d MMM yyyy")   // thread-safe, unlike SimpleDateFormat

    fun renewalText(renewsAtEpochMs: Long, now: Instant = Instant.now()): String {
        val renewsAt = Instant.ofEpochMilli(renewsAtEpochMs)
        val date: LocalDate = renewsAt.atZone(zone).toLocalDate()
        val daysLeft = Duration.between(now, renewsAt).toDays()
        return "Renews on ${formatter.format(date)} ($daysLeft days)"
    }
}
```

The rewrite depends on your minSdk at build time, not on the device: with minSdk 24, D8 rewrites these references to `j$.time` and the backport runs on every device, new ones included. With minSdk 26 or higher the same code uses the platform `java.time`. You write the code once. Before desugaring existed, apps used ThreeTenABP for this; if you still see it, it can be removed after enabling desugaring. For Kotlin Multiplatform code, `kotlinx-datetime` is the portable choice.

### Records, sealed interfaces and pattern matching in Java, with the Kotlin equivalent

```java
// Java 21 source, compiled with targetCompatibility 21 and a recent AGP.
public sealed interface PaymentResult permits PaymentResult.Success, PaymentResult.Declined, PaymentResult.Failed {

    record Success(String transactionId, long amountMinor) implements PaymentResult { }
    record Declined(String reason) implements PaymentResult { }
    record Failed(Throwable cause) implements PaymentResult { }

    static String describe(PaymentResult result) {
        return switch (result) {                                  // exhaustive: sealed + records
            case Success(String id, long amount) when amount == 0 -> "Free order " + id;
            case Success(String id, long amount) -> "Paid " + amount + " (" + id + ")";
            case Declined(String reason) -> "Declined: " + reason;
            case Failed f -> "Error: " + f.cause().getMessage();
        };
    }
}
```

```kotlin
// The Kotlin equivalent: no desugaring questions, works on any minSdk.
sealed interface PaymentResult {
    data class Success(val transactionId: String, val amountMinor: Long) : PaymentResult
    data class Declined(val reason: String) : PaymentResult
    data class Failed(val cause: Throwable) : PaymentResult
}

fun describe(result: PaymentResult): String = when (result) {
    is PaymentResult.Success if result.amountMinor == 0L -> "Free order ${result.transactionId}"   // guard condition
    is PaymentResult.Success -> "Paid ${result.amountMinor} (${result.transactionId})"
    is PaymentResult.Declined -> "Declined: ${result.reason}"
    is PaymentResult.Failed -> "Error: ${result.cause.message}"
}
```

The Java version needs compileSdk 34+ for records and a recent D8 for the `switch` patterns. A record's accessors are `transactionId()`, not `getTransactionId()`, which matters when Kotlin calls it: Kotlin sees record components as properties, so `success.transactionId` works from Kotlin. To expose a Kotlin class to Java code as a real record, annotate a data class with `@JvmRecord`.

### Text blocks, `var` and switch expressions

```java
final class Queries {

    // Text block (Java 15): the common indentation (closing delimiter included) is stripped.
    static final String RECENT_ORDERS = """
            SELECT id, total, created_at
            FROM orders
            WHERE user_id = ?
            ORDER BY created_at DESC
            LIMIT 50
            """;

    static int retryDelayMs(int attempt) {
        var base = 500;                             // var: local type inference, still int
        return switch (attempt) {                   // switch expression: no fall-through
            case 0 -> 0;
            case 1, 2 -> base * attempt;
            default -> {
                int capped = Math.min(attempt, 6);
                yield base * (1 << capped);         // yield returns a value from a block
            }
        };
    }
}
```

None of these need anything from the device: javac turns them into ordinary bytecode, so they work with any minSdk once the language level allows them.

### The same pipeline as a Stream, a list chain and a Sequence

```java
// Java Stream (API 24+ or desugaring): lazy, single use.
List<String> topTitles = articles.stream()
        .filter(a -> !a.isDraft())
        .sorted(Comparator.comparingInt(Article::getScore).reversed())
        .limit(10)
        .map(Article::getTitle)
        .collect(Collectors.toList());
```

```kotlin
// Kotlin collections: eager, each step allocates a list. Fine for hundreds of items.
val topTitles = articles
    .filterNot { it.isDraft }
    .sortedByDescending { it.score }
    .take(10)
    .map { it.title }

// Sequence: lazy, element by element. sortedByDescending still needs all elements,
// but filtering and mapping happen without intermediate lists.
val firstMatch = hugeLog.asSequence()
    .map { parseLine(it) }            // parsed only until a match is found
    .filter { it.level == Level.ERROR }
    .firstOrNull()                    // short-circuits
```

Evaluation order, the classic interview probe:

```kotlin
listOf(1, 2, 3).map { println("map $it"); it * 2 }.first { println("check $it"); it > 2 }
// map 1, map 2, map 3, check 2, check 4

listOf(1, 2, 3).asSequence().map { println("map $it"); it * 2 }.first { println("check $it"); it > 2 }
// map 1, check 2, map 2, check 4
```

### Avoiding the sequenced collections trap

```kotlin
fun popOldest(queue: MutableList<Message>): Message? {
    if (queue.isEmpty()) return null
    // queue.removeFirst()  // with compileSdk 35+, resolves to java.util.List.removeFirst (API 35):
    //                      // NoSuchMethodError on Android 14 and older devices
    return queue.removeAt(0)   // unambiguous, works everywhere
}

// Reading is safe with the Kotlin stdlib functions, which are not JDK members:
fun newest(messages: List<Message>): Message? = messages.lastOrNull()
```

If a hot path really needs a deque, use `ArrayDeque` from the Kotlin stdlib (`kotlin.collections.ArrayDeque`), whose `removeFirst()` is its own member and is O(1).

### Guarding a platform API that is not desugared

```kotlin
import android.os.Build
import androidx.annotation.RequiresApi
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

class LegacySdkAdapter(private val sdk: LegacyAsyncSdk) {

    fun fetchWithTimeout(id: String): CompletableFuture<String> {
        val future = sdk.fetch(id)                       // the SDK returns CompletableFuture (API 24)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            withPlatformTimeout(future)                  // orTimeout is API 31
        } else {
            future                                       // older devices: caller applies its own timeout
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun withPlatformTimeout(f: CompletableFuture<String>) = f.orTimeout(5, TimeUnit.SECONDS)
}

interface LegacyAsyncSdk { fun fetch(id: String): CompletableFuture<String> }
```

Putting the newer call in a separate `@RequiresApi` method keeps lint satisfied and avoids class verification problems on old devices. In a Kotlin codebase the usual alternative is to convert with `future.await()` inside `withTimeout`, which needs no API check at all.

## Pitfalls and interview traps

> [!TRAP]
> **"Setting `targetCompatibility` to 17 lets me use Java 17 APIs."** It only allows Java 17 syntax and bytecode. Which library methods exist depends on the device's API level. `String.formatted()`, `List.of()` and `Stream.toList()` all have their own API levels. Desugaring covers some of them (D8 backports `List.of()`), never all; lint's `NewApi` check is the source of truth.

> [!TRAP]
> **"Lambdas need API 24."** Lambda syntax is desugared by D8 for every API level. What needs API 24 (or core library desugaring) are the **APIs** lambdas are often passed to: `Iterable.forEach`, `Map.computeIfAbsent`, `Stream`. Interviewers like to see that you separate syntax from library.

> [!WARNING]
> Raising `compileSdk` to 35 or later can make Kotlin's `list.removeFirst()` and `removeLast()` compile to the Java 21 member methods, which crash with `NoSuchMethodError` below API 35. Use `removeAt(0)` and `removeAt(lastIndex)`, and treat new `NewApi` lint findings after a compileSdk bump as release blockers.

> [!TRAP]
> **"Core library desugaring backports all of the JDK."** It covers a documented subset: sequential streams, most of `java.time`, `java.util.function`, `Optional`, newer collection methods, some concurrency fixes and, in the `nio` variant, part of `java.nio.file`. `CompletableFuture`, `HttpClient`, virtual threads and most of `java.nio.channels` are not in it.

> [!TRAP]
> **"ART updates through Mainline, so I can call newer java.* APIs on older Android versions."** Mainline means devices may have newer code, but the SDK's API level annotations still govern what you may call without a check. Write code against `minSdk` and guard the rest.

> [!WARNING]
> Parallel streams run on `ForkJoinPool.commonPool()`, sized for CPU work and shared by the whole process. On a phone with a few big and a few little cores, a parallel stream over a small list is usually slower than a sequential loop, and any blocking inside it starves other users of the pool. Do not use `parallelStream()` in app code.

> [!TRAP]
> **"Java Streams and Kotlin sequences are the same."** Both are lazy and element-by-element, but a Stream is single use (a second terminal operation throws `IllegalStateException`), supports parallel execution and primitive specialisations, and needs API 24 or desugaring. A `Sequence` is usually re-iterable, has no parallel mode and is always available.

> [!TRAP]
> **"Records and data classes are interchangeable."** Records have accessor methods named after components (`id()`), are always final with final fields, have no `copy()` and no `componentN()` functions. Kotlin data classes can have `var` properties and generate `copy()`. `@JvmRecord` makes a data class compile to a record only if its properties are all `val` and it does not extend another class.

> [!WARNING]
> Keeping the Java `targetCompatibility` and Kotlin `jvmTarget` different fails the build in current Kotlin Gradle plugins. Use a single toolchain setting (`kotlin { jvmToolchain(17) }`) and set both targets explicitly so that upgrades do not drift.

## Interview questions

### Q1. What is desugaring on Android?

Desugaring is the rewriting of code that uses newer Java features into code that runs on older Android runtimes. It happens in D8 (debug builds) or R8 (release builds) while converting class files to DEX.

There are two kinds. Language feature desugaring is always on and handles syntax and bytecode features: lambdas and method references become synthetic classes, default interface methods move into companion classes below API 24, `invokedynamic` string concatenation becomes `StringBuilder` calls, records become ordinary classes. Core library desugaring is opt-in and handles missing **library** classes: calls to `java.time`, streams and other supported APIs are redirected to a backported copy that is packaged into the app.

The point of both is to decouple the language version you write in from the oldest device you support.

### Q2. Explain the difference between Java language level, the JDK toolchain and the Android API level.

The language level (`sourceCompatibility`, `targetCompatibility`, Kotlin's `jvmTarget`) decides which syntax the compilers accept and what bytecode version they emit. The toolchain is the JDK that javac and kotlinc use, and Gradle toolchains let you pin it; Gradle itself also runs on a JDK, which AGP 9 requires to be 17 or newer. The API level (`compileSdk`, `minSdk`, `targetSdk`) decides which `java.*` and `android.*` APIs exist: `compileSdk` for what the compiler can see, `minSdk` for what is guaranteed on every device, `targetSdk` for which behaviour changes apply.

They are independent. You can write Java 17 syntax with minSdk 24, compile with JDK 21, and still be unable to call a method added in API 35 without a version check.

> [!SENIOR]
> A senior answer adds the operational side: pin the toolchain in the build (not on developers' machines), keep `targetCompatibility` and `jvmTarget` in a convention plugin so every module agrees, raise `compileSdk` early to see new APIs and lint findings, and raise `minSdk` on a data-driven schedule using the share of active users on each version.

### Q3. Which Java 8 features can you use on any Android version?

All the **language** features: lambdas, method references, default and static interface methods, repeating annotations and try-with-resources are desugared for every API level. Type annotations work at compile time only.

The Java 8 **APIs** are a different story. `java.util.stream`, `java.util.function`, `Optional` and new collection methods arrived natively in API 24, and `java.time` in API 26. Below those levels you need core library desugaring or a backport. `MethodHandle.invoke` and `invokeExact` are not desugared at all and need minSdk 26.

### Q4. How does core library desugaring work internally?

When it is enabled, D8 knows the desugared library specification. For every reference to a supported API that is missing at your minSdk, it rewrites the call site to the backported implementation in the `j$` namespace, for example `j$.time.LocalDate`. A separate step, L8, compiles `desugar_jdk_libs` into its own DEX. In release builds L8 shrinks that library with R8, using keep rules generated from what your code actually references, so you ship only the used parts.

Where the backported types meet framework APIs that use the real `java.*` types on newer devices, conversion wrappers translate between the two. That is why desugaring works even when a framework method returns a `java.time` object on API 26+ and your code passes it on.

The visible effects: some extra DEX code after shrinking (how much depends on which APIs you use, so measure it with the APK Analyzer), slightly longer builds, and stack traces that mention `j$` classes, on every device when your minSdk needs the backport.

### Q5. Your app crashes with `NoSuchMethodError` on Android 8 but works on Android 14. How do you approach it?

The method exists in the newer device's core library or framework and not in the older one. Typical causes: a call to an API added after the app's minSdk without a version check (lint `NewApi` should have caught it, so check whether it was suppressed or is inside a library), a library compiled against newer APIs, Kotlin resolving a call to a new JDK member after a compileSdk bump (`removeFirst` on API 35), or a dependency that relies on core library desugaring when the app does not enable it.

Steps: read the stack trace for the exact method, check its "Added in API level" in the reference, run lint with `NewApi` on the app and look at `lint-baseline.xml` for suppressed findings, check whether the API is covered by desugaring, and decide between enabling desugaring, a version check, or an alternative API. Then add a test on an emulator at minSdk in CI so the same class of bug fails early.

### Q6. Can you use records on Android? What happens to them?

Yes. You need AGP 8.1 or newer, compileSdk 34 or newer (so `java.lang.Record` is in `android.jar`) and a Java language level of at least 16, usually 17. D8 and R8 rewrite each record into an ordinary final class with private final fields, accessors, and generated `equals`, `hashCode` and `toString` that delegate to a shared helper, so records run on any supported API level.

Two things to know. Accessors are named after components (`name()`), and from Kotlin they appear as properties. And reflection-based libraries need records to keep their component metadata; with R8 that may need keep rules, which is one more reason Kotlin teams use `data class` with kotlinx.serialization instead.

### Q7. What Java features are purely compile-time and need nothing from the device?

`var`, switch expressions with `yield`, text blocks, pattern matching for `instanceof`, enhanced `for`, generics (erased), and most annotations. javac turns them into the same bytecode you could have written by hand, so they work with any minSdk once the language level allows them.

Features that need help from D8 are the ones whose bytecode uses `invokedynamic` or new class file attributes: lambdas, string concatenation, records, nest-based access and pattern matching for `switch`. Features that need help from the **library** are anything that calls a new `java.*` class or method.

### Q8. Why does Android not have virtual threads, and what do you use instead?

Virtual threads require the runtime to capture and restore a thread's stack when it blocks, a scheduler that mounts virtual threads on carrier threads, and a blocking I/O layer that cooperates with that scheduler. That is VM work, and ART does not offer it to apps; the Android SDK (API 37 included) does not expose `Thread.ofVirtual()` or the virtual-thread executor. Desugaring cannot add it because it is not syntax or a library class.

The Android answer is Kotlin coroutines. Suspension is compiled into a state machine, so it needs nothing from the runtime, it works on every API level, and it comes with structured concurrency and cancellation. The cost compared with virtual threads is that `suspend` must propagate through call signatures, while virtual threads let ordinary blocking code scale. For a mobile app, where the number of concurrent tasks is small and the main problem is keeping work off the UI thread with clear lifetimes, coroutines are the better fit anyway.

### Q9. Compare Java Streams with Kotlin collection operators and sequences.

Java Streams are lazy and element-by-element, single use, support parallel execution and primitive specialisations, and need API 24 or desugaring. Kotlin collection operators are eager: each step builds a new list, which is simple and fast for small collections. Kotlin sequences are lazy like streams, usually re-iterable, have no parallel mode and are always available.

In practice I use plain collection operators for UI-sized data, sequences when the chain is long, the data large, or I stop early with `first` or `take`, and streams only when I am in Java code or an API hands me one. Laziness has per-element overhead, so a sequence over ten items is not an optimisation.

> [!SENIOR]
> What lifts this answer is talking about allocation and measurement: an eager chain of five operators over 10,000 items allocates five lists of up to 10,000 elements; a sequence allocates a handful of iterator objects. But the only honest way to choose for a hot path is a Microbenchmark, and in Compose code the bigger win is usually to avoid recomputing the chain on every recomposition with `remember` or by moving it to the ViewModel.

### Q10. What is the evaluation order in a lazy pipeline? Show an example.

In a lazy pipeline each element passes through all intermediate operations before the next element starts, and nothing runs until a terminal operation asks for results. In an eager pipeline each operation processes the whole collection first.

```kotlin
sequenceOf(1, 2, 3, 4)
    .filter { println("filter $it"); it % 2 == 0 }
    .map { println("map $it"); it * 10 }
    .take(1)
    .toList()
// filter 1, filter 2, map 2  -> stops: take(1) is satisfied
```

The same chain on a `List` prints all four filters, then two maps, then takes one. Java streams behave like the sequence. A common follow-up: stateful operations such as `sorted()` or `distinct()` must see every element before emitting, so they break the "stop early" benefit at that point in the chain.

### Q11. Why might raising compileSdk introduce a crash without any code change?

Because `compileSdk` decides which APIs the compiler resolves against. When a new `android.jar` adds a member method with the same signature as a Kotlin extension you were calling, member resolution wins and the bytecode now calls the platform method. The best-known case is `MutableList.removeFirst()` and `removeLast()`: with compileSdk 35, `java.util.List` has those members (from Java 21 sequenced collections), so the app crashes with `NoSuchMethodError` on devices below API 35.

The defence is process: treat a compileSdk bump as a change that needs a full lint run with `NewApi` as an error, test on a minSdk emulator, and prefer unambiguous calls (`removeAt(0)`). The same mechanism can change overload resolution for Java code too, but Kotlin extension-versus-member shadowing is the common trigger.

### Q12. When would a Kotlin-first team still care about Java features?

In four situations. Reading and maintaining legacy Java modules, where features like streams, `Optional` and records appear and must not be converted to Kotlin mechanically (for example `Optional<T>` should become `T?`, not `Optional` in Kotlin). Interop with Java libraries that expose records, sealed interfaces or `CompletableFuture`, which Kotlin must consume correctly. Using `java.*` APIs from Kotlin, especially `java.time`, which needs desugaring below API 26. And build configuration: language level, toolchain and desugaring settings apply to Kotlin modules too, because Kotlin compiles to the same bytecode and D8 desugars Kotlin's `invokedynamic` lambdas the same way.

### Q13. What is `@JvmRecord` and when would you use it?

`@JvmRecord` on a Kotlin `data class` makes the compiler emit a real Java record: the class extends `java.lang.Record`, gets record component metadata and accessor methods named after the components. It requires all properties to be `val`, the class cannot extend another class, and it needs a JVM target of 16 or higher and, on Android, compileSdk 34+.

Use it only when Java code or a Java library needs a record specifically, for example a Java API that pattern matches on records or a serialisation library that handles records specially. Inside pure Kotlin it adds nothing over a data class.

### Q14. How do you decide between `java.time`, `kotlinx-datetime` and the old `Date` and `Calendar`?

`Date`, `Calendar` and `SimpleDateFormat` are legacy: mutable, confusing (months from zero), and `SimpleDateFormat` is not thread-safe. They should not appear in new code.

For an Android-only app, `java.time` with core library desugaring is the standard: rich, immutable, thread-safe, and available down to minSdk 21 with desugaring. For a Kotlin Multiplatform module shared with iOS, `kotlinx-datetime` is the portable choice; it covers local dates and time zones, works with the standard library's `kotlin.time.Instant` (its own `Instant` moved there), and has `java.time` conversions on the JVM side. Either way, store and transmit `Instant` values (epoch or ISO-8601 UTC), and convert to local time only at the UI edge with the user's zone.

### Q15. A library you depend on was compiled with Java 21 and uses `List.getFirst()`. Your minSdk is 26. What happens and what do you do?

Compiling with Java 21 is not the problem: D8 handles the bytecode. The problem is the API: `List.getFirst()` comes from sequenced collections, which exist on Android only from API 35, and core library desugaring does not cover them. On devices below API 35 the call throws `NoSuchMethodError` when that code path runs. Lint usually checks your code, not prebuilt library bytecode, so this can slip through.

Options, best first: ask the library to target Android (compile against `android.jar` or run Android lint) or use its Android-specific artifact if one exists; pin to an older version; shade or patch it; or keep the code path unreachable on old devices. To catch this class of problem, run instrumented smoke tests on a minSdk emulator in CI, and watch Play vitals crash clusters by API level after releases.

### Q16. Explain what D8 does with default interface methods and why it matters for older devices.

ART supports default and static interface methods natively from API 24. For lower minSdk, D8 moves each default method body into a synthetic companion class (often named with a `$-CC` suffix) as a static method that takes the instance, adds forwarding methods to implementing classes, and rewrites static interface calls to the companion. The source code looks unchanged.

It matters in two cases. Library compatibility: an AAR ships ordinary class files, so its default methods are desugared by the app's build, for the app's minSdk. And stack traces and reflection: you may see `$-CC` classes in crashes, and reflection that looks for an interface method body will not find it where Java says it is. Recent Kotlin versions also emit JVM default methods for interface functions with bodies, and D8 desugars those in the same way.

### Q17. How would you plan moving a large Android codebase from Java 11 to Java 17 or 21 language level?

First the build: pin the JDK toolchain (17 or 21) for all modules in a convention plugin, set `targetCompatibility` and Kotlin `jvmTarget` together, and make sure AGP and D8 support the target (records need AGP 8.1+ and compileSdk 34+; Java 21 `switch` patterns need a recent AGP). Upgrade annotation processors and bytecode-manipulating plugins first, because they are what usually breaks on new class file versions.

Then roll out in steps: switch a few leaf modules, run the full test suite and a release build with R8, compare APK size and startup with Macrobenchmark, and check that lint `NewApi` results did not change. Then the rest of the modules. Finally adopt the new features in code reviews gradually; there is no need to rewrite existing code.

> [!SENIOR]
> I would frame it as a low-risk platform task with a clear payoff list, not a language upgrade for its own sake: newer toolchains are required by AGP anyway, Java 17 lets the Java modules use records and sealed types that map cleanly to Kotlin, and keeping the toolchain current avoids a forced, rushed upgrade when a tool drops old JDKs. The risks are build plugins and bytecode tooling, so they get upgraded and tested first, behind a single convention plugin change that can be reverted.

## Problem solving

### Problem 1: Diagnose a crash on old devices from a date library

An app with minSdk 23 integrates an internal analytics library (an AAR built by another team) that formats timestamps with `java.time.format.DateTimeFormatter`. Crash reports show `NoClassDefFoundError: java.time.format.DateTimeFormatter` only on Android 6 and 7. The app itself does not use `java.time`. Explain the cause and fix it properly.

#### Solution

`java.time` exists on Android from API 26. The library relies on core library desugaring, but desugaring of call sites happens when the **app** is dexed: the app must enable it for references inside its dependencies to be rewritten and for the backported library to be packaged. The app does not enable it, so the library's references still point at `java.time`, which is missing on API 23 to 25.

Fix in the app:

```kotlin
android {
    compileOptions {
        isCoreLibraryDesugaringEnabled = true
    }
}
dependencies {
    coreLibraryDesugaring(libs.desugar.jdk.libs)
}
```

Prevent it from recurring: the library module should also enable desugaring in its own build, so that its AAR metadata records the requirement and every consuming app fails `checkAarMetadata` at build time instead of crashing at run time. Add an instrumented smoke test on an API 23 emulator (Gradle Managed Devices make this cheap in CI) that exercises the analytics path. Trade-off: desugaring adds a small amount of shrunk code to the APK; the alternative (making the library avoid `java.time`) moves the cost onto the library team and usually means reintroducing `Calendar`.

### Problem 2: Port a Java Stream pipeline to idiomatic Kotlin

Convert this Java method to Kotlin, keep the behaviour, and say whether to use a list chain or a sequence.

```java
public Map<String, Long> spendByCategory(List<Transaction> txs, LocalDate since) {
    return txs.stream()
            .filter(t -> t.getStatus() == Status.SETTLED)
            .filter(t -> !t.getDate().isBefore(since))
            .collect(Collectors.groupingBy(
                    Transaction::getCategory,
                    TreeMap::new,
                    Collectors.summingLong(Transaction::getAmountMinor)));
}
```

#### Solution

```kotlin
fun spendByCategory(txs: List<Transaction>, since: LocalDate): Map<String, Long> =
    txs.asSequence()
        .filter { it.status == Status.SETTLED && !it.date.isBefore(since) }
        .groupingBy { it.category }
        .fold(0L) { total, tx -> total + tx.amountMinor }
        .toSortedMap()                    // TreeMap::new in the Java version: keys sorted
```

Notes on the choices:

- The two filters are merged because they are cheap and run on the same element; that is a readability choice, not a correctness one.
- `groupingBy {}.fold()` is Kotlin's equivalent of `Collectors.groupingBy` with a downstream collector, and it avoids building intermediate lists per group. `groupBy { }.mapValues { it.value.sumOf { ... } }` is also fine and easier to read, at the cost of materialising each group's list.
- `asSequence()` avoids allocating the filtered list. For a few hundred transactions a plain list chain is just as good; for tens of thousands it saves an allocation of the filtered list. Either is O(n) plus O(k log k) to sort k categories.
- The `TreeMap` matters: the Java version returned keys in sorted order, and callers may depend on it. `toSortedMap()` preserves that; a plain `Map` from `groupingBy` would be insertion-ordered (`LinkedHashMap`).
- `isBefore` comes from `java.time`, which on minSdk below 26 needs desugaring, exactly like the Java original.

### Problem 3: Set a toolchain policy for a 40-module project

A project has 40 modules. Some set `JavaVersion.VERSION_1_8`, some `VERSION_11`, a few `VERSION_17`; Kotlin `jvmTarget` is set inconsistently; developers build with whatever JDK they have; and CI uses JDK 17. You are asked to make it consistent and ready for Java 21 later.

#### Solution

Put the policy in one place, a convention plugin in `build-logic`, and apply it to every Android module:

```kotlin
// build-logic/convention/src/main/kotlin/JvmConventionPlugin.kt
import com.android.build.api.dsl.CommonExtension
import org.gradle.api.JavaVersion
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinAndroidProjectExtension

class JvmConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        val javaLevel = 17                       // one number to change later

        extensions.configure(CommonExtension::class.java) {
            compileOptions.sourceCompatibility = JavaVersion.toVersion(javaLevel)
            compileOptions.targetCompatibility = JavaVersion.toVersion(javaLevel)
        }
        extensions.configure(KotlinAndroidProjectExtension::class.java) {
            jvmToolchain(javaLevel)              // same JDK on every machine and in CI
            compilerOptions.jvmTarget.set(JvmTarget.fromTarget(javaLevel.toString()))
        }
    }
}
```

Then: configure Gradle's toolchain resolution (the Foojay resolver plugin in `settings.gradle.kts`) so a missing JDK is downloaded instead of falling back to whatever is installed, and remove every per-module `compileOptions` block in one mechanical change. Verify with a clean build, unit and instrumented tests, a release build with R8, an APK size diff and a startup benchmark.

For the later move to 21, the plan is: check AGP release notes for Java 21 support in D8, upgrade annotation processors and bytecode plugins, flip the one constant, and roll out. The trade-off of centralising is that a module with a genuine exception must opt out explicitly, which is what you want: exceptions become visible in review instead of hiding in 40 build files. Remember that this does not change minSdk or which APIs are callable; that stays a separate, product-driven decision.

## Recap

- Three independent settings: language level (syntax and bytecode), JDK toolchain (what runs the compilers) and API level (which `java.*` and `android.*` APIs exist).
- D8 and R8 desugar language features for every API level: lambdas, default methods, string concatenation, records, nest access, Java 21 `switch` patterns; `MethodHandle.invoke` still needs minSdk 26.
- Core library desugaring (`isCoreLibraryDesugaringEnabled` plus `desugar_jdk_libs`) backports sequential streams, most of `java.time`, `Optional`, `java.util.function` and newer collection methods; L8 shrinks the backport in release builds.
- Library classes come from the device's API level, even though ART updates through Mainline since Android 12; guard newer APIs with `SDK_INT` and `@RequiresApi`.
- Raising compileSdk can change resolution: Kotlin `removeFirst()` becomes the API 35 JDK method and crashes older devices; use `removeAt(0)`.
- `var`, switch expressions, text blocks and `instanceof` patterns are compile-time only; records need AGP 8.1+ and compileSdk 34+.
- No virtual threads on Android: ART lacks the runtime support; coroutines are the answer.
- Streams are lazy and single use, Kotlin list operators are eager, sequences are lazy and reusable; choose by data size and early termination, and measure hot paths.
- Keep `targetCompatibility`, `jvmTarget` and the toolchain in one convention plugin.
