---
title: Dagger & Hilt
summary: The Dagger graph (components, modules, @Provides and @Binds, scopes, subcomponents, qualifiers, multibindings, assisted injection) and what it generates, then Hilt's components and hierarchy, entry points, ViewModels and workers, custom components, testing, KSP, build cost and the errors you will meet.
level: advanced
tags: [android, kotlin, dependency-injection, dagger, hilt, ksp, scopes, multibindings, testing]
checked: 2026-12-23
---

## Overview

The product screen says "Added to cart", and the badge in the toolbar still shows 0. Both ViewModels get the same class from Hilt, so a developer logs the object behind each one:

```text
CartStore@4f1a  add(coffee)  items=1
CartStore@9c02  badge        items=0
```

```kotlin
class CartStore @Inject constructor() { /* a MutableStateFlow of items */ }
```

There are two carts. Without a scope annotation, Hilt builds a new `CartStore` for every request, and the build is green because nothing is missing. `@Singleton` on the class repairs the badge. Then comes the interview question: single inside what?

**Dagger** is a compile-time dependency injection framework. You describe bindings with annotations; an annotation processor (KSP or kapt) validates the whole graph during the build and generates plain Java code that calls constructors directly. There is no reflection and no lookup at runtime.

**Hilt** is Dagger with Android conventions on top: a fixed set of components that match Android lifecycles, a Gradle plugin that rewrites your Activities and Fragments so they can be injected, automatic aggregation of modules from every Gradle module, and Jetpack integrations for ViewModels, WorkManager and testing. It is the DI framework Google's Android guidance recommends, and most Android job descriptions that mention DI mean Hilt.

Other typical probes: `@Provides` versus `@Binds` and why one is cheaper; subcomponents versus component dependencies; how Hilt injects an Activity it does not construct; how you replace a module in a test; and how to read a `[Dagger/MissingBinding]` error.

The principles behind DI (constructor injection, scopes as lifetimes, composition root) are in "Dependency Injection Principles". Koin, Metro and choosing between frameworks are in the next page.

## How it works under the hood

### The graph: bindings, modules and components

A **binding** is a recipe for producing a type. Dagger gets bindings from three places:

1. **`@Inject` constructors**: `class UserRepository @Inject constructor(private val api: UserApi)`. Dagger can build this whenever it can build `UserApi`.
2. **`@Provides` methods** in a `@Module`: for types you do not own (Retrofit, OkHttp, Room) or that need configuration.
3. **`@Binds` methods** in a `@Module`: map an interface to an implementation that already has a binding.

A **component** is the graph's public face: an interface annotated with `@Component` listing modules and exposing entry points (provision methods or `inject` methods). Dagger generates `DaggerAppComponent`, which implements the interface by wiring factories together.

```mermaid
flowchart LR
  subgraph Build["At compile time"]
    S["@Inject, @Module, @Component sources"] --> P["Dagger processor via KSP or kapt"]
    P --> V{"Graph valid?"}
    V -->|"no"| E["Build error: MissingBinding, DuplicateBindings, cycle, scope"]
    V -->|"yes"| G["Generated: DaggerAppComponent, Foo_Factory, Bar_MembersInjector"]
  end
  subgraph Run["At runtime"]
    G --> C["Component instance"]
    C --> F["Factory.get calls constructors"]
  end
```

Validation is whole-graph: every requested type must have exactly one binding, every binding's dependencies must be satisfiable, there must be no cycles without a `Provider` or `Lazy` in between, and scoped bindings must live in a component with a matching scope.

### What Dagger generates

For `class UserRepository @Inject constructor(api: UserApi, dao: UserDao)` Dagger generates a `UserRepository_Factory` that holds `Provider<UserApi>` and `Provider<UserDao>` and whose `get()` calls `UserRepository(api.get(), dao.get())`. The component wires those factories together. A scoped binding is wrapped in `DoubleCheck`, a thread-safe memoising provider (double-checked locking). `@Reusable` uses `SingleCheck`, which may create more than one instance under contention but avoids locking.

Two consequences worth saying aloud:

- The runtime cost of Dagger is roughly the cost of the constructor calls you would write by hand, plus a provider object per binding. There is no type lookup.
- Every `@Inject` class costs generated code and processing time. Graph size, not the number of injection sites, drives build cost.

Hilt turns on Dagger's **fastInit** mode by default. Instead of allocating a provider object for every binding when the component is created, the component uses a switch-based provider, which reduces start-up allocations for large graphs at a small cost per access. It is a good default for Android where component creation happens on the start-up path.

### `@Provides` versus `@Binds`

| | `@Provides` | `@Binds` |
| --- | --- | --- |
| Declaration | Concrete function with a body | Abstract function, no body |
| Use | Construct third-party or configured objects | Map an interface to an implementation that already has a binding |
| Module shape | `object` module (static) or class | `abstract class` or `interface` module |
| Generated code | A factory class per method | No factory: Dagger reuses the implementation's binding directly |
| Can take extra logic | Yes | No |

`@Binds` is cheaper: no factory class, no extra method call, and no module instance. Use `@Binds` for interface-to-implementation and `@Provides` only when you must run code. Put `@Provides` methods in an `object` (or a `companion object` of an abstract module) so Dagger calls them statically instead of instantiating the module.

### Scopes

A scope annotation (`@Singleton`, or one you declare with `@Scope`) does two things:

1. On a **binding** (an `@Inject` class or a `@Provides` method), it says "one instance per component of this scope".
2. On a **component**, it says "this component owns that scope".

Dagger then wraps the binding in `DoubleCheck` inside that component. The instance lives exactly as long as the **component instance**. Nothing about `@Singleton` is global: if you create two `DaggerAppComponent`s you get two "singletons". In Hilt, `SingletonComponent` is created once by the `Application`, which is what makes `@Singleton` effectively app-wide.

Unscoped bindings (the default) create a new instance on every request. A component can use unscoped bindings and bindings of its own scope; it cannot hold a binding scoped to a narrower lifetime.

### Subcomponents and component dependencies

Dagger offers two ways to build a child graph with a shorter lifetime:

| | Subcomponent (`@Subcomponent`) | Component dependency (`@Component(dependencies = [...])`) |
| --- | --- | --- |
| Access to parent | Sees the entire parent graph automatically | Sees only what the parent exposes through provision methods |
| Created by | A factory or builder obtained from the parent | Independently, passing the parent component instance |
| Code generation | Generated together with the parent | Generated separately |
| Coupling | Tight; parent must know the subcomponent (via a module's `subcomponents =`) | Loose; parent does not know the child |
| Typical use | Hilt's whole hierarchy, session and flow scopes | Dynamic feature modules, libraries with their own graph |

```mermaid
flowchart TD
  APP["AppComponent: @Singleton"] -->|"subcomponent"| SES["SessionComponent: @SessionScope"]
  SES -->|"subcomponent"| SCR["ScreenComponent: @ScreenScope"]
  DF["DynamicFeatureComponent"] -.->|"component dependency on provision methods"| APP
```

Dynamic feature modules use component dependencies (or a Hilt entry point) because the base app cannot depend on them, so they cannot be subcomponents the parent knows about.

### Qualifiers

When two bindings share a type (two `CoroutineDispatcher`s, two `OkHttpClient`s, two `String` base URLs), a **qualifier** annotation distinguishes them. `@Named("io")` works but is stringly typed; a custom annotation annotated with `@Qualifier` is checked by the compiler and refactor-safe.

```kotlin
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class IoDispatcher
```

In Kotlin, a qualifier on a constructor parameter goes on the parameter (`@IoDispatcher private val io: CoroutineDispatcher`). For field injection on a property, modern Dagger handles Kotlin properties correctly; very old codebases used `@field:Named` because the annotation otherwise landed on the getter.

### Multibindings

Multibindings let many modules contribute to one collection, which is how plugin architectures are built without a central list:

| Annotation | Result |
| --- | --- |
| `@IntoSet` | Adds one element to a `Set<T>` |
| `@ElementsIntoSet` | Adds several elements at once |
| `@IntoMap` with a key (`@StringKey`, `@ClassKey`, `@IntKey`, a custom `@MapKey`) | Adds an entry to a `Map<K, V>` |
| `@Multibinds` | Declares a possibly empty set or map so injection never fails when nobody contributes |

You can inject `Set<T>`, `Map<K, V>`, `Map<K, Provider<V>>` (lazy creation per entry) and, since Dagger 2.58, `Map<K, Lazy<V>>`. Classic Android uses: a set of app initialisers, a map of deep-link handlers keyed by path, a map of `ViewModel` providers keyed by class (the pre-Hilt ViewModel factory), interceptors contributed by feature modules.

The Kotlin gotcha: Kotlin generics compile to Java wildcards (`Set<? extends Initializer>` for `Set<Initializer>` with an open type), so the injection site and the binding can disagree. Writing `Set<@JvmSuppressWildcards Initializer>` or `Map<String, @JvmSuppressWildcards Provider<Handler>>` at the injection site was the standard fix under kapt. KSP reads Kotlin types rather than Java stubs, so re-check multibinding injection sites when migrating a codebase from kapt to KSP and keep the annotation where the binding and the request still disagree.

### Assisted injection

Some objects need both graph dependencies and runtime values (an item ID, a `WorkerParameters`, a callback). Assisted injection generates the factory for you:

```kotlin
class ItemDetailLoader @AssistedInject constructor(
    private val repo: ItemRepository,     // from the graph
    @Assisted private val itemId: String, // supplied at runtime
) {
    @AssistedFactory interface Factory { fun create(itemId: String): ItemDetailLoader }
}
```

You inject `ItemDetailLoader.Factory` and call `create(id)`. Assisted types cannot be scoped and cannot be injected directly, only through their factory. If two assisted parameters share a type, give them identifiers: `@Assisted("from") from: String, @Assisted("to") to: String`.

### Other building blocks

- **`@BindsInstance`** on a `@Component.Factory` (or builder) parameter puts a runtime value, such as the `Application` or a user ID, into the graph.
- **`Lazy<T>`** creates on first `get()` and caches; **`Provider<T>`** asks the binding each time.
- **`@BindsOptionalOf`** declares an optional binding so a consumer can inject `Optional<T>`; useful for features present only in some builds.

### What Hilt adds

Hilt keeps Dagger's graph model and removes the decisions every Android team used to make differently:

1. **Predefined components** with fixed lifetimes, scopes and default bindings.
2. **`@InstallIn`** to say which component a module belongs to, with **aggregation** across Gradle modules: any module on the app's classpath is included automatically.
3. **A Gradle plugin** that rewrites `@AndroidEntryPoint` classes to extend a generated base class (`Hilt_MainActivity`), which performs injection at the right lifecycle moment.
4. **Jetpack integrations**: `@HiltViewModel`, `hiltViewModel()` in Compose, `@HiltWorker`, and testing APIs.

### Hilt components and hierarchy

```mermaid
flowchart TD
  SC["SingletonComponent: @Singleton"] --> ARC["ActivityRetainedComponent: @ActivityRetainedScoped"]
  SC --> SVC["ServiceComponent: @ServiceScoped"]
  ARC --> VMC["ViewModelComponent: @ViewModelScoped"]
  ARC --> AC["ActivityComponent: @ActivityScoped"]
  AC --> FC["FragmentComponent: @FragmentScoped"]
  AC --> VC["ViewComponent: @ViewScoped"]
  FC --> VWF["ViewWithFragmentComponent: @ViewScoped"]
```

| Component | Created at | Destroyed at | Default bindings |
| --- | --- | --- | --- |
| `SingletonComponent` | `Application#onCreate` | Process death | `Application`, `@ApplicationContext Context` |
| `ActivityRetainedComponent` | First `Activity#onCreate` | Last `Activity#onDestroy` (survives configuration changes) | `Application`, `ActivityRetainedLifecycle` |
| `ViewModelComponent` | ViewModel created | ViewModel cleared | `SavedStateHandle`, `ViewModelLifecycle` |
| `ActivityComponent` | `Activity#onCreate` | `Activity#onDestroy` | `Activity`, `@ActivityContext Context` |
| `FragmentComponent` | `Fragment#onAttach` | `Fragment#onDestroy` | `Fragment` |
| `ViewComponent` | `View` constructed | View destroyed | `View` |
| `ServiceComponent` | `Service#onCreate` | `Service#onDestroy` | `Service` |

Two rules interviewers check: a child component sees all bindings of its ancestors, never the reverse; and `ViewModelComponent` is a sibling of `ActivityComponent`, so a ViewModel cannot inject anything Activity-scoped (which is exactly what prevents ViewModels leaking Activities).

### How `@AndroidEntryPoint` injects an Activity

The framework creates Activities with a no-argument constructor, so Hilt cannot use constructor injection. Instead the Gradle plugin's bytecode transformation makes `MainActivity` extend a generated `Hilt_MainActivity`, which itself extends your declared superclass. In `onCreate` (before your code runs, from `super.onCreate`) the generated class gets the `ActivityComponent` from the retained component and calls the generated members injector to fill your `@Inject` fields. For Fragments injection happens in `onAttach`, for Views in the constructor, for Services in `onCreate`.

That is why `@Inject lateinit var` fields in an Activity are available after `super.onCreate(...)` and not before, and why a Hilt Fragment must be hosted by a Hilt Activity: it obtains its component from the Activity's.

### ViewModels with Hilt

`@HiltViewModel` plus an `@Inject` constructor registers the ViewModel in a multibinding map inside `ViewModelComponent`. The host's default `ViewModelProvider.Factory` (provided by `@AndroidEntryPoint` Activities and Fragments) creates a `ViewModelComponent` per ViewModel, so `SavedStateHandle` and `@ViewModelScoped` bindings are per ViewModel instance. In Compose, `hiltViewModel()` does the same for the current `ViewModelStoreOwner` (an Activity, a navigation entry). Since androidx.hilt 1.3.0 it lives in the `hilt-lifecycle-viewmodel-compose` artifact and the `androidx.hilt.lifecycle.viewmodel.compose` package, so it no longer drags in Navigation.

For runtime arguments, Hilt supports assisted ViewModels: `@HiltViewModel(assistedFactory = DetailViewModel.Factory::class)` with an `@AssistedInject` constructor, created with `hiltViewModel<DetailViewModel, DetailViewModel.Factory> { it.create(id) }`.

### Entry points

Some classes cannot be `@AndroidEntryPoint`: `ContentProvider`s (created before `Application#onCreate`), classes from libraries, plain Kotlin objects created by a framework, or code that runs before injection. An **entry point** is an interface annotated with `@EntryPoint` and `@InstallIn(SomeComponent::class)` that exposes the bindings you need; you obtain it with `EntryPointAccessors.fromApplication(context, MyEntryPoint::class.java)` (or `fromActivity`, `fromFragment`, `fromView`).

Entry points are Hilt's controlled service locator. They are the right tool at genuine framework edges and the wrong tool inside business classes.

### Custom components

When none of the predefined lifetimes fit (a logged-in session, a checkout flow), Hilt lets you declare one with `@DefineComponent(parent = SingletonComponent::class)` and a `@DefineComponent.Builder`. You create and drop instances yourself (for example in a `@Singleton` session manager), and modules can `@InstallIn` your component. Use them sparingly: every custom component adds a lifecycle you must manage and a place where bindings can be missing.

### Hilt and WorkManager

`@HiltWorker` with an `@AssistedInject` constructor (`Context` and `WorkerParameters` are `@Assisted`) lets workers use graph dependencies. The `Application` implements `Configuration.Provider` and gives WorkManager the injected `HiltWorkerFactory`, and the default WorkManager initialiser is removed from the manifest so on-demand initialisation uses your configuration.

### Testing with Hilt

| Tool | Purpose |
| --- | --- |
| `@HiltAndroidTest` + `HiltAndroidRule` | Builds a Hilt graph for the test; call `hiltRule.inject()` to inject test fields |
| `HiltTestApplication` + a custom test runner (instrumented) or `@Config(application = ...)` (Robolectric) | Replaces the app's `Application` in tests |
| `@TestInstallIn(components = [...], replaces = [...])` | Replaces a production module for **all** tests in the test source set |
| `@UninstallModules` + nested `@Module @InstallIn` in the test | Replaces modules for **one** test class |
| `@BindValue` | Binds a test field's value directly into the graph |
| `@CustomTestApplication` | When tests need a base `Application` class with custom behaviour |

Build cost matters here: each test class using `@UninstallModules` or `@BindValue` gets its own generated component set, so hundreds of such classes slow test compilation noticeably. Prefer `@TestInstallIn` for shared fakes and reserve per-test replacements for the cases that need them. And remember that **unit tests of ViewModels and repositories need no Hilt at all**: construct them with fakes.

### KSP, kapt and build cost

Dagger and Hilt support KSP, and kapt is in maintenance mode, so new code uses KSP. The Dagger KSP guide states that KSP support is stable from Dagger 2.60 with KSP 2.3.9, and that androidx.hilt's compiler supports KSP in 1.4.x. KSP reads Kotlin symbols directly rather than generating Java stubs first, which removes the stub generation step.

The migration catch: a KSP processor cannot see types generated by processors still running on kapt. If an `@Inject` constructor takes a class generated by another kapt processor, Dagger on KSP fails with an unresolved type, so all processors in a module must move together. Custom Dagger SPI plugins must also move to the new SPI API.

Recent release facts worth knowing (from the Dagger and androidx.hilt release notes):

| Release | Change |
| --- | --- |
| Dagger 2.59 (January 2026) | Hilt Gradle plugin supports AGP 9, and requires AGP 9 and Gradle 9.1+ for plugin users |
| Dagger 2.60 (June 2026) | Multidex support removed, Hilt's minimum SDK becomes 23; Kotlin updated to 2.3.21 |
| Dagger 2.61 (late 2026) | Duplicate map multibinding keys, and `@AssistedInject` classes from a library that never ran the processor, are build errors by default |
| androidx.hilt 1.3.0 (September 2025) | `hiltViewModel()` moved to `hilt-lifecycle-viewmodel-compose` |
| androidx.hilt 1.4.0 (July 2026) | Current stable; adds `rememberHiltViewModelFactory()` |

Ways to keep Hilt builds fast: use KSP; keep `@Inject` classes in small modules so changes do not invalidate large processing rounds; prefer `@Binds` over `@Provides`; avoid per-test `@UninstallModules` at scale; keep the aggregating task enabled (the default) so changes in library modules do not force full recompilation of the app module; and measure with build scans rather than guessing.

### Common errors and what they mean

| Error | Meaning | Usual fix |
| --- | --- | --- |
| `[Dagger/MissingBinding] X cannot be provided without an @Inject constructor or an @Provides-annotated method` | Nothing in this component (or its ancestors) knows how to build X | Add `@Inject` to the constructor, a `@Binds` for an interface, or install the module in the right component |
| `[Dagger/DuplicateBindings] X is bound multiple times` | Two modules provide the same type and qualifier | Remove one, or add a qualifier |
| `[Dagger/IncompatiblyScopedBindings] ... SingletonComponent scoped with @Singleton may not reference bindings with different scopes` | A narrower-scoped binding (for example `@ActivityScoped`) is used from a wider component | Move the consumer down, change the scope, or pass the value in when it is needed (a `Provider` does not help: the wider component still has no such binding) |
| `[Dagger/DependencyCycle] Found a dependency cycle` | A depends on B depends on A | Break the cycle by redesign; `Provider` or `Lazy` only as a last resort |
| `Hilt Activity must be attached to an @HiltAndroidApp Application` | Application not annotated or not registered in the manifest | Annotate it and set `android:name` |
| `Hilt Fragments must be attached to an @AndroidEntryPoint Activity` | Host Activity is not a Hilt entry point | Annotate the host |
| `Cannot create an instance of class ...ViewModel` | The ViewModel was requested from a factory that does not know it, often a host without `@AndroidEntryPoint` or `viewModel()` instead of `hiltViewModel()` | Use the Hilt factory |
| `Expected @HiltAndroidApp to have a value. Did you forget to apply the Gradle Plugin?` | Hilt Gradle plugin missing in that module | Apply `com.google.dagger.hilt.android` |

Reading a Dagger error is a skill: the message ends with a **dependency trace** from the requested type back to the entry point that needed it. Read it from the bottom (who asked) to the top (what is missing).

## Code examples

### Setup with KSP and a version catalog

```toml
[versions]
dagger = "2.61"
ksp = "2.3.15"                  # Dagger needs 2.3.9 or newer
androidxHilt = "1.4.0"

[libraries]
hilt-android = { module = "com.google.dagger:hilt-android", version.ref = "dagger" }
hilt-compiler = { module = "com.google.dagger:hilt-compiler", version.ref = "dagger" }
hilt-android-testing = { module = "com.google.dagger:hilt-android-testing", version.ref = "dagger" }
androidx-hilt-viewmodel-compose = { module = "androidx.hilt:hilt-lifecycle-viewmodel-compose", version.ref = "androidxHilt" }
androidx-hilt-work = { module = "androidx.hilt:hilt-work", version.ref = "androidxHilt" }
androidx-hilt-compiler = { module = "androidx.hilt:hilt-compiler", version.ref = "androidxHilt" }

[plugins]
hilt = { id = "com.google.dagger.hilt.android", version.ref = "dagger" }
ksp = { id = "com.google.devtools.ksp", version.ref = "ksp" }
```

```kotlin
// app/build.gradle.kts (AGP 9: built-in Kotlin, no kotlin-android plugin needed)
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
}

dependencies {
    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)

    implementation(libs.androidx.hilt.viewmodel.compose)
    implementation(libs.androidx.hilt.work)
    ksp(libs.androidx.hilt.compiler)

    // Hilt test APIs for Robolectric and instrumented tests
    testImplementation(libs.hilt.android.testing)
    kspTest(libs.hilt.compiler)
    androidTestImplementation(libs.hilt.android.testing)
    kspAndroidTest(libs.hilt.compiler)
}
```

Library modules that only contain `@Inject` classes and `@Module`s need `hilt-android` and the compiler; the Gradle plugin is required where `@AndroidEntryPoint` or `@HiltAndroidApp` are used and is recommended in every Hilt module.

### A plain Dagger graph

```kotlin
import android.app.Application
import dagger.Binds
import dagger.BindsInstance
import dagger.Component
import dagger.Module
import dagger.Provides
import javax.inject.Inject
import javax.inject.Qualifier
import javax.inject.Singleton
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

@Qualifier @Retention(AnnotationRetention.BINARY) annotation class BaseUrl

interface UserRepository { suspend fun name(id: String): String }

// @Inject constructor: Dagger knows how to build it; @Singleton scopes it to the component
@Singleton
class NetworkUserRepository @Inject constructor(private val api: UserApi) : UserRepository {
    override suspend fun name(id: String) = api.fetchUser(id).name
}

@Module
object NetworkModule {                       // object: @Provides are called statically
    @Provides @Singleton
    fun okHttp(): OkHttpClient = OkHttpClient.Builder().build()

    @Provides @Singleton
    fun retrofit(client: OkHttpClient, @BaseUrl baseUrl: String): Retrofit =
        Retrofit.Builder().baseUrl(baseUrl).client(client)
            .addConverterFactory(Json.asConverterFactory("application/json".toMediaType()))
            .build()

    @Provides                                // unscoped: a new proxy is cheap, Retrofit itself caches the parsed methods
    fun userApi(retrofit: Retrofit): UserApi = retrofit.create(UserApi::class.java)
}

@Module
interface DataModule {
    @Binds                                   // no body, no generated factory
    fun userRepository(impl: NetworkUserRepository): UserRepository
}

@Singleton
@Component(modules = [NetworkModule::class, DataModule::class])
interface AppComponent {
    fun userRepository(): UserRepository     // provision method: an entry point into the graph

    @Component.Factory
    interface Factory {
        fun create(
            @BindsInstance app: Application,
            @BindsInstance @BaseUrl baseUrl: String,
        ): AppComponent
    }
}

// In Application.onCreate (DaggerAppComponent is generated):
// val component = DaggerAppComponent.factory().create(this, "https://api.example.com/")
```

### The same app with Hilt

```kotlin
import android.app.Application
import android.content.Context
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.toRoute
import androidx.room.Room
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.HiltAndroidApp
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Qualifier
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.serialization.Serializable

@HiltAndroidApp
class App : Application()

@Qualifier @Retention(AnnotationRetention.BINARY) annotation class IoDispatcher
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class ApplicationScope

@Module
@InstallIn(SingletonComponent::class)
object CoroutinesModule {
    @Provides @IoDispatcher
    fun io(): CoroutineDispatcher = Dispatchers.IO

    // App-lifetime scope for work that must outlive a screen (for example a write that finishes after back)
    @Provides @Singleton @ApplicationScope
    fun applicationScope(): CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
}

@Module
@InstallIn(SingletonComponent::class)
object DatabaseModule {
    @Provides @Singleton
    fun database(@ApplicationContext context: Context): AppDatabase =
        Room.databaseBuilder(context, AppDatabase::class.java, "app.db").build()

    @Provides
    fun userDao(db: AppDatabase): UserDao = db.userDao()   // DAOs are cheap; Room caches them
}

@Module
@InstallIn(SingletonComponent::class)
abstract class RepositoryModule {
    @Binds @Singleton
    abstract fun userRepository(impl: OfflineFirstUserRepository): UserRepository
}

class OfflineFirstUserRepository @Inject constructor(
    private val api: UserApi,
    private val dao: UserDao,
    @IoDispatcher private val io: CoroutineDispatcher,
) : UserRepository { /* ... */ }

@Serializable data class ProfileRoute(val userId: String)

@HiltViewModel
class ProfileViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,          // default binding in ViewModelComponent
    repository: UserRepository,
) : ViewModel() {
    private val route = savedStateHandle.toRoute<ProfileRoute>()   // type-safe navigation args

    val user: StateFlow<User?> = repository.observeUser(route.userId)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
}

// Activity and Compose:
// @AndroidEntryPoint
// class MainActivity : ComponentActivity() {
//     override fun onCreate(savedInstanceState: Bundle?) {
//         super.onCreate(savedInstanceState)
//         setContent { AppNavHost() }   // inside a destination: val vm: ProfileViewModel = hiltViewModel()
//     }
// }
```

Two ways to scope the repository: annotate the implementation class `@Singleton`, or the `@Binds` method. Scoping the `@Binds` keeps the implementation class free of DI scope decisions, which is useful when the same class is reused in another component.

### An assisted ViewModel

```kotlin
import androidx.compose.runtime.Composable
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel

@HiltViewModel(assistedFactory = OrderViewModel.Factory::class)
class OrderViewModel @AssistedInject constructor(
    private val repository: OrderRepository,
    @Assisted private val orderId: String,       // runtime value, not in the graph
) : ViewModel() {

    @AssistedFactory
    interface Factory {
        fun create(orderId: String): OrderViewModel
    }
}

@Composable
fun OrderRoute(orderId: String) {
    // The key makes a different order ID produce a different ViewModel in the same store
    val vm = hiltViewModel<OrderViewModel, OrderViewModel.Factory>(key = orderId) { factory ->
        factory.create(orderId)
    }
    OrderScreen(vm)
}
```

Prefer `SavedStateHandle` for navigation arguments, because it is restored after process death automatically. Assisted injection is for values that are not navigation arguments, or for ViewModels created outside navigation.

### Multibindings: initialisers and deep-link handlers from feature modules

```kotlin
import android.app.Application
import android.net.Uri
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.HiltAndroidApp
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoMap
import dagger.multibindings.IntoSet
import dagger.multibindings.Multibinds
import dagger.multibindings.StringKey
import javax.inject.Inject
import javax.inject.Provider

fun interface AppInitializer { fun init(app: Application) }
fun interface DeepLinkHandler { fun handle(uri: Uri): Boolean }

// :core declares the collections so they exist even if no feature contributes
@Module
@InstallIn(SingletonComponent::class)
interface MultibindingDeclarations {
    @Multibinds fun initializers(): Set<AppInitializer>
    @Multibinds fun deepLinkHandlers(): Map<String, DeepLinkHandler>
}

// :feature:orders:impl contributes without the app module knowing about it
class OrdersInitializer @Inject constructor() : AppInitializer {
    override fun init(app: Application) { /* register a notification channel, for example */ }
}
class OrdersDeepLinkHandler @Inject constructor() : DeepLinkHandler {
    override fun handle(uri: Uri): Boolean = true // open the orders screen
}

@Module
@InstallIn(SingletonComponent::class)
abstract class OrdersBindings {
    @Binds @IntoSet
    abstract fun initializer(impl: OrdersInitializer): AppInitializer

    @Binds @IntoMap @StringKey("orders")
    abstract fun deepLink(impl: OrdersDeepLinkHandler): DeepLinkHandler
}

@HiltAndroidApp
class App : Application() {
    // @JvmSuppressWildcards keeps Kotlin's generics matching Dagger's binding key
    @Inject lateinit var initializers: Set<@JvmSuppressWildcards AppInitializer>

    override fun onCreate() {
        super.onCreate()                      // injection happens here
        initializers.forEach { it.init(this) }
    }
}

class DeepLinkRouter @Inject constructor(
    // Provider: only the matched handler is constructed
    private val handlers: Map<String, @JvmSuppressWildcards Provider<DeepLinkHandler>>,
) {
    fun route(uri: Uri): Boolean =
        handlers[uri.pathSegments.firstOrNull()]?.get()?.handle(uri) ?: false
}
```

Run cheap initialisers here and keep expensive ones lazy; a set of initialisers is also a convenient place to measure each one's start-up cost.

### An entry point for a class Hilt cannot inject

```kotlin
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent

@EntryPoint
@InstallIn(SingletonComponent::class)
interface ExportProviderEntryPoint {
    fun exportRepository(): ExportRepository
}

class ExportProvider : ContentProvider() {
    // Providers are created before Application.onCreate, so resolve lazily, on first query
    private val repository: ExportRepository by lazy {
        EntryPointAccessors
            .fromApplication(requireNotNull(context).applicationContext, ExportProviderEntryPoint::class.java)
            .exportRepository()
    }

    override fun onCreate(): Boolean = true

    override fun query(
        uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?,
    ): Cursor? = repository.cursorFor(uri)

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
```

### A custom session component

```kotlin
import dagger.BindsInstance
import dagger.hilt.DefineComponent
import dagger.hilt.EntryPoint
import dagger.hilt.EntryPoints
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Provider
import javax.inject.Scope
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

@Scope @Retention(AnnotationRetention.BINARY) annotation class SessionScoped

data class UserId(val raw: String)

@SessionScoped
@DefineComponent(parent = SingletonComponent::class)
interface SessionComponent {
    @DefineComponent.Builder
    interface Builder {
        fun userId(@BindsInstance userId: UserId): Builder
        fun build(): SessionComponent
    }
}

// One instance per signed-in user; collectable once the component and every screen using it let go
@SessionScoped
class InboxRepository @Inject constructor(
    private val userId: UserId,              // from @BindsInstance
    private val api: InboxApi,               // from SingletonComponent: a child sees its parent
)

@EntryPoint
@InstallIn(SessionComponent::class)
interface SessionEntryPoint {
    fun inboxRepository(): InboxRepository
}

@Singleton
class SessionManager @Inject constructor(
    private val builder: Provider<SessionComponent.Builder>,
) {
    private val _session = MutableStateFlow<SessionComponent?>(null)
    val session: StateFlow<SessionComponent?> = _session.asStateFlow()

    fun login(userId: UserId) {
        _session.value = builder.get().userId(userId).build()
    }

    fun logout() {
        _session.value = null    // drops the graph; also cancel any session coroutine scope here
    }

    fun inbox(): InboxRepository? =
        _session.value?.let { EntryPoints.get(it, SessionEntryPoint::class.java).inboxRepository() }
}
```

Note the asymmetry: `SessionManager` is a singleton holding a `Provider` of the builder, not any session object, so it never captures a shorter-lived dependency. Session-scoped classes cannot be injected into Activities directly, because Hilt's Activity components are not children of the custom component; screens go through `SessionManager` (usually from their ViewModel).

### A Hilt worker

```kotlin
import android.app.Application
import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.hilt.work.HiltWorkerFactory
import androidx.work.Configuration
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import dagger.hilt.android.HiltAndroidApp
import java.io.IOException
import javax.inject.Inject
import retrofit2.HttpException

@HiltWorker
class SyncWorker @AssistedInject constructor(
    @Assisted context: Context,
    @Assisted params: WorkerParameters,
    private val repository: UserRepository,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        repository.syncAll()
        Result.success()
    } catch (e: IOException) {
        Result.retry()
    } catch (e: HttpException) {       // not an IOException; runCatching would also swallow cancellation
        if (e.code() >= 500) Result.retry() else Result.failure()
    }
}

@HiltAndroidApp
class WorkApp : Application(), Configuration.Provider {
    @Inject lateinit var workerFactory: HiltWorkerFactory

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder().setWorkerFactory(workerFactory).build()
}
```

```xml
<!-- Remove the default initialiser so WorkManager uses the configuration above -->
<provider
    android:name="androidx.startup.InitializationProvider"
    android:authorities="${applicationId}.androidx-startup"
    android:exported="false"
    tools:node="merge">
    <meta-data
        android:name="androidx.work.WorkManagerInitializer"
        android:value="androidx.startup"
        tools:node="remove" />
</provider>
```

Forgetting the manifest change is the classic bug: WorkManager initialises itself with the default factory, and the worker fails at runtime because that factory can only call a `(Context, WorkerParameters)` constructor.

### Testing: a global fake module, a test runner and a per-test value

```kotlin
// src/androidTest (or src/test for Robolectric)
import android.app.Application
import android.content.Context
import androidx.test.runner.AndroidJUnitRunner
import dagger.Binds
import dagger.Module
import dagger.hilt.android.testing.HiltTestApplication
import dagger.hilt.components.SingletonComponent
import dagger.hilt.testing.TestInstallIn
import javax.inject.Singleton

// Replaces RepositoryModule in every test of this source set
@Module
@TestInstallIn(components = [SingletonComponent::class], replaces = [RepositoryModule::class])
abstract class FakeRepositoryModule {
    @Binds @Singleton
    abstract fun userRepository(fake: FakeUserRepository): UserRepository
}

class HiltTestRunner : AndroidJUnitRunner() {
    override fun newApplication(cl: ClassLoader?, className: String?, context: Context?): Application =
        super.newApplication(cl, HiltTestApplication::class.java.name, context)
}
// build.gradle.kts: testInstrumentationRunner = "com.example.HiltTestRunner"
```

```kotlin
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import dagger.hilt.android.testing.BindValue
import dagger.hilt.android.testing.HiltAndroidRule
import dagger.hilt.android.testing.HiltAndroidTest
import javax.inject.Inject
import org.junit.Before
import org.junit.Rule
import org.junit.Test

@HiltAndroidTest
class ProfileScreenTest {

    @get:Rule(order = 0) val hiltRule = HiltAndroidRule(this)
    // HiltTestActivity: an empty @AndroidEntryPoint ComponentActivity in the debug source set
    @get:Rule(order = 1) val composeRule = createAndroidComposeRule<HiltTestActivity>()

    // Bound into SingletonComponent for this test class only
    @BindValue @JvmField val analytics: Analytics = RecordingAnalytics()

    @Inject lateinit var repository: UserRepository   // the fake from FakeRepositoryModule

    @Before fun setUp() = hiltRule.inject()

    @Test fun showsUserName() {
        (repository as FakeUserRepository).emit(User(id = "1", name = "Ada"))
        composeRule.setContent {
            // The NavHost supplies the route argument that ProfileViewModel reads from SavedStateHandle
            NavHost(rememberNavController(), startDestination = ProfileRoute(userId = "1")) {
                composable<ProfileRoute> { ProfileScreen(viewModel = hiltViewModel()) }
            }
        }
        composeRule.onNodeWithText("Ada").assertExists()
    }
}
```

The Hilt rule must run first (`order = 0`) so the graph exists before the Activity is launched. ViewModel unit tests do not appear here at all: they construct `ProfileViewModel(SavedStateHandle(mapOf("userId" to "1")), FakeUserRepository())` directly. This one needs Robolectric only because `toRoute` reads through an Android `Bundle`; a ViewModel that reads plain `SavedStateHandle` keys runs on the bare JVM.

## Pitfalls and interview traps

> [!TRAP]
> **"`@Singleton` makes an object global."** A scope means one instance per **component instance**. Two `DaggerAppComponent`s mean two "singletons". It works as app-wide in Hilt only because `SingletonComponent` is created once by the `Application`. Also, `@Singleton` on a class that is only reachable through an unscoped `@Provides` method that constructs it by hand has no effect: the scope applies to the binding Dagger creates, not to objects you create yourself.

> [!TRAP]
> **`@Provides` for interface mapping.** `@Provides fun repo(impl: RepoImpl): Repo = impl` works but generates a factory class and an extra call. `@Binds` does the same with no generated factory. Use `@Provides` only when code must run.

> [!TRAP]
> **Injecting an Activity-scoped object into a ViewModel.** It fails to compile, and that is the point: `ViewModelComponent` is a sibling of `ActivityComponent`, so a ViewModel cannot hold anything that dies with the Activity. If you need Activity-bound behaviour (a permission launcher, a dialog), keep it in the UI layer and send events from the ViewModel.

> [!WARNING]
> **`@ApplicationContext` versus `@ActivityContext`.** Injecting `@ActivityContext` into a `@Singleton` is rejected by the graph, and an unqualified `Context` has no Hilt binding at all. But the graph cannot see what you do by hand: an object built with the Activity context and then stored in a static field or a singleton's list still leaks. Keep the Activity context out of anything that outlives the screen.

> [!TRAP]
> **Reading `@Inject` fields before `super.onCreate`.** Hilt injects Activities inside `super.onCreate` (Fragments in `onAttach`). Accessing an injected field earlier throws `UninitializedPropertyAccessException`.

> [!TRAP]
> **`@UninstallModules` everywhere.** Each test class that uninstalls modules or uses `@BindValue` gets its own generated components, which multiplies test compilation time. Prefer `@TestInstallIn` for fakes shared by the whole test suite.

> [!WARNING]
> **Mixing kapt and KSP processors in one module.** KSP cannot see types generated by a kapt processor. Moving Dagger to KSP while another processor that generates injectable classes stays on kapt causes unresolved type errors. Migrate the processors in a module together, and remove the kapt plugin entirely when you are done to recover the build time.

> [!TRAP]
> **`@HiltWorker` without removing the default initialiser.** WorkManager initialises through App Startup with the default factory, ignores `Configuration.Provider` and fails to instantiate the worker. Remove `WorkManagerInitializer` from the merged manifest.

> [!TRAP]
> **Treating entry points as the normal way to get dependencies.** `EntryPointAccessors` inside repositories or use cases is a service locator with extra steps. Entry points belong at framework edges that Hilt cannot inject: content providers, library callbacks, and code that runs before injection.

> [!TRAP]
> **Assuming Hilt's components can be extended arbitrarily.** You cannot add a scope between `ActivityRetainedComponent` and `ViewModelComponent`, or make a predefined component a child of your custom one. Custom components hang off an existing component (usually `SingletonComponent`), and only their own children and entry points can see their bindings.

## Interview questions

### Q1. What is Dagger, and how is it different from reflection-based DI?

Dagger is a compile-time DI framework. An annotation processor reads `@Inject` constructors, modules and components, validates the whole dependency graph during the build, and generates factory classes and a component implementation that call constructors directly.

Reflection-based DI (Guice, early Dagger 1 in part) discovers and constructs types at runtime, which is slow on Android start-up and fails only when a missing binding is first used. Dagger's generated code has no reflection and no type lookups, and graph errors (missing, duplicate, cyclic or mis-scoped bindings) fail the build. The cost is code generation time and a steeper learning curve.

### Q2. What is the difference between `@Provides` and `@Binds`?

`@Provides` is a concrete function whose body constructs or configures an object; it is for types you do not own (OkHttp, Retrofit, Room) or that need logic. `@Binds` is an abstract function that tells Dagger "when someone asks for this interface, use the binding for this implementation".

`@Binds` is cheaper: Dagger generates no factory class for it and needs no module instance; it reuses the implementation's binding directly. `@Provides` methods should live in an `object` module (or a companion) so Dagger calls them statically. A module that needs both uses an abstract class with `@Binds` members and a companion object with `@Provides`, or two modules.

### Q3. What does a scope annotation actually do?

It ties a binding to a component: inside a component annotated with the same scope, the binding is wrapped in a memoising `DoubleCheck` provider, so the component returns one instance for its whole lifetime. Unscoped bindings return a new instance every time.

The instance lives as long as the component instance, nothing more. `@Singleton` is "one per `SingletonComponent`", which in Hilt is one per process because the `Application` creates that component once. A component may only use bindings with its own scope, an ancestor's scope or no scope; a binding with a narrower scope is a compile error.

> [!SENIOR]
> Mention the memory and correctness angle: scoping an object keeps it alive for the component's lifetime, so a `@Singleton` holding a large cache is a deliberate memory budget decision. Unscoped is the right default for stateless classes, and `@Reusable` exists for "I do not care about identity, just avoid recreating it too often", using a cheaper `SingleCheck` without locking.

### Q4. Subcomponents versus component dependencies: when would you use each?

A subcomponent is created from its parent and sees the parent's whole graph; Dagger generates them together. It suits nested lifetimes inside one app: Hilt's entire hierarchy is subcomponents, and a session or checkout component is usually one.

A component dependency is a separate component that receives a parent component instance and can only use what the parent exposes through provision methods. It is looser: the parent does not know about the child and code generation is separate. It suits dynamic feature modules (the base app cannot depend on them), libraries with their own graph, and very large apps that want to limit what a feature can see.

### Q5. Why and how do you use qualifiers?

When the graph has two bindings of the same type: two `CoroutineDispatcher`s, an authenticated and an unauthenticated `OkHttpClient`, two `String` base URLs. A qualifier annotation is part of the binding key, so `@IoDispatcher CoroutineDispatcher` and `@DefaultDispatcher CoroutineDispatcher` are different keys.

I prefer custom annotations annotated with `@Qualifier` over `@Named("io")`: they are type-checked, refactor-safe and searchable. In Kotlin, put the qualifier on the constructor parameter; for field injection, modern Dagger places it correctly on properties, but older code used `@field:` use-site targets.

### Q6. What are multibindings, and where are they useful in an Android app?

Multibindings let many modules contribute elements to a `Set` or entries to a `Map` that is injected as a whole. `@IntoSet` adds one element, `@ElementsIntoSet` several, `@IntoMap` with a key annotation adds an entry, and `@Multibinds` declares a collection that may be empty.

They enable plugin architectures without a central registry: feature modules contribute app initialisers, deep-link handlers keyed by path, OkHttp interceptors, analytics sinks, or (before Hilt) ViewModel providers keyed by class. Injecting `Map<K, Provider<V>>` constructs only the entry you use.

In Kotlin, mind the wildcard mismatch: inject `Set<@JvmSuppressWildcards T>` or `Map<K, @JvmSuppressWildcards Provider<V>>` where the binding and the request disagree.

### Q7. What is assisted injection?

A way to build objects that need both graph dependencies and runtime values. You annotate the constructor with `@AssistedInject`, the runtime parameters with `@Assisted`, and declare an `@AssistedFactory` interface; Dagger generates its implementation. Consumers inject the factory and call `create(runtimeValue)`.

It replaces hand-written factories for things like a loader for a specific item ID, a `Worker` (where `Context` and `WorkerParameters` are assisted) or a ViewModel that takes a non-navigation argument. Assisted types cannot be scoped and cannot be injected directly, only via their factory. Parameters of the same type need distinct `@Assisted("name")` identifiers.

### Q8. When do you inject `Lazy<T>` or `Provider<T>`?

`Lazy<T>` delays construction until first `get()` and then caches it for that injection point. I use it for expensive dependencies that are not always needed, especially on the start-up path: the first screen should not construct the database just because a rarely used dependency needs it.

`Provider<T>` asks the binding each time: a new instance for unscoped bindings, the scoped instance otherwise. It is the fix when a long-lived object needs fresh short-lived collaborators, for selecting among map multibindings without constructing all of them, and occasionally for breaking a cycle. If I need a cycle-breaking `Provider`, I first ask whether the design is wrong.

### Q9. What does Hilt add on top of Dagger?

A standard set of components bound to Android lifecycles (`SingletonComponent`, `ActivityRetainedComponent`, `ViewModelComponent`, `ActivityComponent`, `FragmentComponent`, `ViewComponent`, `ViewWithFragmentComponent`, `ServiceComponent`) with matching scopes and default bindings; `@InstallIn` with automatic aggregation of modules across Gradle modules; a Gradle plugin that rewrites `@AndroidEntryPoint` classes so framework-created objects get injected; and Jetpack integrations (`@HiltViewModel`, `hiltViewModel()`, `@HiltWorker`) plus testing APIs.

The real value is standardisation: in a plain Dagger codebase every team invents its own component hierarchy and injection boilerplate; in a Hilt codebase every Android engineer already knows where things go.

### Q10. Describe Hilt's component hierarchy and explain why a ViewModel cannot inject an `@ActivityScoped` object.

`SingletonComponent` is the root, with `ActivityRetainedComponent` and `ServiceComponent` below it. `ActivityRetainedComponent` (survives configuration changes) has two children: `ViewModelComponent` and `ActivityComponent`. Below `ActivityComponent` are `FragmentComponent` and `ViewComponent`, and below `FragmentComponent` is `ViewWithFragmentComponent`.

A child sees all its ancestors' bindings. `ViewModelComponent` and `ActivityComponent` are siblings, so a ViewModel can use singleton and activity-retained bindings but nothing from the Activity. That is deliberate: a ViewModel outlives the Activity across rotation, so holding an Activity-scoped object would be a leak. The compiler enforces the lifetime rule for you.

### Q11. How does Hilt inject an Activity it does not construct?

The Hilt Gradle plugin transforms the bytecode so `MainActivity` extends a generated `Hilt_MainActivity`, which extends your declared superclass. During `super.onCreate`, the generated class obtains the `ActivityComponent` (built from the retained component, which is built from the application's `SingletonComponent`) and runs the generated members injector to set your `@Inject` fields.

So injected fields are usable after `super.onCreate`, Fragments are injected in `onAttach` from their Activity's component (which is why the Activity must also be an entry point), and the `Application` must be `@HiltAndroidApp` because it creates the root component. Without the Gradle plugin, you write `@AndroidEntryPoint(ComponentActivity::class) class MainActivity : Hilt_MainActivity()` yourself.

### Q12. How do you pass a navigation argument or another runtime value to a Hilt ViewModel?

For navigation arguments, read them from `SavedStateHandle`, which Hilt provides in `ViewModelComponent`: with type-safe Navigation Compose, `savedStateHandle.toRoute<ProfileRoute>()`. This is the preferred path because the handle is restored after process death.

For other runtime values, use assisted injection: `@HiltViewModel(assistedFactory = X.Factory::class)` with an `@AssistedInject` constructor and `hiltViewModel<X, X.Factory> { it.create(value) }`, giving a `key` when several instances with different values share a store.

### Q13. What are Hilt entry points, and when should you use them?

An `@EntryPoint` interface installed in a component exposes selected bindings to code that Hilt cannot inject. You obtain it with `EntryPointAccessors.fromApplication`, `fromActivity`, `fromFragment` or `fromView`, or `EntryPoints.get` for custom components.

Legitimate uses: `ContentProvider`s (created before `Application#onCreate`, so resolve lazily), classes instantiated by third-party libraries, custom components, and incremental migration of a legacy Dagger codebase. They are a service locator, so I keep them at framework edges and out of business logic.

### Q14. How do you test code that uses Hilt?

Most code should not need Hilt in tests: ViewModels, use cases and repositories are constructor-injected and tested on the JVM with fakes.

For integration and UI tests I use `@HiltAndroidTest` with `HiltAndroidRule` (ordered first), `HiltTestApplication` through a custom instrumentation runner (or Robolectric's `@Config`), and replace production bindings. `@TestInstallIn` replaces a module for the whole test source set; it is the default for shared fakes such as a fake repository or a `MockWebServer`-backed network module. `@UninstallModules` with a nested module, or `@BindValue` on a field, replace bindings for one test class, at the cost of extra generated components per class, so I use them sparingly.

> [!SENIOR]
> Talk about the suite, not one test: a test source set with a few `@TestInstallIn` modules gives every UI test the same deterministic fakes and keeps compile time flat as the suite grows, while per-class replacements are reserved for the handful of tests that need different wiring. Add a fake `Clock` and dispatcher binding there too, so screenshot and UI tests are deterministic.

### Q15. KSP or kapt for Dagger and Hilt, and how do you reduce Hilt's build cost?

KSP. kapt is in maintenance and must generate Java stubs from Kotlin before running processors; KSP reads Kotlin symbols directly. Dagger's guide states KSP support is stable from Dagger 2.60 with KSP 2.3.9, and androidx.hilt's compiler supports it in 1.4.x. All processors in a module must move together, because KSP cannot see types generated by kapt processors.

Beyond that: prefer `@Binds`, keep modules small so a change reprocesses little, keep the aggregating task enabled (the default) so library changes do not recompile the app's components from scratch, avoid per-test `@UninstallModules` at scale, and measure with build scans. On very large graphs, teams sometimes move feature graphs behind component dependencies or evaluate compiler-plugin DI (see the next page).

### Q16. You get `[Dagger/IncompatiblyScopedBindings] SingletonComponent scoped with @Singleton may not reference bindings with different scopes: @ActivityScoped class LocationPermissionHelper`. What happened and how do you fix it?

A `@Singleton` binding (or something installed in `SingletonComponent`) depends, directly or transitively, on `LocationPermissionHelper`, which is scoped to the Activity. The parent component cannot see a child's bindings, and even if it could, the singleton would capture a per-Activity object.

The dependency trace at the end of the message shows the chain. Fixes depend on intent: if the singleton only needs data (whether permission is granted), split that out into an app-scoped class that reads the permission state with the application context; if the consumer really is per-screen, move it into `ActivityComponent` (not `ViewModelComponent`, which cannot see Activity-scoped bindings either); if the singleton needs to trigger UI, invert it so the UI layer observes a flow from the singleton and handles the Activity part itself.

### Q17. How would you model a logged-in session with Hilt?

Option one is a custom component: `@DefineComponent(parent = SingletonComponent::class)` with a builder taking the user ID via `@BindsInstance`, a `@SessionScoped` annotation, modules `@InstallIn` the session component, and a `@Singleton SessionManager` that builds the component on login and drops it on logout, exposing session objects through an `@EntryPoint`. The graph rejects a session-scoped object injected into an app-scoped one, and logout drops the whole set at once, provided no ViewModel or running coroutine still holds a session object.

Option two, often simpler, is no custom component: app-scoped repositories that take the user ID as a parameter or read it from a session flow and clear their state on logout. It has fewer moving parts but relies on discipline. I choose the custom component when there are many session-bound objects or when data isolation between accounts is a hard requirement.

### Q18. Your team is migrating a large Dagger 2 app (custom components, dozens of modules) to Hilt. How do you do it safely?

Incrementally, starting at the root. First make the existing `AppComponent` the Hilt `SingletonComponent`: annotate the application with `@HiltAndroidApp`, add `@InstallIn(SingletonComponent::class)` to app-level modules, and expose the old component's API through an `@EntryPoint` so legacy code that still calls `appComponent.inject(this)` keeps working. Then move screens one at a time to `@AndroidEntryPoint` and `@HiltViewModel`, converting old activity subcomponents into modules installed in `ActivityComponent`, and replacing the custom ViewModel factory map. Custom components with no Hilt equivalent (a session) become `@DefineComponent`s.

Keep the app shippable after each step, migrate tests to `@TestInstallIn` as their screens move, and track build time and APK method count, since both change. Delete the legacy component only when nothing references it.

> [!SENIOR]
> Frame it as a programme, not a refactor: a short written plan with the order of modules, an owner per feature, a lint or grep check that stops new code using the legacy component, and a weekly measure (screens migrated, legacy entry points remaining, build time). That is what lets a migration finish instead of leaving two DI systems in the codebase for years.

### Q19. How do you organise Hilt in a 50-module app so features stay independent?

Each feature's `:impl` module contains its own `@Module @InstallIn(...)` classes binding its `:api` interfaces to `internal` implementations, so the app module never lists features; adding a Gradle dependency is enough, because Hilt aggregates every module on the app's classpath. Cross-feature extension points (deep-link handlers, initialisers, settings entries) are multibindings declared once in a core module with `@Multibinds`.

Rules I enforce: `:impl` modules never depend on other `:impl` modules; `SingletonComponent` modules in core are reviewed by owners because everything sees them; qualifiers are defined next to the API they qualify; and each feature has a test module with `@TestInstallIn` fakes. Build time is watched per module, since a feature that triggers large processing rounds slows everyone.

## Problem solving

### Problem 1: Fix the graph

This Hilt code has three wiring mistakes that fail the build as soon as an entry point needs `SessionTimer`. Identify each and fix the code.

```kotlin
interface Clock { fun now(): Long }
class SystemClock : Clock { override fun now() = System.currentTimeMillis() }

@Module @InstallIn(SingletonComponent::class)
abstract class TimeModule {
    @Binds abstract fun clock(impl: SystemClock): Clock
}

@Module @InstallIn(SingletonComponent::class)
object DispatcherModule {
    @Provides fun io(): CoroutineDispatcher = Dispatchers.IO
    @Provides fun default(): CoroutineDispatcher = Dispatchers.Default
}

@ActivityScoped
class ScreenTracker @Inject constructor(@ActivityContext private val context: Context)

@Singleton
class SessionTimer @Inject constructor(
    private val clock: Clock,
    private val dispatcher: CoroutineDispatcher,
    private val tracker: ScreenTracker,
)
```

#### Solution

1. **MissingBinding for `SystemClock`**: `@Binds` maps `Clock` to `SystemClock`, but nothing tells Dagger how to build `SystemClock`. Add `@Inject constructor()`.
2. **DuplicateBindings for `CoroutineDispatcher`**: two unqualified providers of the same type. Add qualifiers.
3. **IncompatiblyScopedBindings**: the `@Singleton` `SessionTimer` depends on `@ActivityScoped ScreenTracker`. The singleton must not capture an Activity-bound object. (Dagger may also report `@ActivityContext Context` as missing here: same mistake, because that binding exists only from `ActivityComponent` down.) The timer probably needs to notify the UI, so invert the dependency: the timer exposes a flow and the Activity-scoped tracker observes it.

```kotlin
import android.content.Context
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ActivityContext
import dagger.hilt.android.scopes.ActivityScoped
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Qualifier
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

interface Clock { fun now(): Long }
class SystemClock @Inject constructor() : Clock {            // fix 1
    override fun now() = System.currentTimeMillis()
}

@Module @InstallIn(SingletonComponent::class)
abstract class TimeModule {
    @Binds abstract fun clock(impl: SystemClock): Clock
}

@Qualifier @Retention(AnnotationRetention.BINARY) annotation class IoDispatcher
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class DefaultDispatcher

@Module @InstallIn(SingletonComponent::class)
object DispatcherModule {
    @Provides @IoDispatcher fun io(): CoroutineDispatcher = Dispatchers.IO            // fix 2
    @Provides @DefaultDispatcher fun default(): CoroutineDispatcher = Dispatchers.Default
}

@Singleton
class SessionTimer @Inject constructor(
    private val clock: Clock,
    @DefaultDispatcher private val dispatcher: CoroutineDispatcher,
) {
    private val _expired = MutableSharedFlow<Long>(extraBufferCapacity = 1)
    val expired: SharedFlow<Long> = _expired.asSharedFlow()   // fix 3: UI observes, timer never holds UI
    fun markExpired() { _expired.tryEmit(clock.now()) }
}

@ActivityScoped
class ScreenTracker @Inject constructor(
    @ActivityContext private val context: Context,
    private val timer: SessionTimer,           // narrower scope depending on wider scope: fine
)
```

The direction of the last fix is the general rule: shorter-lived objects may depend on longer-lived ones, never the reverse. Communication from long-lived to short-lived goes through observable state or events.

### Problem 2: A plugin-style settings screen across feature modules

The settings screen must list entries contributed by any feature module (notifications, privacy, orders), sorted by a priority, without the settings module depending on any feature. Some entries are only present in certain builds. Design it with Hilt.

#### Solution

Declare the contract and an empty-safe set in the settings `:api` module; each feature contributes with `@IntoSet`; the settings ViewModel injects the set.

```kotlin
// :feature:settings:api
interface SettingsEntry {
    val id: String
    val titleRes: Int
    val priority: Int                       // lower appears first
    fun isVisible(): Boolean = true
    fun onClick(navigator: SettingsNavigator)
}
interface SettingsNavigator { fun navigate(route: Any) }

// :feature:settings:impl
@Module
@InstallIn(SingletonComponent::class)
interface SettingsDeclarations {
    @Multibinds fun entries(): Set<SettingsEntry>   // valid even if no feature contributes
}

@HiltViewModel
class SettingsViewModel @Inject constructor(
    entries: Set<@JvmSuppressWildcards SettingsEntry>,
) : ViewModel() {
    val visibleEntries: List<SettingsEntry> =
        entries.filter { it.isVisible() }.sortedWith(compareBy({ it.priority }, { it.id }))
}

// :feature:orders:impl (only in builds that include orders)
class OrdersSettingsEntry @Inject constructor(
    private val flags: FeatureFlags,
) : SettingsEntry {
    override val id = "orders"
    override val titleRes = R.string.settings_orders
    override val priority = 30
    override fun isVisible() = flags.isEnabled("orders_settings")
    override fun onClick(navigator: SettingsNavigator) = navigator.navigate(OrdersSettingsRoute)
}

@Module
@InstallIn(SingletonComponent::class)
abstract class OrdersSettingsModule {
    @Binds @IntoSet abstract fun entry(impl: OrdersSettingsEntry): SettingsEntry
}
```

Why this design: the settings module depends on no feature; builds that omit `:feature:orders:impl` simply contribute nothing; `@Multibinds` makes the empty case legal; sorting by `(priority, id)` gives a deterministic order when priorities tie. Entries are constructed when the ViewModel is created, which is fine for a handful of lightweight objects. With many or heavy entries, note that Dagger does not support `Set<Provider<T>>` for set multibindings, so the alternative is a `Map<String, @JvmSuppressWildcards Provider<SettingsEntry>>` with `@IntoMap @StringKey`, constructing entries only when needed. Sorting is O(n log n) in the number of entries, negligible here.

### Problem 3: Write what Dagger generates

Without Dagger, hand-write the code Dagger would generate for this graph, including correct singleton behaviour under concurrent access:

```kotlin
@Singleton class Db @Inject constructor()
class Dao @Inject constructor(db: Db)
class Repo @Inject constructor(dao: Dao, db: Db)
@Singleton @Component interface AppComponent { fun repo(): Repo }
```

#### Solution

```kotlin
import javax.inject.Provider

class Db
class Dao(val db: Db)
class Repo(val dao: Dao, val db: Db)

// Equivalent of dagger.internal.DoubleCheck: memoises a provider, thread-safe
class DoubleCheck<T : Any>(private var delegate: Provider<T>?) : Provider<T> {
    @Volatile private var instance: Any? = UNINITIALIZED

    override fun get(): T {
        var result = instance
        if (result === UNINITIALIZED) {
            synchronized(this) {
                result = instance
                if (result === UNINITIALIZED) {
                    result = delegate!!.get()
                    instance = result
                    delegate = null              // allow the factory graph to be collected
                }
            }
        }
        @Suppress("UNCHECKED_CAST")
        return result as T
    }

    private companion object { val UNINITIALIZED = Any() }
}

// One factory per @Inject class, taking providers of its dependencies
class Db_Factory : Provider<Db> { override fun get() = Db() }
class Dao_Factory(private val db: Provider<Db>) : Provider<Dao> { override fun get() = Dao(db.get()) }
class Repo_Factory(private val dao: Provider<Dao>, private val db: Provider<Db>) : Provider<Repo> {
    override fun get() = Repo(dao.get(), db.get())
}

// The generated component wires the factories; scoped bindings are wrapped once
class DaggerAppComponent private constructor() : AppComponent {
    private val dbProvider: Provider<Db> = DoubleCheck(Db_Factory())   // @Singleton
    private val daoProvider: Provider<Dao> = Dao_Factory(dbProvider)   // unscoped
    private val repoProvider: Provider<Repo> = Repo_Factory(daoProvider, dbProvider)

    override fun repo(): Repo = repoProvider.get()

    companion object { fun create(): AppComponent = DaggerAppComponent() }
}

interface AppComponent { fun repo(): Repo }

fun main() {
    val c = DaggerAppComponent.create()
    val r1 = c.repo()
    val r2 = c.repo()
    check(r1 !== r2)               // Repo is unscoped: new each time
    check(r1.db === r2.db)         // Db is a singleton within this component
    check(r1.dao.db === r1.db)     // the same Db flows into Dao and Repo
    check(DaggerAppComponent.create().repo().db !== r1.db) // another component, another "singleton"
}
```

Explanation: every `@Inject` class becomes a factory over providers; the component creates the provider graph once and wraps scoped bindings in `DoubleCheck`, which uses double-checked locking on a volatile field so concurrent first calls create exactly one instance. Each `get()` on an unscoped binding is a chain of constructor calls, O(size of the subgraph). The last check shows why "singleton" means "one per component". Real Dagger output differs in details (static `create` methods, `fastInit` switching providers in Hilt), but the structure is the same, and being able to write it is the clearest proof you understand what the annotations do.

## Recap

- Dagger validates the whole graph at build time and generates factories and a component that call constructors directly; graph errors are build errors.
- Bindings come from `@Inject` constructors, `@Provides` (code you must run, in `object` modules) and `@Binds` (interface to implementation, no generated factory, preferred).
- A scope means one instance per component instance via `DoubleCheck`; `@Singleton` is app-wide in Hilt only because `SingletonComponent` is created once. Unscoped is the default; `@Reusable` trades identity for cheaper caching.
- Subcomponents share the parent graph (Hilt hierarchy, session scopes); component dependencies expose only provision methods (dynamic features, libraries).
- Qualifiers distinguish same-typed bindings; multibindings (`@IntoSet`, `@IntoMap`, `@Multibinds`) build plugin architectures; assisted injection mixes graph and runtime values.
- Hilt components: Singleton, ActivityRetained, ViewModel, Activity, Fragment, View, ViewWithFragment, Service. ViewModels cannot see Activity-scoped bindings by design.
- `@AndroidEntryPoint` works through a generated superclass that injects in `super.onCreate` (Fragments in `onAttach`); `@HiltViewModel` uses `SavedStateHandle` or assisted factories; `hiltViewModel()` lives in `hilt-lifecycle-viewmodel-compose` since androidx.hilt 1.3.0.
- Entry points and custom components cover framework edges and extra lifetimes; keep entry points out of business logic.
- Testing: plain constructors for unit tests; `@HiltAndroidTest`, `@TestInstallIn` for suite-wide fakes, `@BindValue` and `@UninstallModules` sparingly.
- Use KSP (stable from Dagger 2.60 with KSP 2.3.9), migrate all processors in a module together, prefer `@Binds`, and read errors from the dependency trace.
