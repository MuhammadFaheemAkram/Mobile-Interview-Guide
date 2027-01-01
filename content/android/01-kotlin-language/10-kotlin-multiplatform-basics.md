---
title: Kotlin Multiplatform Basics
summary: The KMP model (targets, source sets, expect/actual), what to share and what not to, how Kotlin runs on iOS, Swift interop through Objective-C export, SKIE, KMP-NativeCoroutines and Swift export, Compose Multiplatform, build and team trade-offs, and KMP vs Flutter vs React Native.
level: advanced
tags: [android, kotlin, kmp, multiplatform, ios, swift-export, ktor, sqldelight, room, compose-multiplatform]
checked: 2026-12-23
---

## Overview

Kotlin Multiplatform (KMP) lets you write Kotlin once and compile it for several targets: the JVM and Android, iOS and other Apple platforms through Kotlin/Native, desktop, and the web through JS and Wasm. Unlike Flutter or React Native, it does not prescribe a UI layer or a runtime that owns the screen. Each app stays a native app; you choose how much code to share, from a single validation module up to the whole UI with Compose Multiplatform.

KMP has been stable since Kotlin 1.9.20 (November 2023). Google announced official support for sharing business logic between Android and iOS at Google I/O 2024, and several Jetpack libraries now publish multiplatform artifacts (ViewModel and Lifecycle, Room, DataStore, Collection, Paging common APIs, SavedState). Compose Multiplatform for iOS became stable with version 1.8.0 in May 2025.

Senior Android interviews ask about KMP for three reasons:

1. **It is the default "share code with iOS" option for Kotlin teams**, so you should know how it works rather than only that it exists.
2. **It is an architecture decision**: what to share, how the iOS team consumes it, who owns it, what it costs in build time and hiring.
3. **It tests your understanding of boundaries**: coroutines and Flow crossing into Swift, exceptions crossing into Swift, memory management across a garbage collector and ARC.

## How it works under the hood

### Targets, source sets and the default hierarchy

A KMP module declares **targets** (`androidTarget` or the Android-KMP `android { }` block, `iosArm64`, `iosSimulatorArm64`, `jvm`, `wasmJs`) and organises code in **source sets**. `commonMain` holds code that compiles for every target; platform source sets hold code that can use platform APIs. Intermediate source sets (`appleMain`, `iosMain`, `nativeMain`) are shared by a group of targets.

Since Kotlin 1.9.20 the **default hierarchy template** creates the intermediate source sets for you based on the targets you declare:

```mermaid
flowchart TD
  C["commonMain: pure Kotlin, multiplatform libraries"] --> A["androidMain: Android SDK, Jetpack"]
  C --> J["jvmMain: desktop JVM"]
  C --> N["nativeMain"]
  N --> AP["appleMain: Foundation, platform.darwin"]
  AP --> I["iosMain: UIKit"]
  I --> I1["iosArm64Main: devices"]
  I --> I2["iosSimulatorArm64Main: simulators on Apple silicon"]
  C --> W["wasmJsMain: browser"]
```

Rules that matter in practice:

- Code in a source set can see its parents, never its children or siblings. `commonMain` cannot call `android.content.Context`.
- Dependencies follow the same tree: a dependency added to `commonMain` must be a multiplatform library that publishes variants for all your targets.
- Tests mirror the tree (`commonTest`, `iosTest`, `androidHostTest`), so most logic is tested once in `commonTest` and runs on every platform.

### `expect` and `actual`

`expect` declares an API in common code; each platform source set provides an `actual` implementation. The compiler checks that every target has exactly one matching `actual`.

| Form | Status | Typical use |
| --- | --- | --- |
| `expect fun` / `expect val` | Stable | A small platform capability: `platformName()`, an HTTP engine factory |
| `expect class` / `actual class` | **Beta**, needs `-Xexpect-actual-classes` | Wrapping a platform type; usually avoidable |
| `actual typealias` | Part of expect classes | Mapping an expected class onto an existing platform class |

The recommended style for anything bigger than a function is an ordinary **interface in common code with platform implementations provided through dependency injection**. Interfaces are testable with fakes, do not need the Beta feature, and let iOS provide an implementation written in Swift.

### How common code becomes an Android library and an iOS framework

```mermaid
flowchart LR
  CM["commonMain Kotlin"] --> MD["Metadata klib for IDE and common analysis"]
  CM --> JVM["Kotlin/JVM compiler"]
  AM["androidMain Kotlin"] --> JVM
  JVM --> BC["JVM bytecode"]
  BC --> AAR["Android library, then D8 and R8 in the app"]
  CM --> KN["Kotlin/Native compiler"]
  IM["iosMain Kotlin"] --> KN
  KN --> IR["Kotlin IR to LLVM IR"]
  IR --> BIN["Native machine code for arm64"]
  BIN --> FW["Framework or XCFramework with Objective-C header"]
  FW --> XC["Xcode app target"]
```

On Android, shared code is ordinary Kotlin/JVM: no bridge, no runtime, no overhead compared with writing it in the app module.

On iOS, Kotlin/Native compiles ahead of time through LLVM into machine code and links it, together with the Kotlin runtime and the parts of the standard library you use, into a framework. Points worth knowing:

- **Memory management.** Kotlin/Native has its own tracing garbage collector, not ARC. Since the "new memory manager" (default since Kotlin 1.7.20) objects can be shared freely between threads; the old freezing model is gone. Since Kotlin 2.4 the default collector marks concurrently with the app's threads, which shortens pauses.
- **Interaction with ARC.** Swift and Objective-C objects that cross into Kotlin are released only when the Kotlin GC runs, so a Swift `deinit` can happen later than a Swift developer expects. Long loops that create many interop objects may need `autoreleasepool`.
- **One runtime per framework.** Each Kotlin framework embeds its own runtime and its own copy of shared classes. Two separate Kotlin frameworks in one iOS app do not share types (a `User` from framework A is not a `User` from framework B) and duplicate the runtime. That is why teams export a single **umbrella framework** that re-exports all shared modules.
- **Minimum OS.** Kotlin 2.4 raised the default minimum iOS version for Kotlin/Native to 15.0.

### How Swift sees Kotlin: three generations of interop

| Approach | How it works | Status (December 2026) |
| --- | --- | --- |
| Objective-C export | Kotlin generates an Objective-C header; Swift imports it | Default, stable, works on any iOS version Kotlin supports |
| Objective-C export plus SKIE (Touchlab) | A compiler plugin that adds Swift wrappers: sealed classes as Swift enums, `Flow` as `AsyncSequence`, `suspend` as `async` with cancellation | Third-party, widely used; lags behind new Kotlin releases (its site listed 2.0.0 to 2.4.10 in December 2026) |
| Objective-C export plus KMP-NativeCoroutines | Annotate APIs with `@NativeCoroutines`; Swift helpers wrap them for async/await, Combine or RxSwift | Third-party; check supported Kotlin versions |
| Swift export | Kotlin generates Swift modules directly, without Objective-C | Alpha in Kotlin 2.4, **Beta in Kotlin 2.5**; needs iOS 18 or later deployment target |

What plain Objective-C export loses, and why the other tools exist:

| Kotlin feature | Through Objective-C export |
| --- | --- |
| `suspend fun` | Completion handler, plus an `async` variant that is still experimental; no cancellation propagation into Kotlin |
| `Flow<T>` | Just an interface with a `collect` method that takes a collector: unusable from Swift without a wrapper |
| Sealed class | A class hierarchy; Swift `switch` is not exhaustive and needs `default` |
| `enum class` | A Swift class with static properties, not a Swift enum |
| Generics | Only on classes; lost on interfaces and functions |
| Default arguments | Not available: Swift must pass every argument |
| `Int`, `Long` | `Int32`, `Int64`; nullable primitives become boxed `KotlinInt`, `KotlinLong` |
| Value classes | Not supported: exposed as the underlying type or `id` |
| Exceptions | Fatal unless declared with `@Throws` (Error Handling topic) |

Swift export addresses most of these: each Gradle module becomes a Swift module with Kotlin packages preserved inside it, nullable primitives stay primitive, overloads work, sealed hierarchies get a `sealedType()` helper for exhaustive `switch`, suspend functions become `async`, and flows become `AsyncSequence`. Its constraints today are the Beta status, an iOS 18 minimum deployment target, and that it cannot be linked into the same Xcode target as an Objective-C-exported framework (that would embed two Kotlin runtimes).

### What to share and what not to

```mermaid
flowchart TB
  subgraph SHARE["Good candidates for commonMain"]
    D["Domain models, business rules, validation, pricing"]
    N["Networking: Ktor client, kotlinx.serialization, auth token refresh"]
    P["Persistence: SQLDelight, Room KMP, DataStore"]
    S["State holders: ViewModels exposing StateFlow"]
    A["Analytics event definitions, feature flag evaluation"]
  end
  subgraph KEEP["Usually platform-specific"]
    U["UI when each platform needs its native look"]
    H["Hardware and OS: camera, Bluetooth, biometrics, background work"]
    PU["Push, payments, in-app purchase, deep links"]
    SDK["Vendor SDKs with no KMP version"]
  end
```

The heuristic: share code that is **platform-independent and expensive to keep consistent** (rules that must produce the same answer on both apps, such as fare calculation, validation, caching and sync logic), and keep code that is **platform-shaped** (UI idioms, OS integrations) native. Shared code that is mostly `expect`/`actual` wrappers around platform APIs gives you two implementations plus an abstraction, which is the worst of both.

### The multiplatform library ecosystem (2026)

| Concern | Common choices |
| --- | --- |
| HTTP | Ktor client with the OkHttp engine on Android and the Darwin engine on iOS |
| JSON | kotlinx.serialization |
| SQL database | SQLDelight (SQL first, generates Kotlin), Room KMP (Room 2.7 and later for Android, iOS and JVM; Room 3.0, stable since July 2026, is KMP-first and adds JS and Wasm) |
| Key-value storage | DataStore (KMP), multiplatform-settings |
| Date and time | `kotlin.time.Instant` and `Clock` (stable in the standard library since 2.3), kotlinx-datetime for calendar types |
| DI | Koin, kotlin-inject, Metro, or manual constructor injection |
| State holders | AndroidX `ViewModel` and `viewModelScope` in `commonMain` |
| UI (optional) | Compose Multiplatform |
| Testing | `kotlin.test`, `kotlinx-coroutines-test`, Turbine |

### Compose Multiplatform

Compose Multiplatform (JetBrains) takes the Compose runtime and UI toolkit to iOS, desktop and web. On iOS it renders with Skia into a Metal-backed view hosted in a `UIViewController`, so screens look the same on both platforms unless you adapt them. Interop works both ways: `UIKitView` embeds native views in Compose, and a Compose screen can sit inside a SwiftUI or UIKit app.

Status in 2026: iOS stable since 1.8.0, desktop stable, web in Beta since 2025 (check the current status), with the 1.10 to 1.13 releases adding Navigation 3 support on non-Android targets, native iOS text input (opt-in) and concurrent rendering by default on iOS. Its trade-off is the same as Flutter's: one UI codebase versus platform-native look, accessibility behaviour and access to the newest platform UI APIs on day one.

### Build and team costs

- **Build time.** Kotlin/Native compilation and linking are slower than JVM compilation, and building for iOS needs macOS (local machines and CI runners).
- **Toolchain coupling.** Each Kotlin release supports specific Xcode versions; a new Xcode can block iOS builds until Kotlin catches up.
- **Debugging and crashes.** Debugging Kotlin from Xcode needs a plugin (for example Touchlab's xcode-kotlin); crash reports need dSYMs and Kotlin-aware symbolication for readable stack traces.
- **Binary size.** The iOS app ships the Kotlin runtime plus the shared code compiled to machine code. Measure the increase for your app before committing.
- **People.** iOS engineers must read and review Kotlin, the shared API must be designed for Swift callers, and someone must own the shared module. KMP fails most often for organisational reasons, not technical ones.

### AGP 9 and the Android-KMP library plugin

With AGP 9, the KMP Gradle plugin no longer works with `com.android.library` or `com.android.application`. Shared modules use the Android-KMP library plugin (`com.android.kotlin.multiplatform.library`), configured inside the `kotlin { android { } }` block, and the Android app entry point lives in its own module. Test source sets become `androidHostTest` and `androidDeviceTest`, and both are off until you enable them.

## Code examples

### A shared module build file

```kotlin
// shared/build.gradle.kts
plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)   // com.android.kotlin.multiplatform.library
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    android {
        namespace = "com.example.shared"
        compileSdk = 37
        minSdk = 26
        withHostTestBuilder {}      // off by default: without it, commonTest never runs for Android
    }

    // iOS devices and Apple silicon simulators.
    listOf(iosArm64(), iosSimulatorArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "Shared"     // import Shared in Swift
            isStatic = true         // static framework: simpler linking, one copy in the app
            export(project(":core:model"))  // re-export so Swift sees these types from this one framework
        }
    }

    sourceSets {
        commonMain.dependencies {
            api(project(":core:model"))
            implementation(libs.kotlinx.coroutines.core)
            implementation(libs.kotlinx.serialization.json)
            implementation(libs.ktor.client.core)
            implementation(libs.ktor.client.content.negotiation)
            implementation(libs.ktor.serialization.kotlinx.json)
            implementation(libs.androidx.lifecycle.viewmodel)       // multiplatform ViewModel
        }
        androidMain.dependencies {
            implementation(libs.ktor.client.okhttp)
        }
        iosMain.dependencies {
            implementation(libs.ktor.client.darwin)
        }
        commonTest.dependencies {
            implementation(libs.kotlin.test)
            implementation(libs.kotlinx.coroutines.test)
        }
    }
}
```

### `expect`/`actual` for a small capability, interfaces for bigger ones

```kotlin
// commonMain
import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.json.Json

// A function-sized platform difference: expect/actual is fine.
expect fun platformHttpEngine(): HttpClientEngine

fun createHttpClient(engine: HttpClientEngine = platformHttpEngine()): HttpClient =
    HttpClient(engine) {
        expectSuccess = true        // non-2xx throws ResponseException instead of being parsed as data
        install(ContentNegotiation) {
            json(Json { ignoreUnknownKeys = true })
        }
    }

// A capability with state and several methods: an interface, injected per platform.
interface SecureTokenStore {
    suspend fun read(): String?
    suspend fun write(token: String)
    suspend fun clear()
}
```

```kotlin
// androidMain
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.okhttp.OkHttp

actual fun platformHttpEngine(): HttpClientEngine = OkHttp.create()
```

```kotlin
// iosMain
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.darwin.Darwin

actual fun platformHttpEngine(): HttpClientEngine = Darwin.create()
```

On iOS, `SecureTokenStore` can even be implemented in Swift on top of the Keychain and passed into the shared DI graph at startup, because a Kotlin interface is exported as a Swift protocol.

### A shared repository and ViewModel

```kotlin
// commonMain
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.ResponseException
import io.ktor.client.request.get
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.io.IOException
import kotlinx.serialization.Serializable
import kotlin.coroutines.cancellation.CancellationException

@Serializable
data class ProductDto(val id: String, val name: String, val priceCents: Long)

data class Product(val id: String, val name: String, val price: String)

class ProductRepository(private val client: HttpClient, private val baseUrl: String) {
    suspend fun products(): List<Product> =
        client.get("$baseUrl/products").body<List<ProductDto>>().map { it.toDomain() }
}

// Shared business rule: one implementation, identical results on both apps.
fun ProductDto.toDomain(): Product =
    Product(id, name, price = "${priceCents / 100}.${(priceCents % 100).toString().padStart(2, '0')}")

sealed interface CatalogState {
    data object Loading : CatalogState
    data class Ready(val products: List<Product>) : CatalogState
    data class Error(val message: String) : CatalogState
}

class CatalogViewModel(private val repository: ProductRepository) : ViewModel() {
    private val _state = MutableStateFlow<CatalogState>(CatalogState.Loading)
    val state: StateFlow<CatalogState> = _state.asStateFlow()

    init { refresh() }

    fun refresh() {
        viewModelScope.launch {
            _state.update { CatalogState.Loading }
            _state.value = try {
                CatalogState.Ready(repository.products())
            } catch (e: CancellationException) {
                throw e
            } catch (e: IOException) {
                CatalogState.Error("Check your connection")
            } catch (e: ResponseException) {   // 4xx or 5xx, needs expectSuccess = true
                CatalogState.Error("Something went wrong, try again")
            }
        }
    }
}
```

Android consumes this like any ViewModel (`collectAsStateWithLifecycle()` in Compose). iOS needs two things: a way to observe `state` and a way to tie the ViewModel's lifetime to a SwiftUI view. With SKIE or Swift export, `StateFlow` arrives as an `AsyncSequence`:

```swift
@MainActor
final class CatalogModel: ObservableObject {
    @Published private(set) var state: CatalogState = CatalogStateLoading.shared
    private let viewModel: CatalogViewModel

    init(viewModel: CatalogViewModel) { self.viewModel = viewModel }

    func observe() async {
        for await newState in viewModel.state {   // AsyncSequence via SKIE or Swift export
            state = newState
        }
    }

    isolated deinit { viewModel.clear() }   // cancel viewModelScope when the screen goes away (helper exposed from Kotlin)
}
```

The exact Swift spelling of sealed subtypes and of clearing the ViewModel depends on the interop tool. The principle does not: the iOS side must own the lifetime and cancel the scope, because no `ViewModelStoreOwner` does it for you there unless you build one.

### Exposing a Flow without third-party tools

When you cannot add SKIE or move to Swift export, a small wrapper turns a `Flow` into a callback API with explicit cancellation that Objective-C export can represent:

```kotlin
// commonMain
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach

fun interface Cancellable {
    fun cancel()
}

class FlowWrapper<T : Any>(private val flow: Flow<T>) {
    /** Collects on the main thread and returns a handle Swift must keep and cancel. */
    fun watch(onEach: (T) -> Unit): Cancellable {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        flow.onEach(onEach).launchIn(scope)
        return Cancellable { scope.cancel() }
    }
}

// In the ViewModel, expose a wrapped version for iOS only.
val CatalogViewModel.stateForIos: FlowWrapper<CatalogState>
    get() = FlowWrapper(state)
```

Generics survive Objective-C export here because `FlowWrapper` is a class, and the `T : Any` bound makes Swift see non-optional values. `Dispatchers.Main` on iOS is the main dispatch queue, so Swift receives values on the main thread and can update UI directly.

### Testing shared code once

```kotlin
// commonTest: runs on the JVM, on the Android host, and on the iOS simulator
import kotlin.test.Test
import kotlin.test.assertEquals

class PriceFormattingTest {
    @Test
    fun formatsCentsWithTwoDecimals() {
        val product = ProductDto(id = "1", name = "Tea", priceCents = 1205).toDomain()
        assertEquals("12.05", product.price)
    }

    @Test
    fun padsSingleDigitCents() {
        val product = ProductDto(id = "2", name = "Gum", priceCents = 307).toDomain()
        assertEquals("3.07", product.price)
    }
}
```

Running the same test on every target catches platform differences (number formatting, string handling, time zones) that a JVM-only test would miss.

## Pitfalls and interview traps

> [!TRAP]
> **"KMP is a cross-platform UI framework like Flutter."** KMP is a compiler and tooling model for sharing Kotlin code; UI stays native unless you also adopt Compose Multiplatform. That flexibility is its main selling point to native teams: you can share one module and stop there.

> [!TRAP]
> **"On iOS the Kotlin code runs in a VM."** Kotlin/Native compiles ahead of time to machine code through LLVM. There is no JVM and no interpreter; there is a runtime with a garbage collector linked into the framework.

> [!TRAP]
> **Shipping two Kotlin frameworks to the same iOS app.** Each embeds its own runtime and its own copies of shared classes, so types do not match across them and the binary grows. Export one umbrella framework that re-exports the modules Swift needs.

> [!TRAP]
> **Assuming Swift gets idiomatic `async`, enums and `AsyncSequence` for free.** Plain Objective-C export gives completion handlers, class hierarchies and an unusable `Flow`. You need SKIE, KMP-NativeCoroutines, hand-written wrappers, or Swift export (Beta in Kotlin 2.5, iOS 18 minimum).

> [!TRAP]
> **Reaching for `expect class` for everything.** Expected classes are still Beta and hard to fake in tests. Use `expect fun` for tiny differences and interfaces with injected platform implementations for real capabilities.

> [!WARNING]
> **Undeclared exceptions crash the iOS app.** An exception thrown from Kotlin into Swift that is not listed in `@Throws` terminates the process, even though the same code path is handled gracefully on Android. Prefer sealed results in the shared public API.

> [!WARNING]
> **Leaking coroutine scopes on iOS.** A shared ViewModel's scope is cancelled on Android by the ViewModel store; on iOS nothing does it unless your Swift wrapper calls a clear or cancel function when the screen goes away. Collections started from Swift must be cancelled the same way.

## Interview questions

### Q1. What is Kotlin Multiplatform and how is it different from Flutter or React Native?

KMP is a way to compile the same Kotlin code for several platforms (Android and the JVM, iOS and other Apple platforms through Kotlin/Native, desktop, web), with platform-specific code where needed. It is a compiler and Gradle model, not a UI framework.

The differences:

| | KMP | Flutter | React Native |
| --- | --- | --- | --- |
| Language | Kotlin | Dart | TypeScript or JavaScript |
| What is shared | Anything from one module to everything; UI optional (Compose Multiplatform) | Usually the whole app including UI | Usually the whole app including UI |
| UI | Native per platform, or Compose Multiplatform | Own rendering engine | Native views driven from JS (new architecture with Fabric and JSI) |
| iOS execution | AOT-compiled machine code | AOT-compiled machine code | JS engine (Hermes) plus native views |
| Adoption path in an existing native app | Incremental, one module at a time | Add-to-app possible, usually bigger step | Brownfield possible, usually bigger step |
| Best fit | Teams with native Android and iOS skills who want shared logic | One team building both apps with one UI | Teams with strong web and React skills |

The one-line version: Flutter and React Native replace the native app; KMP lives inside it.

### Q2. Explain source sets and the default hierarchy template.

A source set is a group of Kotlin files with its own dependencies, compiled for a set of targets. `commonMain` compiles for all targets and may only use multiplatform code. Platform source sets (`androidMain`, `iosArm64Main`) compile for one target and may use that platform's APIs. Intermediate source sets (`iosMain`, `appleMain`, `nativeMain`) are shared by several targets, so iOS device and simulator code is written once.

Since Kotlin 1.9.20, the default hierarchy template creates these intermediate source sets automatically from the targets you declare, so you no longer wire `dependsOn` edges by hand. Visibility goes one way: children see parents, never the reverse. Tests mirror the structure, which is why most tests live in `commonTest` and run on every target.

### Q3. When do you use `expect`/`actual` and when an interface?

`expect`/`actual` is a compile-time mechanism: common code declares a signature and each target supplies an implementation, checked by the compiler. It is ideal for small, stateless platform differences: a factory for an HTTP engine, a platform name, a UUID or time source if the standard library does not cover it.

For anything with state or several operations (secure storage, location, analytics, a payment SDK), I use an interface in `commonMain` and provide implementations per platform through DI. Reasons: interfaces can be faked in `commonTest`, iOS can implement them in Swift, they do not need `expect class` (still Beta behind `-Xexpect-actual-classes`), and they keep the dependency visible in constructors.

> [!SENIOR]
> A senior answer also says when to stop: if a "shared" module is mostly interfaces wrapping platform APIs with thin logic in between, it probably should not be shared. Share where the logic is, not where the platform is.

### Q4. How does Kotlin code run on iOS?

Kotlin/Native compiles the Kotlin IR to LLVM IR and then to native arm64 machine code, ahead of time. The result is linked, with the Kotlin/Native runtime and the used parts of the standard library, into a framework (static or dynamic, or an XCFramework containing device and simulator slices). The framework has a generated Objective-C header, which Swift imports. With Swift export, a Swift module is generated instead.

At runtime there is no VM. The runtime provides memory management (a tracing GC, concurrent marking by default since Kotlin 2.4), threads and the coroutine machinery. Since the new memory manager (default since 1.7.20) objects can be shared across threads freely, as on the JVM. `Dispatchers.Main` on iOS is the main dispatch queue.

### Q5. What would you share first in an existing pair of native apps?

I would start with a module that is high-value, low-risk and has no UI:

- **Business rules that must match on both platforms**: pricing, fare or fee calculation, validation, eligibility, formatting of money and units. Divergence here is a real bug class, and the code is pure Kotlin.
- **Data layer**: API models, the Ktor client, serialization, caching, token refresh. Duplicated networking code drifts quietly.
- **Analytics event definitions**: one source of truth for event names and parameters.

I would not start with UI, platform integrations, or a module that both teams change every day, because the first project should prove the integration (build, framework distribution, Swift API ergonomics, CI) without blocking feature work. Success criteria: iOS engineers are happy calling it, builds stay acceptable, and one class of cross-platform bug disappears.

### Q6. How do Kotlin coroutines and Flow look from Swift, and what are the options to improve it?

With plain Objective-C export, a `suspend fun` becomes a method with a completion handler (and an experimental `async` variant), and cancellation from Swift does not propagate into the coroutine. A `Flow` is exported as an interface whose `collect` takes a `FlowCollector`, which is impractical to use from Swift.

Options:

1. **SKIE** (Touchlab): a compiler plugin that generates Swift wrappers so suspend functions are `async` with two-way cancellation and `Flow` and `StateFlow` are `AsyncSequence`s. Also turns sealed classes and enums into Swift enums.
2. **KMP-NativeCoroutines**: annotate Kotlin APIs, then use its Swift libraries to consume them with async/await, Combine or RxSwift.
3. **Hand-written wrappers**: a `watch(onEach): Cancellable` style API. No dependency, more boilerplate.
4. **Swift export**: official, generates Swift directly; suspend to `async`, Flow to `AsyncSequence`. Beta in Kotlin 2.5 and needs an iOS 18 minimum deployment target.

Third-party plugins must support your exact Kotlin version, so they constrain upgrades. For a new project with iOS 18 as the minimum, I would evaluate Swift export first; for an existing app, SKIE is the pragmatic choice today, as long as it supports the Kotlin version you need.

### Q7. What are the main limitations of Objective-C export?

- Generics survive only on classes, not on interfaces or functions.
- Sealed classes become class hierarchies, so Swift `switch` is not exhaustive.
- Enums become classes with static members, not Swift enums.
- Default arguments are not available: Swift passes every parameter.
- `Int` is `Int32`, `Long` is `Int64`, and nullable primitives become boxed `KotlinInt` objects.
- Value classes are not supported.
- Name clashes get mangled names with underscores.
- Exceptions are fatal unless declared with `@Throws`.
- Every exported module is prefixed and flattened into one Objective-C namespace.

Each of these shapes how you design the shared public API: small, Swift-friendly, data classes with explicit parameters, sealed results, and as few generics at the boundary as possible.

### Q8. How do you handle networking and persistence in shared code?

Networking: Ktor client in `commonMain` with platform engines (OkHttp on Android, Darwin on iOS), kotlinx.serialization for JSON, and plugins for content negotiation, logging, auth with token refresh, and retries. The engine is selected per platform with a tiny `expect fun` or through DI, so platform proxies and certificate handling work natively.

Persistence, by need:

- **SQLDelight**: you write SQL, it generates typed Kotlin APIs and Flow queries. Mature on KMP, SQL-first, good for teams comfortable with SQL.
- **Room KMP**: Room 2.7 and later support Android, iOS and JVM with a bundled SQLite driver. Room 3.0 (`androidx.room3`, stable since July 2026) is KMP-first, coroutine-only, requires KSP and adds JS and Wasm. Natural for Android teams already on Room.
- **DataStore**: key-value and typed preferences, multiplatform.

For an Android-led team migrating an existing Room database, Room KMP is the lower-friction route; for a greenfield shared module with SQL-literate engineers on both sides, SQLDelight is equally good.

### Q9. Can you share ViewModels, and what is different on iOS?

Yes. AndroidX `ViewModel`, `viewModelScope` and `SavedStateHandle` publish multiplatform artifacts, so a ViewModel in `commonMain` can expose `StateFlow` and handle events for both platforms.

The difference is lifetime. On Android a `ViewModelStoreOwner` (Activity, Fragment, navigation entry) clears the ViewModel and cancels `viewModelScope`. On iOS nothing does that automatically: the Swift side must own the ViewModel (for example in an `ObservableObject` held by the SwiftUI view or by a navigation coordinator) and call a clear function when the screen is dismissed. Observation from Swift needs one of the Flow strategies above.

> [!SENIOR]
> Sharing ViewModels is where KMP projects either shine or fight. It works best when both apps agree on screen state shapes, which needs product and design alignment, not just code. If the iOS team wants different screen structure, share the use cases and repositories and keep presentation per platform.

### Q10. What is Compose Multiplatform and when would you use it?

Compose Multiplatform is JetBrains' port of the Compose runtime and UI toolkit to iOS, desktop and web. On iOS it draws with Skia into a Metal-backed view inside a `UIViewController`, and interoperates with UIKit and SwiftUI in both directions. iOS support has been stable since 1.8.0 (May 2025).

I would use it when one team builds both apps and wants a single UI codebase (an internal tool, a startup MVP, a design-system-driven product that looks the same everywhere), or for specific shared screens such as onboarding inside otherwise native apps. I would be more careful when the product depends on platform-native feel, the newest iOS UI features on release day, or deep accessibility parity, because a non-native renderer has to emulate those. It is the same trade-off as Flutter, but with the option of mixing it into native screens one at a time.

### Q11. How do iOS engineers consume the shared code?

Options, from simplest to most decoupled:

| Integration | How | Trade-off |
| --- | --- | --- |
| Direct integration | An Xcode build phase runs the Gradle `embedAndSignAppleFrameworkForXcode` task; one repository | Simple, always in sync; iOS builds need the JDK and Gradle |
| CocoaPods plugin | Gradle generates a podspec | Familiar to older iOS setups; CocoaPods is in decline |
| Prebuilt XCFramework through Swift Package Manager | CI builds a versioned XCFramework and publishes a Swift package | iOS builds need no Kotlin toolchain; versioning and release overhead |
| Swift export to SwiftPM | Kotlin 2.5 can generate SwiftPM packages from Swift export | Newest path; Beta |

In a monorepo with one team, direct integration is the least friction. With separate repositories or an iOS team that should not install a JDK, a versioned XCFramework via SPM is cleaner, at the cost of a release process for the shared module.

### Q12. How does memory management work across Kotlin and Swift?

Swift uses ARC (reference counting); Kotlin/Native uses a tracing GC. When a Swift object is passed into Kotlin, Kotlin holds a reference that is released only when the Kotlin GC decides the Kotlin side is unreachable. So a Swift `deinit` can run later than the Swift developer expects, and objects created in tight interop loops can pile up until a collection or the end of an `autoreleasepool`.

Practical consequences: do not rely on deterministic `deinit` timing for objects that crossed into Kotlin; release scarce resources (sockets, file handles, camera sessions) with explicit `close` or `cancel` calls; watch Swift closures passed to Kotlin that capture `self`, which can keep view controllers alive; and monitor memory with Instruments on iOS just as you would on Android with the profiler.

### Q13. What does KMP cost in build and tooling terms?

- Kotlin/Native compile and link steps are slower than JVM builds; incremental builds help, but release iOS builds take noticeably longer.
- iOS targets build only on macOS, so CI needs Mac runners for every pipeline that touches shared code.
- Each Kotlin version supports specific Xcode versions; upgrading Xcode can be blocked on a Kotlin release, and vice versa.
- Third-party compiler plugins (SKIE) and KSP must support the Kotlin version you upgrade to.
- Debugging Kotlin from Xcode and symbolicating Kotlin frames in iOS crash reports need extra tooling.
- The iOS binary includes the Kotlin runtime; measure the size increase.

None of these are blockers, but they belong in the decision. I would put a number on CI cost and build time in the proposal rather than discovering them later.

### Q14. How do you test shared code?

Most tests go in `commonTest` using `kotlin.test` assertions, `kotlinx-coroutines-test` (`runTest`, `StandardTestDispatcher`) and Turbine for flows. They run on every target: the JVM or Android host quickly during development, the iOS simulator in CI. Running on iOS matters because Kotlin/Native differs in details such as number formatting, string functions backed by platform APIs and threading.

Platform implementations get their own tests in `androidHostTest`, `androidDeviceTest` or `iosTest`. Swift-facing ergonomics deserve a few tests written in Swift (an XCTest target calling the framework), because a Kotlin API can compile and test perfectly yet be awkward or unsafe from Swift.

### Q15. What changed for KMP with AGP 9?

AGP 9's built-in Kotlin made the KMP Gradle plugin incompatible with `com.android.library` and `com.android.application`. Shared modules must use the Android-KMP library plugin (`com.android.kotlin.multiplatform.library`), configured in a `kotlin { android { } }` block with `namespace`, `compileSdk` and `minSdk`. If an app's Android entry point lived in the shared module (common in older templates), it has to move into a separate Android app module. Android test source sets become `androidHostTest` and `androidDeviceTest`, enabled with `withHostTestBuilder` and `withDeviceTestBuilder`.

A temporary property re-enables the legacy APIs, but they are scheduled for removal in AGP 10, so the migration should be planned, not postponed.

### Q16. How should the shared module's public API be designed for Swift?

- **Small surface**: expose use cases, repositories or ViewModels, not every internal class. Mark the rest `internal`.
- **Sealed results instead of exceptions**, so Swift never sees an undeclared Kotlin exception.
- **No default arguments** on functions Swift calls (or provide overloads), since Objective-C export drops them.
- **Avoid generics on interfaces and functions** at the boundary; use concrete types or generic classes.
- **Explicit `@ObjCName`** where generated names are ugly.
- **Main-thread contract**: document which callbacks arrive on the main thread, and use `Dispatchers.Main` for them.
- **Lifetime methods**: every object that starts work exposes `cancel` or `clear`.

> [!SENIOR]
> Treat the shared module like a library with a customer: the iOS team. Run API reviews with an iOS engineer, keep a sample Swift app or XCTest suite that exercises the API, and version it if it is distributed as a binary. That process is what makes KMP adoptions last.

### Q17. KMP, Flutter or React Native for a company with separate native Android and iOS teams?

For that organisation, KMP is usually the best fit, because it preserves what the teams are good at. Android engineers already write Kotlin; iOS engineers keep SwiftUI and the native platform; the shared layer grows one module at a time with no big-bang rewrite. Flutter or React Native would mean a new language and UI paradigm for at least one team, a rewrite or a long add-to-app period, and a reduced need for platform specialists, which is a people decision as much as a technical one.

Where the others win: a single small team building a new product on both platforms quickly (Flutter is very productive), a company with strong React and web skills that wants to share code with the website (React Native), or an app whose UI must be identical everywhere.

> [!SENIOR]
> A lead-level answer frames it as reversible versus irreversible decisions. Sharing one KMP module is cheap to undo; rewriting the app in a cross-platform UI framework is not. Start with the reversible option, measure (bug parity, delivery speed, build cost, team satisfaction), and expand only if the numbers support it.

### Q18. You are asked to introduce KMP into two mature native apps. How do you plan it?

1. **Pick a pilot** with clear value and no UI: say, the pricing and validation rules that have caused parity bugs. Define success: same results on both apps, no build-time regression above an agreed budget, positive iOS developer feedback.
2. **Set up the plumbing once**: a shared module with the Android-KMP plugin, iOS framework export (an umbrella framework), CI on macOS, a chosen integration (direct, or XCFramework via SPM), crash symbolication, and the Swift interop tool (SKIE now, Swift export when the iOS minimum allows).
3. **Co-own the module**: an Android and an iOS engineer pair on the API, with reviews from both teams. Document conventions (sealed results, no exceptions across the boundary, threading).
4. **Ship behind a flag** on both apps, compare results against the old implementations in production (shadow mode if the logic is critical), then delete the duplicated code.
5. **Review after one or two releases** and decide the next candidate (networking and caching are common next steps), or stop if the costs outweigh the benefits.

## Problem solving

### Problem 1: Structure a KMP codebase for a growing app

An app has features Catalog, Cart and Profile. Both Android and iOS should share domain logic, networking and persistence for all three, while UI stays native. Propose a module structure and explain how iOS consumes it.

#### Solution

```text
:androidApp                       Android application, Compose UI, depends on :shared:* modules
iosApp/ (Xcode project)           SwiftUI, imports the Shared framework
:shared:umbrella                  KMP module that only builds the iOS framework and re-exports the others
:shared:core:model                Pure Kotlin models shared by all features
:shared:core:network              Ktor client, auth, serialization, platform engines
:shared:core:database             SQLDelight or Room KMP schema and drivers
:shared:feature:catalog           Repository, use cases, CatalogViewModel
:shared:feature:cart              Repository, use cases, CartViewModel
:shared:feature:profile           Repository, use cases, ProfileViewModel
```

Key decisions:

- **Feature modules are plain KMP libraries**, depended on directly by `:androidApp`. Android gets normal Gradle modularisation and incremental builds.
- **Only `:shared:umbrella` produces the iOS framework.** It depends on every module iOS needs and uses `export(...)` for the types Swift must see. One framework means one Kotlin runtime and one set of types in the iOS app.
- **Dependency direction**: features depend on core modules, never on each other; cross-feature navigation stays in the apps.
- **Interop surface**: each feature exposes a small API (ViewModel plus models). Internal classes are `internal`, which also shrinks the Objective-C header.
- **DI**: a shared graph created at startup by each app, with platform pieces (token store, analytics sink) supplied by the app, on iOS possibly implemented in Swift.

The main trade-off: every change to any shared module rebuilds the umbrella framework for iOS, so iOS build times grow with the shared code. Keep the umbrella thin and consider distributing a prebuilt XCFramework if iOS engineers rarely change Kotlin.

### Problem 2: A shared function crashes only on iOS

This shared function works on Android but crashes the iOS app with "Uncaught Kotlin exception" when the network is down. Explain why and fix it.

```kotlin
class SessionService(private val client: HttpClient) {
    suspend fun refreshToken(refreshToken: String): String =
        client.post("/auth/refresh") { setBody(refreshToken) }.body<TokenDto>().accessToken
}
```

#### Solution

On Android, the caller wraps the call in `try`/`catch (e: IOException)` and shows an offline message. On iOS, the exception reaches Swift. Objective-C export only propagates exceptions declared with `@Throws`; for a suspend function without `@Throws`, only `CancellationException` becomes an `NSError`. Any other exception, here a network `IOException`, is treated as unhandled and terminates the process. Swift never had a chance to catch it.

Two fixes, in order of preference:

```kotlin
// 1. Make failure part of the return type: Swift sees an ordinary sealed result.
sealed interface RefreshResult {
    data class Success(val accessToken: String) : RefreshResult
    data object Offline : RefreshResult
    data object Rejected : RefreshResult      // the refresh token is no longer valid: log out
    data object Unavailable : RefreshResult   // server trouble: keep the session, try later
}

class SessionService(private val client: HttpClient) {
    suspend fun refreshToken(refreshToken: String): RefreshResult =
        try {
            val dto = client.post("/auth/refresh") { setBody(refreshToken) }.body<TokenDto>()
            RefreshResult.Success(dto.accessToken)
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            RefreshResult.Offline
        } catch (e: ResponseException) {           // any non-2xx, with expectSuccess = true
            when (e.response.status) {
                HttpStatusCode.BadRequest, HttpStatusCode.Unauthorized -> RefreshResult.Rejected
                else -> RefreshResult.Unavailable  // 5xx, 429...: not a reason to log out
            }
        } catch (e: ContentConvertException) {     // the body was not the JSON we expect
            RefreshResult.Unavailable
        }
}

// 2. If exceptions must cross, declare them. Swift sees `async throws`.
class LegacySessionService(private val client: HttpClient) {
    @Throws(
        IOException::class,
        ResponseException::class,
        ContentConvertException::class,
        CancellationException::class,
    )
    suspend fun refreshToken(refreshToken: String): String =
        client.post("/auth/refresh") { setBody(refreshToken) }.body<TokenDto>().accessToken
}
```

The first is better API design for Swift and for Kotlin callers alike. Either way, add an iOS test (in `iosTest`, or an XCTest calling the framework) that simulates a network failure, because this class of bug cannot be caught by Android tests.

### Problem 3: Expose a ticking `StateFlow` safely to Swift without SKIE

A shared `TimerViewModel` exposes `val remainingSeconds: StateFlow<Int>`. The iOS team uses plain Objective-C export and needs to observe it from a SwiftUI view, stop observing when the view disappears, and never update the UI off the main thread. Write the Kotlin side.

#### Solution

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch

fun interface Cancellable { fun cancel() }

class TimerViewModel(private val start: Int) {
    // Owned scope: iOS has no ViewModelStore, so the owner must call clear().
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var ticking: Job? = null

    private val _remaining = MutableStateFlow(start)
    val remainingSeconds: StateFlow<Int> = _remaining.asStateFlow()

    fun startTimer() {
        if (ticking?.isActive == true) return
        ticking = scope.launch {
            while (_remaining.value > 0) {
                delay(1_000)
                _remaining.value -= 1
            }
        }
    }

    /** Swift-friendly observation: callback on the main thread, explicit cancellation handle. */
    fun observeRemaining(onChange: (Int) -> Unit): Cancellable {
        val job = remainingSeconds
            .onEach { onChange(it) }       // StateFlow emits the current value first
            .launchIn(scope)               // scope uses Dispatchers.Main: main queue on iOS
        return Cancellable { job.cancel() }
    }

    fun clear() = scope.cancel()
}
```

On the Swift side, the view model wrapper calls `observeRemaining` in `onAppear` (or a `.task`), stores the returned handle, calls `cancel()` in `onDisappear`, and calls `clear()` when the owning screen is torn down. Because primitives inside a Kotlin function type are boxed in Objective-C export, the Swift closure for `(Int) -> Unit` receives a `KotlinInt` (read `.int32Value`), not an `Int32`.

Design points: the collection and the ticking share one scope tied to an explicit `clear()`, so nothing outlives the screen; `Dispatchers.Main` guarantees main-thread delivery on iOS; the API uses no generics on functions and no default arguments, so it exports cleanly through Objective-C. With SKIE or Swift export, `remainingSeconds` could be consumed directly as an `AsyncSequence`, and this wrapper would become unnecessary.

## Recap

- KMP compiles Kotlin for Android, iOS (Kotlin/Native, AOT through LLVM), desktop and web; it shares code, not necessarily UI. Stable since Kotlin 1.9.20, officially supported by Google for business logic.
- Source sets form a tree (`commonMain` to `iosMain` to `iosArm64Main`) created by the default hierarchy template; children see parents only.
- Use `expect fun` for tiny platform differences and interfaces with DI for real capabilities; `expect class` is still Beta.
- On iOS the Kotlin runtime and GC are linked into the framework; export one umbrella framework so types and the runtime are not duplicated. Kotlin 2.4 defaults to iOS 15 minimum and concurrent GC marking.
- Objective-C export loses generics on interfaces, exhaustive sealed types, default arguments and usable Flows; SKIE and KMP-NativeCoroutines fill the gap (check their Kotlin version support); Swift export is Beta in Kotlin 2.5 and needs iOS 18.
- Undeclared exceptions crash iOS: return sealed results from the shared API or use `@Throws`.
- Share business rules, networking (Ktor), persistence (SQLDelight, Room KMP, Room 3.0, DataStore) and often ViewModels; keep platform-shaped code native. On iOS, the Swift side owns ViewModel lifetime.
- Costs: Kotlin/Native build time, macOS CI, Xcode and plugin version coupling, debugging and symbolication, binary size, and cross-team ownership.
- AGP 9 requires the Android-KMP library plugin (`com.android.kotlin.multiplatform.library`) for shared modules.
- For an organisation with native Android and iOS teams, KMP is the incremental, reversible choice; Flutter and React Native trade native UI for one codebase.
