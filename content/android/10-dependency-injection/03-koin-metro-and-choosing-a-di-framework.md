---
title: Koin, Other Frameworks & Choosing DI
summary: How Koin resolves dependencies at runtime, its scopes, annotations, compiler plugin and verification, the compile-time alternatives (Metro, kotlin-inject), and how to choose a DI approach for a team and a codebase.
level: senior
tags: [android, kotlin, dependency-injection, koin, metro, kotlin-inject, hilt, kmp, architecture]
checked: 2026-12-23
---

## Overview

Hilt is the default DI framework in Google's Android guidance, but it is not the only serious option. Many production apps run on **Koin**, Kotlin Multiplatform projects often cannot use Hilt at all, and since 2025 a new generation of **compiler-plugin DI** (Metro, and Koin's own compiler plugin) has changed the trade-offs that interviewers used to recite.

This page covers:

- **Koin**: its DSL, how resolution works at runtime, scopes, parameters, ViewModels, Compose and KMP support, Koin Annotations, the Koin compiler plugin and `verify()`.
- **Compile-time alternatives**: Metro (stable 1.x since April 2026) and kotlin-inject.
- **Choosing**: a comparison table and a decision process for a team, including migration between frameworks.

Interviewers ask about this because "which DI framework and why" is a classic senior judgement question. A weak answer is tribal ("Koin is a service locator, so it is bad" or "Hilt is too complex"). A strong answer names the mechanism (runtime registry versus generated code), the failure mode (crash at runtime versus error at build time), the costs (build time, startup, learning curve, KMP reach) and what the team and codebase actually need.

> [!NOTE]
> DI principles (constructor versus field injection, service locator versus DI, manual DI with an `AppContainer`) live in **Dependency Injection Principles**, and the Dagger graph and Hilt in **Dagger & Hilt**. This page refers to them briefly and focuses on the alternatives and the choice.

## How it works under the hood

### Koin in one picture

Koin is a **runtime container**. You describe definitions in a Kotlin DSL, `startKoin` loads them into a registry, and every `get()` looks up a definition by type (plus optional qualifier and scope) and runs its lambda. There is no annotation processing in the classic DSL, no generated code, and no build-time graph.

```mermaid
flowchart LR
  A["module DSL: single, factory, viewModel, scoped"] --> B["startKoin loads modules"]
  B --> C["InstanceRegistry: map of type plus qualifier plus scope to factory"]
  D["get or inject or koinViewModel"] --> C
  C --> E["InstanceFactory: Single, Factory or Scoped"]
  E --> F["runs the definition lambda, which calls get for its own parameters"]
```

Key consequences:

| Property | What it means in practice |
| --- | --- |
| Resolution at runtime | A missing definition is a `NoDefinitionFoundException` (`NoBeanDefFoundException` in older versions; wrapped in `InstanceCreationException` when it is a nested dependency) when that code path first runs, not a build error |
| No code generation (DSL) | Near-zero build-time cost, no kapt or KSP, fast incremental builds |
| Lookup cost per `get()` | A map lookup and a lambda call. Small, but it adds up in deep graphs created on the main thread during startup |
| Pure Kotlin | Works in common code for Kotlin Multiplatform (Android, iOS, desktop, web) |
| The registry is global by default | `startKoin` sets a global `KoinApplication`; tests must stop it between runs |

### Definitions and their lifetimes

| DSL | Lifetime | Typical use |
| --- | --- | --- |
| `single { }` / `singleOf(::T)` | One instance per Koin application, created lazily on first `get()` (eagerly with `createdAtStart = true`) | `OkHttpClient`, `Retrofit`, database, repositories |
| `factory { }` / `factoryOf(::T)` | New instance on every `get()` | Use cases, mappers, short-lived helpers |
| `scoped { }` / `scopedOf(::T)` | One instance per scope instance, dropped when the scope closes | Per-session or per-flow state |
| `viewModel { }` / `viewModelOf(::T)` | Created through the `ViewModelProvider` of the owner, so it follows the `ViewModelStore` (survives configuration changes) | Every ViewModel |
| `worker { }` / `workerOf(::T)` | Created by Koin's `WorkerFactory` | WorkManager workers |

The `...Of(::T)` forms (`singleOf`, `factoryOf`, `viewModelOf`) take a constructor reference and call `get()` for each parameter for you. They are shorter and keep definitions in step with constructors, because adding a parameter no longer needs a DSL edit.

### How a `get()` resolves

```mermaid
sequenceDiagram
  participant Caller
  participant Scope as Koin Scope
  participant Reg as InstanceRegistry
  participant Fac as InstanceFactory
  Caller->>Scope: get UserRepository, qualifier null
  Scope->>Reg: resolve index key for type and qualifier and scope
  alt found in this scope
    Reg->>Fac: SingleInstanceFactory
    Fac-->>Caller: cached instance or run lambda once
  else not found
    Scope->>Scope: try linked parent scopes then root scope
    Scope-->>Caller: NoDefinitionFoundException
  end
```

A `single` is created under a lock the first time it is requested, so two threads cannot create two instances. A `factory` runs its lambda every time. A `scoped` definition is cached inside the `Scope` object that requested it.

### Scopes

Koin has a **root scope** (holding `single` and `factory` definitions) and any number of **scope instances** created from a scope qualifier. A scope instance has an id, holds its own `scoped` instances and can be linked to other scopes for fallback resolution. It lives until you call `close()`.

```mermaid
flowchart TD
  Root["Root scope: singles and factories"] --> S1["Scope id session-42, qualifier SessionScope"]
  Root --> S2["Scope for CheckoutActivity instance"]
  S1 --> X1["scoped SessionCache"]
  S2 --> X2["scoped CheckoutState"]
  S2 -->|"falls back to"| Root
```

Android helpers tie scopes to lifecycles: `activityScope()`, `fragmentScope()` and `activityRetainedScope()` create a scope for the component and close it at the right lifecycle event. Archetype scopes (`activityScope { }`, `fragmentScope { }`, `viewModelScope { }` in the DSL) let you declare definitions once for every Activity, Fragment or ViewModel scope rather than per class.

### Parameters

Some values only exist at the call site: an item id, a `SavedStateHandle`, a `WorkerParameters`. Koin passes them through `parametersOf(...)`:

```kotlin
viewModel { (itemId: String) -> ItemViewModel(itemId, get()) }

// at the call site
val vm: ItemViewModel = koinViewModel { parametersOf(itemId) }
```

`SavedStateHandle` is injected automatically into ViewModels declared with `viewModel` or `viewModelOf`, because Koin builds them through a `ViewModelProvider` factory that has access to the creation extras.

### Koin Annotations and the Koin compiler plugin

Koin also offers an annotation layer:

- **Koin Annotations**: you annotate classes with `@Single`, `@Factory`, `@KoinViewModel`, `@Named` and group them with `@Module` and `@ComponentScan`. Originally a KSP processor generated the DSL modules, with an optional compile-time configuration check. That processor is now deprecated in favour of the compiler plugin; the annotations stay.
- **Koin compiler plugin**: a native K2 compiler plugin (1.x line, released alongside Koin 4.2) that processes the annotations and DSL calls during compilation, so there is no KSP step and no generated sources to manage. It checks the full graph at each entry point such as `startKoin` or `@KoinApplication` and reports missing or mismatched dependencies at build time. Library modules with no entry point get no graph diagnostics of their own.

Either way you still get a **runtime registry**. What changes is how definitions are written and when missing bindings are caught. That is the most important nuance in a 2026 Koin discussion: the old line "Koin only fails at runtime" is now only true of the plain DSL without verification.

### `verify()`: checking modules in a unit test

`koin-test` provides `Module.verify()`, which walks every definition, reads its constructor parameter types by reflection, and checks that each type has a definition reachable from the module (including modules pulled in with `includes`). It runs as a plain JVM unit test, without starting Koin or creating instances. Types that come from outside the graph (`Context`, `SavedStateHandle`, `WorkerParameters`) are listed in `extraTypes`, and parameters passed with `parametersOf` are declared with `injectedParameters(definition<T>(ParamType::class))` or marked `@InjectedParam` in the constructor.

It replaced the older `checkModules()`, which started a real Koin instance and created every definition, needing mocks for Android types.

### Compile-time DI: Metro and kotlin-inject

The alternative design is to resolve the graph **when compiling** and generate plain Kotlin that calls constructors directly.

| Aspect | Runtime container (Koin DSL) | Compile-time graph (Dagger, Metro, kotlin-inject) |
| --- | --- | --- |
| When a missing binding is found | When the code path runs, or in a `verify()` test | Build fails |
| What runs in production | Map lookups and lambdas | Generated factories, direct constructor calls |
| Build cost | Almost none | Code generation and graph validation on every build that touches the graph |
| Multiplatform | Yes | Metro and kotlin-inject yes, Dagger and Hilt JVM/Android only |
| Debugging | Read the DSL; stack traces through Koin | Read generated code; long error messages for graph problems |

**Metro** (by Zac Sweers, first stable release 1.0.0 on 27 April 2026) is a compile-time DI framework implemented as a Kotlin **compiler plugin** (FIR and IR), so it needs neither kapt nor KSP. It combines Dagger's graph model, Anvil's cross-module contribution model (`@ContributesTo`, `@ContributesBinding`, `@ContributesIntoMap`) and kotlin-inject's Kotlin-first API, supports all Kotlin Multiplatform targets, and has interop features for migrating incrementally from Dagger or kotlin-inject. Because it is a compiler plugin, each Metro release supports a specific range of Kotlin versions, which you must check when upgrading Kotlin.

**kotlin-inject** (by Eva Tatarka) is a compile-time DI library based on **KSP**, multiplatform, with a small API: `@Component` abstract classes, `@Inject` constructors, `@Provides` functions and user-defined scope annotations. It is still on a 0.x version line. `kotlin-inject-anvil` adds Anvil-style contributions on top of it. Several teams that adopted it for KMP are now evaluating Metro, which offers a similar model with no KSP step.

```mermaid
flowchart LR
  subgraph Compile["Compile time"]
    S["Annotated Kotlin sources"] --> P["Metro compiler plugin, or KSP for kotlin-inject"]
    P --> V["Graph validation: missing, duplicate, cycle, scope errors"]
    V --> G["Generated graph code"]
  end
  subgraph Run["Runtime"]
    G --> R["createGraph or create: direct constructor calls"]
  end
```

### Where Hilt fits in the comparison

Hilt (covered in its own topic) is Dagger plus a fixed set of Android components (`SingletonComponent`, `ActivityRetainedComponent`, `ViewModelComponent`, `ActivityComponent` and others), Gradle plugin bytecode transformation for `@AndroidEntryPoint`, and Jetpack integrations (`@HiltViewModel`, `@HiltWorker`, `hiltViewModel()`). It runs on KSP or kapt (kapt is in maintenance; use KSP in new code). It is Android and JVM only, which is the main reason KMP codebases look elsewhere.

## Code examples

### A complete Koin setup for an Android app

```kotlin
// build.gradle.kts (app), using a version catalog
dependencies {
    implementation(platform(libs.koin.bom))
    implementation(libs.koin.android)            // io.insert-koin:koin-android
    implementation(libs.koin.androidx.compose)   // koinViewModel(), koinInject()
    implementation(libs.koin.androidx.workmanager)
    testImplementation(libs.koin.test.junit4)
}
```

```kotlin
// di/NetworkModule.kt
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import org.koin.core.qualifier.named
import org.koin.dsl.module
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import java.util.concurrent.TimeUnit

val networkModule = module {
    single {
        Json { ignoreUnknownKeys = true; explicitNulls = false }
    }

    single {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .addInterceptor(get<AuthInterceptor>())          // resolved from the graph
            .apply {
                if (BuildConfig.DEBUG) {
                    addInterceptor(HttpLoggingInterceptor().setLevel(HttpLoggingInterceptor.Level.BASIC))
                }
            }
            .build()
    }

    single {
        Retrofit.Builder()
            .baseUrl(get<String>(named("baseUrl")))           // qualified String
            .client(get())
            .addConverterFactory(get<Json>().asConverterFactory("application/json".toMediaType()))
            .build()
    }

    single { get<Retrofit>().create(UserApi::class.java) }
    single(named("baseUrl")) { "https://api.example.com/" }
}
```

```kotlin
// di/DataModule.kt
import androidx.room.Room
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import org.koin.android.ext.koin.androidContext
import org.koin.core.module.dsl.factoryOf
import org.koin.core.module.dsl.singleOf
import org.koin.core.qualifier.named
import org.koin.dsl.bind
import org.koin.dsl.module

val dataModule = module {
    single<CoroutineDispatcher>(named("io")) { Dispatchers.IO }

    single {
        Room.databaseBuilder(androidContext(), AppDatabase::class.java, "app.db").build()
    }
    single { get<AppDatabase>().userDao() }

    // Constructor reference: Koin calls get() for every parameter.
    singleOf(::AuthInterceptor)
    single { TokenStore(androidContext()) }

    // Bind an implementation to its interface.
    singleOf(::OfflineFirstUserRepository) bind UserRepository::class

    factoryOf(::ObserveUserUseCase)
}

class OfflineFirstUserRepository(
    private val api: UserApi,
    private val dao: UserDao,
) : UserRepository { /* ... */ }
```

Note that `OfflineFirstUserRepository` knows nothing about Koin. Its dependencies arrive through the constructor, exactly as they would with Hilt or manual DI. Keeping Koin calls (`get()`, `inject()`) out of your classes is what keeps a Koin codebase honest: the container is used at the edges only.

```kotlin
// di/FeatureModules.kt
import org.koin.core.module.dsl.viewModel
import org.koin.core.module.dsl.viewModelOf
import org.koin.dsl.module
import org.koin.androidx.workmanager.dsl.workerOf

val profileModule = module {
    viewModelOf(::ProfileViewModel)                  // SavedStateHandle injected if in the constructor
    viewModel { (userId: String) -> UserDetailViewModel(userId, get()) }
    workerOf(::ProfileSyncWorker)
}

val appModule = module {
    includes(networkModule, dataModule, profileModule)
}
```

```kotlin
// App.kt
import android.app.Application
import org.koin.android.ext.koin.androidContext
import org.koin.android.ext.koin.androidLogger
import org.koin.androidx.workmanager.koin.workManagerFactory
import org.koin.core.context.startKoin
import org.koin.core.logger.Level

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        startKoin {
            androidLogger(if (BuildConfig.DEBUG) Level.INFO else Level.NONE)
            androidContext(this@App)
            workManagerFactory()      // Koin's WorkerFactory; disable the default WorkManager initializer
            modules(appModule)
        }
    }
}
```

### Consuming from Compose, Activities and workers

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.koin.compose.koinInject
import org.koin.compose.viewmodel.koinViewModel
import org.koin.core.parameter.parametersOf

@Composable
fun ProfileRoute(
    viewModel: ProfileViewModel = koinViewModel(),   // default argument keeps the screen testable
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    ProfileScreen(state = state, onRefresh = viewModel::refresh)
}

@Composable
fun UserDetailRoute(userId: String) {
    // Parameters flow into the viewModel { (userId: String) -> ... } definition.
    val viewModel: UserDetailViewModel = koinViewModel { parametersOf(userId) }
    // koinInject for a non-ViewModel dependency, such as an image loader.
    val imageLoader: coil3.ImageLoader = koinInject()
    UserDetailScreen(viewModel, imageLoader)
}
```

```kotlin
import androidx.appcompat.app.AppCompatActivity
import org.koin.android.ext.android.inject
import org.koin.androidx.viewmodel.ext.android.viewModel

class LegacySettingsActivity : AppCompatActivity() {
    // Field injection is unavoidable here: the system creates the Activity.
    private val analytics: Analytics by inject()
    private val viewModel: SettingsViewModel by viewModel()
}
```

```kotlin
import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import java.io.IOException
import retrofit2.HttpException

// Constructor injection works for workers once workManagerFactory() is installed.
class ProfileSyncWorker(
    context: Context,
    params: WorkerParameters,
    private val repository: UserRepository,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        repository.sync()
        Result.success()
    } catch (e: IOException) {
        Result.retry()
    } catch (e: HttpException) {       // not an IOException; runCatching would also swallow cancellation
        if (e.code() >= 500) Result.retry() else Result.failure()
    }
}
```

> [!TIP]
> Make `koinViewModel()` a **default argument** of the route composable and pass plain state and lambdas to the screen composable below it. Previews and Compose UI tests then render the screen without starting Koin at all.

### Scopes: a session scope and an Activity scope

```kotlin
import org.koin.core.qualifier.named
import org.koin.core.scope.Scope
import org.koin.dsl.module
import org.koin.core.component.KoinComponent

// A user session that must be torn down on logout.
val sessionModule = module {
    scope(named("session")) {
        scoped { SessionCache() }
        scoped { CartRepository(get(), get()) }   // resolves api from the root scope
    }
}

class SessionManager : KoinComponent {
    private var scope: Scope? = null

    fun onLogin(userId: String) {
        // Scope id makes it addressable; qualifier selects the definitions.
        scope?.close()      // a second login must not leak the old scope; a duplicate id would throw
        scope = getKoin().createScope("session-$userId", named("session"))
    }

    fun cartRepository(): CartRepository =
        checkNotNull(scope) { "No active session" }.get()

    fun onLogout() {
        scope?.close()      // drops SessionCache and CartRepository instances
        scope = null
    }
}
```

```kotlin
import androidx.appcompat.app.AppCompatActivity
import org.koin.android.ext.android.inject
import org.koin.android.scope.AndroidScopeComponent
import org.koin.androidx.scope.activityScope
import org.koin.core.scope.Scope
import org.koin.dsl.module

val checkoutModule = module {
    scope<CheckoutActivity> {
        scoped { CheckoutState() }               // one per CheckoutActivity instance
    }
}

class CheckoutActivity : AppCompatActivity(), AndroidScopeComponent {
    // Created on first access, closed automatically in onDestroy.
    override val scope: Scope by activityScope()
    private val state: CheckoutState by inject()
}
```

> [!WARNING]
> An `activityScope()` is closed in `onDestroy`, which includes configuration changes when the Activity is recreated. Anything that must survive rotation belongs in a ViewModel or in `activityRetainedScope()`, not in a plain Activity scope.

### Koin Annotations

```kotlin
import org.koin.core.annotation.ComponentScan
import org.koin.core.annotation.Factory
import org.koin.core.annotation.InjectedParam
import org.koin.core.annotation.KoinViewModel
import org.koin.core.annotation.Module
import org.koin.core.annotation.Named
import org.koin.core.annotation.Single

@Module
@ComponentScan("com.example.profile")   // picks up annotated classes in this package
class ProfileModule

@Single                                   // binds to its supertypes (UserRepository) by default
class OfflineFirstUserRepository(
    private val api: UserApi,
    private val dao: UserDao,
    @Named("io") private val io: kotlinx.coroutines.CoroutineDispatcher,
) : UserRepository

@Factory
class ObserveUserUseCase(private val repository: UserRepository)

@KoinViewModel
class UserDetailViewModel(
    @InjectedParam private val userId: String,   // supplied with parametersOf at the call site
    private val observeUser: ObserveUserUseCase,
) : androidx.lifecycle.ViewModel()
```

With the older, now deprecated KSP processor you load the generated module (`startKoin { modules(ProfileModule().module) }`, where `.module` is a generated extension, and `@KoinViewModel` used to live in `org.koin.android.annotation`). With the Koin compiler plugin there is no `.module` extension: you annotate a class with `@KoinApplication`, call `startKoin<MyKoinApp>()`, and the graph is checked at that entry point.

### Verifying the graph in a JVM unit test

```kotlin
import android.content.Context
import androidx.lifecycle.SavedStateHandle
import androidx.work.WorkerParameters
import org.junit.Test
import org.koin.test.verify.definition
import org.koin.test.verify.injectedParameters
import org.koin.test.verify.verify

class KoinGraphTest {

    @Test
    fun `app module graph is complete`() {
        appModule.verify(
            // Types the graph receives from outside rather than defines.
            extraTypes = listOf(
                Context::class,
                SavedStateHandle::class,
                WorkerParameters::class,
            ),
            // Values passed with parametersOf at the call site.
            injections = injectedParameters(
                definition<UserDetailViewModel>(String::class),
            ),
        )
    }
}
```

Run it in CI on every pull request. It catches the most common Koin production crash (a new constructor parameter with no definition) in milliseconds and without an emulator. It does not catch everything. It matches by type and ignores qualifiers, so a wrong or missing qualifier passes if any definition of that type exists; it never sees the implementation's constructor in `single<UserRepository> { OfflineFirstUserRepository(get(), get()) }`, because the definition's type is the interface; and scope mistakes (a `single` that needs a `scoped` definition) slip through, so keep one instrumented smoke test that launches the main screens.

### Testing with Koin: replacing definitions

```kotlin
import org.junit.Rule
import org.junit.Test
import org.koin.dsl.module
import org.koin.test.KoinTest
import org.koin.test.KoinTestRule
import org.koin.test.inject

class ProfileFlowTest : KoinTest {

    private val fakeRepository = FakeUserRepository()

    @get:Rule
    val koinRule = KoinTestRule.create {
        // Production modules first, then an override module: later definitions win
        // when overrides are allowed (the default in Koin 3.1+).
        modules(appModule, module { single<UserRepository> { fakeRepository } })
    }

    private val useCase: ObserveUserUseCase by inject()

    @Test
    fun `use case reads from the fake`() { /* ... */ }
}
```

For **ViewModel unit tests you do not need Koin at all**: construct the ViewModel with fakes directly. Koin in tests is for integration tests that exercise wiring, and for instrumented tests that need to swap a definition under a real Activity.

### The same graph with Metro

```kotlin
// build.gradle.kts
plugins {
    id("com.android.application")
    id("dev.zacsweers.metro")       // compiler plugin, no kapt or KSP
}
```

```kotlin
import android.app.Application
import dev.zacsweers.metro.AppScope
import dev.zacsweers.metro.BindingContainer
import dev.zacsweers.metro.ContributesBinding
import dev.zacsweers.metro.ContributesTo
import dev.zacsweers.metro.DependencyGraph
import dev.zacsweers.metro.Inject
import dev.zacsweers.metro.Provides
import dev.zacsweers.metro.SingleIn
import dev.zacsweers.metro.createGraphFactory
import okhttp3.OkHttpClient
import retrofit2.Retrofit

@DependencyGraph(AppScope::class)
interface AppGraph {
    val userRepository: UserRepository

    @DependencyGraph.Factory
    fun interface Factory {
        // @Provides on a factory parameter adds an instance to the graph.
        fun create(@Provides application: Application): AppGraph
    }
}

// Contributed from any module that is on the classpath of the graph.
@ContributesTo(AppScope::class)
@BindingContainer
object NetworkBindings {
    @Provides
    @SingleIn(AppScope::class)
    fun okHttp(): OkHttpClient = OkHttpClient.Builder().build()

    @Provides
    @SingleIn(AppScope::class)
    fun retrofit(client: OkHttpClient): Retrofit =
        Retrofit.Builder().baseUrl("https://api.example.com/").client(client).build()

    @Provides
    fun userApi(retrofit: Retrofit): UserApi = retrofit.create(UserApi::class.java)
}

@SingleIn(AppScope::class)
@ContributesBinding(AppScope::class)      // binds to UserRepository without a @Binds line
@Inject
class OfflineFirstUserRepository(
    private val api: UserApi,
    private val dao: UserDao,
) : UserRepository

class App : Application() {
    val graph: AppGraph by lazy { createGraphFactory<AppGraph.Factory>().create(this) }
}
```

If `UserDao` has no binding, the build fails with an error naming the missing type and the path that requested it. That is the core difference from the Koin DSL: the same mistake is a compile error.

### ViewModels with a compile-time graph (map multibinding)

Compile-time frameworks create ViewModels through a `ViewModelProvider.Factory` backed by a **map multibinding**. Metro ships a ready-made integration in its `metrox-viewmodel` artifacts; the hand-written version below shows the mechanism.

```kotlin
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewmodel.CreationExtras
import dev.zacsweers.metro.AppScope
import dev.zacsweers.metro.ContributesIntoMap
import dev.zacsweers.metro.Inject
import dev.zacsweers.metro.MapKey
import kotlin.reflect.KClass

@MapKey
annotation class ViewModelKey(val value: KClass<out ViewModel>)

@ContributesIntoMap(AppScope::class)
@ViewModelKey(ProfileViewModel::class)
@Inject
class ProfileViewModel(private val repository: UserRepository) : ViewModel()

@Inject
class GraphViewModelFactory(
    private val providers: Map<KClass<out ViewModel>, () -> ViewModel>,   // Metro prefers () -> T to its Provider<T>
) : ViewModelProvider.Factory {
    override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
        val provider = providers[modelClass.kotlin]
            ?: error("No ViewModel bound for ${modelClass.name}")
        @Suppress("UNCHECKED_CAST")
        return provider() as T
    }
}
```

A ViewModel that also needs `SavedStateHandle` or a navigation argument uses **assisted injection** (`@AssistedInject` with an `@AssistedFactory`), the same idea as in Dagger.

### kotlin-inject for comparison

```kotlin
import me.tatarka.inject.annotations.Component
import me.tatarka.inject.annotations.Inject
import me.tatarka.inject.annotations.Provides
import me.tatarka.inject.annotations.Scope

@Scope
annotation class AppScope

@AppScope
@Component
abstract class AppComponent(
    @get:Provides val application: android.app.Application,
) {
    abstract val userRepository: UserRepository

    @AppScope
    @Provides
    fun okHttp(): okhttp3.OkHttpClient = okhttp3.OkHttpClient.Builder().build()

    // Binding an implementation: an extension provider that returns the interface.
    @Provides
    fun OfflineFirstUserRepository.bind(): UserRepository = this
}

@Inject
class OfflineFirstUserRepository(private val api: UserApi, private val dao: UserDao) : UserRepository

// Generated by KSP:
// val component = AppComponent::class.create(application)
```

### Hiding the framework behind a feature entry point

Whatever the framework, feature modules can avoid depending on it directly. A feature exposes a plain Kotlin "dependencies" interface and a constructor, and only the app module knows which container fills it.

```kotlin
// :feature:profile (no DI framework dependency)
interface ProfileDependencies {
    val userRepository: UserRepository
    val analytics: Analytics
}

class ProfileFeature(private val deps: ProfileDependencies) {
    fun viewModelFactory(userId: String) = viewModelFactory {
        initializer { UserDetailViewModel(userId, deps.userRepository, deps.analytics) }
    }
}

// :app with Koin
val profileFeatureModule = module {
    single<ProfileDependencies> {
        object : ProfileDependencies {
            override val userRepository: UserRepository = get()
            override val analytics: Analytics = get()
        }
    }
    single { ProfileFeature(get()) }
}
```

This costs a little boilerplate per feature and buys two things: feature modules compile without any DI plugin (faster builds, easier KMP), and a future switch of framework touches only the app module.

## Pitfalls and interview traps

> [!TRAP]
> **"Koin is not dependency injection, it is a service locator."** The honest answer: Koin's container is a service locator (a registry you query by type), but **how you use it** decides whether your classes see that. With constructor injection and `singleOf(::T)`, classes receive dependencies and never call `get()`; only the composition edges (Activities, composable routes, `startKoin`) touch Koin. Calling `get()` or `inject()` deep inside business classes is the service locator anti-pattern, in Koin or with Hilt's `EntryPoints`.

> [!TRAP]
> **"Koin only fails at runtime, so it is unsafe."** True for the plain DSL with no checks, but outdated as a blanket statement. `Module.verify()` in a unit test catches missing constructor dependencies before merge, and the Koin compiler plugin validates the graph at build time, qualifiers and scopes included. A senior answer says which of these the team uses and what it still misses (`verify()`: qualifiers and scope mistakes; the plugin: modules loaded dynamically after startup).

> [!TRAP]
> **"Koin is slow."** Resolution is a map lookup plus a lambda call. Early Koin versions had noticeably slower startup with large graphs, and later versions reworked the internals. The real cost is usually **what the definitions do** (building OkHttp, opening a database) on the main thread at startup, which hurts equally with Hilt. Measure with a Macrobenchmark before blaming the framework.

> [!TRAP]
> **"Compile-time DI has no runtime cost."** Generated factories still run constructors, double-checked locking for scoped bindings and provider indirection. It is cheaper than a registry lookup but not free, and the dominant cost is again the work inside constructors. The real advantage is correctness at build time, not speed.

> [!TRAP]
> **Using `single` for something with a shorter lifetime.** A `single` holding the current user's cart survives logout, and the next user sees the previous user's data. Per-session state belongs in a scope that is closed on logout, or in a session object that the repository clears explicitly.

> [!TRAP]
> **Injecting an Activity `Context` into a `single`.** A `single` that receives an Activity through `parametersOf(this)`, or through a setter, leaks that Activity for the life of the process. (A root-scope `single` cannot resolve something from an Activity scope: that `get()` fails at runtime.) Singletons get `androidContext()` (the Application) only.

> [!WARNING]
> **Forgetting `stopKoin()` between tests.** `startKoin` sets a global instance; a second call throws `KoinApplicationAlreadyStartedException`. Use `KoinTestRule` (or `stopKoin()` in `@After`), and in Robolectric tests make sure the test `Application` does not also call `startKoin`.

> [!WARNING]
> **Compiler-plugin DI and Kotlin upgrades.** Metro and the Koin compiler plugin hook into compiler internals, so each release supports a specific range of Kotlin versions. A Kotlin bump can be blocked until the plugin ships a compatible release. Put the plugin version next to the Kotlin version in the version catalog and upgrade them together.

> [!TRAP]
> **"We will switch DI frameworks in a sprint."** A DI migration touches every screen. The safe path is incremental: run both containers side by side, bridge one to the other, migrate feature by feature, and only remove the old one when nothing resolves from it. Teams that skip the bridge end up with a frozen half-migrated codebase.

## Interview questions

### Q1. How does Koin resolve a dependency, and how is that different from Dagger or Hilt?

Koin keeps a registry at runtime. `startKoin` loads modules written in a Kotlin DSL; each definition (`single`, `factory`, `scoped`, `viewModel`) is stored under a key made of its type, optional qualifier and scope. When code calls `get<UserRepository>()`, Koin looks up that key and runs the definition's lambda, which in turn calls `get()` for its own parameters. A `single` caches its result, a `factory` runs every time.

Dagger and Hilt do the same work at compile time: an annotation processor (KSP or kapt) reads `@Inject` constructors, `@Provides` and `@Binds`, validates the whole graph and generates factory classes that call constructors directly. At runtime there is no lookup by type, only generated code.

The trade-off follows from that. Koin has almost no build-time cost and works in Kotlin Multiplatform common code, but a missing definition surfaces when the code runs unless you verify the graph in tests or use the compiler plugin. Dagger fails the build on a missing binding but adds code generation time to every build that touches the graph.

### Q2. Explain `single`, `factory`, `scoped` and `viewModel` in Koin.

`single` creates one instance per Koin application, lazily on the first `get()` (or at startup with `createdAtStart = true`), under a lock so two threads cannot create two instances. Use it for `OkHttpClient`, `Retrofit`, the database and stateless repositories.

`factory` runs the lambda on every request. Use it for use cases, mappers and anything cheap and stateless where sharing buys nothing.

`scoped` creates one instance per **scope instance**. You create a scope (for a session, an Activity or a flow), resolve scoped definitions from it, and `close()` drops them. Use it for state with a defined lifetime shorter than the process.

`viewModel` (or `viewModelOf`) registers a ViewModel that is created through the owner's `ViewModelProvider`, so it lives in the `ViewModelStore` and survives configuration changes like any other ViewModel. What matters is how you fetch it: `koinViewModel()` and `by viewModel()` go through the `ViewModelStore`, while `get()`, `by inject()` or `koinInject()` on the same definition hand you a new instance outside it, which loses its state on recreation and is never cleared.

### Q3. Is Koin a service locator? Defend your answer.

Internally, yes: the container is a registry you query by type. Whether your **code** follows the service locator pattern depends on how you use it.

If classes declare dependencies in their constructors and definitions use `singleOf(::OfflineFirstUserRepository)`, the classes never see Koin. Only the edges (`startKoin`, `koinViewModel()` in a route composable, `by inject()` in an Activity the system creates) touch the container. That is dependency injection with a runtime container, and the classes are testable by constructing them with fakes.

If business classes implement `KoinComponent` and call `get()` inside methods, they hide their dependencies, which is the service locator anti-pattern: you cannot tell from the constructor what a class needs, and tests must start Koin to run them.

Hilt has the same escape hatch (`EntryPointAccessors`), so the anti-pattern is not unique to Koin. In code review I flag `KoinComponent` outside the app module and composition layer.

> [!SENIOR]
> A senior answer turns the label into a rule the team can enforce: "constructor injection everywhere, Koin calls only in the composition layer", backed by a lint or Konsist check that fails the build when a class outside `di/` or the app module implements `KoinComponent`.

### Q4. How do you catch missing Koin definitions before production?

Three layers.

First, a **`verify()` unit test** on the root module in CI. It reflects over constructor parameters of every definition and checks each type is defined, with `extraTypes` for `Context`, `SavedStateHandle` and `WorkerParameters`, and `injectedParameters` for values passed with `parametersOf`. It runs on the JVM in milliseconds.

Second, **compile-time checks** with the Koin compiler plugin, which validates the full graph, qualifiers and scopes included, at the `startKoin` or `@KoinApplication` entry point during compilation. (The older KSP processor has a smaller configuration check and is deprecated.)

Third, a small **instrumented smoke test** that launches the main destinations, because `verify()` misses qualifiers, scope mistakes and definitions typed as an interface, and the plugin cannot see modules loaded after startup or types marked `@Provided`.

The older `checkModules()` started Koin and instantiated every definition, which needed mocks for Android types; `verify()` replaced it for most uses.

### Q5. How do Koin scopes work, and how would you model a logged-in session?

A scope is a container of `scoped` instances with an id and a qualifier. You declare `scope(named("session")) { scoped { SessionCache() } }`, create an instance with `getKoin().createScope("session-$userId", named("session"))`, resolve from it, and call `close()` to drop everything it created. A scope falls back to the root scope for `single` and `factory` definitions and can be linked to other scopes.

For a session: a `SessionManager` creates the scope on login and closes it on logout. Session state (cart, user cache, per-user API client with that user's token) is `scoped`, so logout cannot leak the previous user's data into the next session. Screens get session objects from the manager's current scope, or a `scoped` definition is exposed through a `single` facade that reads the current scope.

The trap is lifetime mismatch: a `single` that holds a reference to a `scoped` object keeps it alive after `close()`, so session objects should only be referenced from other session-scoped objects or through the manager.

### Q6. How do you pass runtime arguments, such as an item id, to a ViewModel with Koin, Hilt and Metro?

With **Koin**, declare a parameter in the definition, `viewModel { (itemId: String) -> ItemViewModel(itemId, get()) }`, and pass it with `koinViewModel { parametersOf(itemId) }`. With Koin Annotations, mark the constructor parameter `@InjectedParam`. Navigation arguments can also come through `SavedStateHandle`, which Koin injects automatically.

With **Hilt**, either read the argument from `SavedStateHandle` (navigation puts arguments there; with type-safe routes, `savedStateHandle.toRoute<ItemRoute>()`), or use assisted injection: `@HiltViewModel(assistedFactory = ItemViewModel.Factory::class)` with an `@AssistedInject` constructor and `hiltViewModel<ItemViewModel, ItemViewModel.Factory> { it.create(itemId) }`.

With **Metro**, use `@AssistedInject` and an `@AssistedFactory`, or `SavedStateHandle` through the ViewModel integration.

The trade-off: `SavedStateHandle` survives process death and needs no extra plumbing for navigation arguments; explicit parameters are clearer for values that do not come from navigation. In both cases, do not pass the parameter into a `single`, where it would be shared by every screen.

### Q7. What are Koin Annotations and the Koin compiler plugin, and why would a team adopt them?

Koin Annotations let you write `@Single`, `@Factory`, `@KoinViewModel`, `@Named` and `@InjectedParam` on classes and group them with `@Module @ComponentScan`. Originally a KSP processor, now deprecated, generated the equivalent DSL modules, with an optional compile-time configuration check.

The Koin compiler plugin (1.x, released alongside Koin 4.2) moves this into a K2 compiler plugin: no KSP step, no generated source files to manage, and graph validation at compile time for each entry point (`startKoin` or `@KoinApplication`).

A team adopts them for two reasons. Annotations reduce DSL drift in large codebases (the definition sits on the class), and compile-time checking removes the main argument against Koin. The cost is a compiler plugin tied to Kotlin versions (upgrade them together) and a second way of declaring things if the codebase already has DSL modules, so pick one style per module.

### Q8. How does Koin work in Kotlin Multiplatform and Compose Multiplatform?

`koin-core` is multiplatform, so modules declared in `commonMain` define the shared graph (repositories, use cases, Ktor client, SQLDelight or Room KMP database). Platform modules provide `expect`/`actual` pieces such as a database driver or a settings store, often with a pattern like `expect val platformModule: Module`.

On Android you call `startKoin` in `Application` with `androidContext`. On iOS a small Kotlin helper (`fun initKoin()` exported to Swift) starts Koin at app launch, and Swift code gets shared objects through helper classes, because Swift cannot call Kotlin's reified `get<T>()` directly.

In Compose Multiplatform, `koinViewModel()` and `koinInject()` work in common composables, and Koin supports the multiplatform `androidx.lifecycle` ViewModel.

This is one of Koin's strongest arguments: Hilt and Dagger cannot run in common code. The compile-time alternatives for KMP are Metro and kotlin-inject.

### Q9. What is Metro and why did it get attention?

Metro is a compile-time dependency injection framework for Kotlin, implemented as a **compiler plugin** rather than an annotation processor. Its first stable release, 1.0.0, shipped on 27 April 2026.

It got attention because it addresses the specific pains of Dagger and Hilt in modern Kotlin codebases. There is no kapt or KSP step, so no separate processing round and no generated sources to compile again. It supports Kotlin Multiplatform targets, which Dagger does not. It includes Anvil-style aggregation (`@ContributesTo`, `@ContributesBinding`, `@ContributesIntoMap`), so a feature module can contribute bindings to the app graph without the app listing every module. And it offers interop for migrating incrementally from Dagger or kotlin-inject.

The API is familiar to Dagger users: `@DependencyGraph` interfaces with factories, `@Inject` constructors, `@Provides`, `@Binds`, `@SingleIn(AppScope::class)` scoping, graph extensions for child scopes, multibindings and assisted injection.

The risks are those of any compiler plugin: it is coupled to Kotlin compiler versions, and it is newer than Dagger, so the pool of engineers who know it and the amount of tooling around it are smaller.

### Q10. What is kotlin-inject and when would you choose it?

kotlin-inject is a KSP-based compile-time DI library for Kotlin and Kotlin Multiplatform. Components are abstract classes annotated `@Component`, classes use `@Inject` constructors, providers are `@Provides` functions (including extension functions to bind an implementation to an interface), and scopes are annotations you define. KSP generates a `create` function per component.

I would choose it when a KMP team wants compile-time safety and is comfortable with KSP, especially if it already uses `kotlin-inject-anvil` for contributions. For a new project in 2026 I would compare it directly with Metro: similar model, but Metro avoids the KSP round and has a stable 1.x line, while kotlin-inject is still on 0.x. For an Android-only app with an established Dagger or Hilt graph, neither is a reason to migrate on its own.

### Q11. Compare Hilt, Koin, Metro and manual DI. Which would you pick for a new Android-only app?

| Approach | Errors found | Build cost | KMP | Android integrations |
| --- | --- | --- | --- | --- |
| Manual DI (`AppContainer`) | Compile time (it is just code) | None | Yes | Write your own factories |
| Hilt | Compile time | Highest (KSP processing, graph generation) | No | Best: ViewModel, WorkManager, Navigation, testing APIs |
| Koin (DSL) | Runtime, or in a `verify()` test | Lowest | Yes | Good: ViewModel, Compose, WorkManager, Navigation 3 |
| Koin with compiler plugin | Compile time at entry points | Low to moderate | Yes | Same as Koin |
| Metro | Compile time | Moderate, no KSP round | Yes | Growing: ViewModel integration, contributions |

For a new **Android-only** app with a team of mixed seniority, I would pick **Hilt**: it is Google's documented default, most Android engineers know it, the Jetpack integrations and testing APIs (`@TestInstallIn`, `@BindValue`) are mature, and compile-time validation suits a growing team. I would use KSP, keep modules small and watch build times.

If the app is likely to share code with iOS through KMP, I would not put Hilt in shared modules. I would pick **Koin** for a pragmatic team that values speed and simplicity, with `verify()` or the compiler plugin, or **Metro** for a team that wants Dagger-like guarantees across platforms and accepts a newer tool.

For a small app or a library, **manual DI** is often enough and has no dependency at all.

> [!SENIOR]
> Lead with constraints, not preference: platforms (Android-only or KMP), team size and experience, build time budget, existing code, and how much safety the team needs before merge. Then say what you would measure after six months (clean and incremental build times, DI-related crashes, onboarding time) to know whether the choice is working.

### Q12. What are the build-time and runtime costs of each approach, and how would you measure them?

**Build time:** Hilt and Dagger run annotation processing (KSP, or slower kapt) and generate factories; the cost grows with graph size and hits every module with `@Inject` classes. Metro runs inside the compiler, so there is no separate processing round, but graph validation still costs time. Koin's DSL costs nothing extra; the compiler plugin adds a small amount.

**Runtime:** Koin resolves through map lookups and lambdas; compile-time frameworks call generated factories. Both are small compared with the work done inside constructors, such as building OkHttp or opening a database.

To measure: Gradle build scans or the Build Analyzer for clean and incremental build times per module, comparing a typical one-line change in a feature module; Macrobenchmark `StartupTimingMetric` for cold start, with Perfetto traces (custom `trace` sections around `startKoin` or graph creation) to see how much of startup is DI. In practice, moving expensive singletons off the critical path (lazy creation, `Lazy<T>` or `Provider<T>` injection, initialising on a background thread) matters more than the framework.

### Q13. How do you test code that uses Koin?

Most tests should not involve Koin. With constructor injection, unit tests construct ViewModels, use cases and repositories directly with fakes, which is faster and clearer.

Koin enters three kinds of test. **Graph tests**: `Module.verify()` on the root module in CI. **Integration tests** that check wiring: `KoinTestRule.create { modules(appModule, testOverrides) }`, where a later module overrides production definitions, then `by inject()` from a `KoinTest`. **Instrumented tests**: the test runner uses a test `Application` that starts Koin with fake modules, or tests call `loadKoinModules(module { single<UserRepository> { fake } })` before launching the Activity.

The traps are global state (always stop Koin between tests, which the rule does), a production `Application` that also calls `startKoin` under Robolectric, and overrides that silently do nothing because the override module loads first.

### Q14. How would you structure DI in a multi-module app so that feature modules stay independent?

The principles are the same with any framework. Feature modules depend on **API modules** (interfaces such as `UserRepository`), never on other features' implementation modules. Implementations live in data or `impl` modules that contribute bindings. The **app module** is the composition root that sees everything and assembles the graph.

With **Koin**, each module exposes its own `val featureModule = module { ... }`, and the app module includes them all. Feature modules depend on Koin only for their module declaration and route composables.

With **Hilt**, each module has `@Module @InstallIn(SingletonComponent::class)` classes and Hilt aggregates them at the app module through classpath scanning of generated metadata.

With **Metro**, modules contribute with `@ContributesBinding(AppScope::class)` and `@ContributesTo(AppScope::class)`, and the graph in the app module picks up every contribution on its classpath.

A further step is to keep features free of any DI dependency: each feature defines a plain `FeatureDependencies` interface, and the app module implements it from the container. That makes features easier to test, build and move to KMP.

### Q15. Your team runs Koin and has had three production crashes from missing definitions this quarter. What do you do?

Short term: add a `Module.verify()` test for the root module to CI, with `extraTypes` and `injectedParameters` filled in, and make it a required check. Fix any definitions it reports. Add an instrumented smoke test that opens each top-level destination on CI. Turn on Koin's logger at `INFO` in debug builds so resolution problems show up during development.

Medium term: look at **why** the crashes happened. Usually it is lambda definitions with manual `get()` calls that drift from constructors, so move to `singleOf(::T)` and `viewModelOf(::T)`; or definitions living far from the classes they create, so move each module's definitions next to its code; or `parametersOf` misuse, so prefer `SavedStateHandle` for navigation arguments.

Long term: evaluate the Koin compiler plugin, which moves graph validation to compile time without changing frameworks. Only if the team wants Dagger-like guarantees everywhere would I consider migrating to Hilt or Metro, and then incrementally.

> [!SENIOR]
> The senior move is to treat it as a process failure (no gate caught a predictable class of bug) rather than a framework failure, fix the gate first, and quantify the result: zero DI crashes in the following releases, measured in Crashlytics or Play vitals.

### Q16. How would you migrate a large app from Koin to Hilt, or from Dagger to Metro, without a big-bang rewrite?

The pattern is the same in both directions: **run two containers, bridge them, move feature by feature**.

From **Koin to Hilt**: add Hilt alongside Koin. Create a Hilt module that provides types still owned by Koin by delegating (`@Provides fun userRepository(): UserRepository = GlobalContext.get().get()`), so new Hilt classes can depend on them. Migrate leaf dependencies first (network, database), then repositories, then screens, flipping the bridge direction as ownership moves (Koin definitions can resolve from Hilt through an `EntryPoint`). Track the count of Koin definitions as the progress metric and delete Koin when it reaches zero. Koin 4.2 also added a Dagger bridge module that helps in this kind of coexistence.

From **Dagger to Metro**: Metro provides interop with Dagger annotations and incremental migration support, so a team can move graph by graph. The constraint to plan around is the Kotlin version range each Metro release supports.

Throughout, keep constructor injection unchanged: classes that take dependencies through their constructors do not care which container builds them, which is what makes the migration incremental. The risky parts are scopes (a `single` must become `@Singleton` and not unscoped) and ViewModel creation.

### Q17. When is manual DI the right choice in 2026?

When the graph is small, the team is small, or the code is a library. A library should never force a DI framework on its consumers; it exposes constructors and perhaps a builder, and the host app wires it with whatever it uses.

Manual DI also suits KMP shared modules where you do not want a framework in common code, and early prototypes where the graph changes daily.

It stops scaling when wiring code becomes a large hand-maintained file, when scoping (per session, per flow) needs careful lifetime management by hand, and when many feature modules need to contribute bindings without the app module knowing each one. At that point a framework pays for itself. Because manual DI uses constructor injection, moving to a framework later is mechanical.

### Q18. How do you choose a DI framework for a team, and how would you present the decision?

I write a short architecture decision record with the constraints first: target platforms now and in two years, team size and DI experience, build time budget, testing strategy, and existing code. Then I compare two or three real candidates against those constraints, not against a generic feature list.

Typical outcomes: Android-only, growing team, strong testing culture: Hilt on KSP. KMP with iOS sharing and a team that values simplicity: Koin with `verify()` or the compiler plugin. KMP with a team that wants compile-time graphs and Dagger-style contributions: Metro. Small app or library: manual DI.

I prototype the top choice on one real feature, measure build time and the number of lines of wiring, and agree on conventions before rollout: constructor injection only, where modules live, how scopes map to lifecycles, how tests replace bindings. I also record what would make us revisit the choice, such as KMP becoming a goal or build times crossing a threshold.

> [!SENIOR]
> Interviewers listen for reversibility: keeping classes framework-agnostic (constructor injection, no container calls in business code) makes any choice cheaper to undo. That is the most important property of the decision, more than which framework wins.

## Problem solving

### Problem 1: A Koin graph that crashes only on one screen

This module compiles and the app starts, but opening the order details screen crashes with an `InstanceCreationException` for `OrderDetailViewModel`, caused by `NoDefinitionFoundException`. Find the bugs and make the graph safe.

```kotlin
val orderModule = module {
    single { OrderApi(get()) }
    single { OrderRepository(get(), get(named("io"))) }
    factory { OrderDetailViewModel(get(), get()) }
}

class OrderDetailViewModel(
    private val orderId: String,
    private val repository: OrderRepository,
) : ViewModel()

class OrderRepository(
    private val api: OrderApi,
    private val io: CoroutineDispatcher,
) { /* ... */ }
```

#### Solution

Three problems:

1. `OrderDetailViewModel` is declared as `factory`, which hides that it is a ViewModel and invites `get()` or `koinInject()`: each such call creates an instance outside the `ViewModelStore`, and state is lost on recreation. Declare it with `viewModel` and fetch it with `koinViewModel()`.
2. `orderId` is a runtime value, but the definition calls `get()` for it, so Koin looks for a `String` definition and fails (or, worse, finds an unrelated unqualified `String`).
3. `named("io")` is requested but never defined in this module. It may exist in another module, or not at all; nothing checks.

Fixed graph and a guard test:

```kotlin
val orderModule = module {
    single<CoroutineDispatcher>(named("io")) { Dispatchers.IO }   // or include the module that owns it
    singleOf(::OrderApi)
    single { OrderRepository(get(), get(named("io"))) }
    viewModel { (orderId: String) -> OrderDetailViewModel(orderId, get()) }
}

@Composable
fun OrderDetailRoute(orderId: String) {
    val viewModel: OrderDetailViewModel = koinViewModel { parametersOf(orderId) }
    // ...
}

class OrderModuleTest {
    @Test
    fun graph() {
        orderModule.verify(
            extraTypes = listOf(okhttp3.OkHttpClient::class),          // provided by the network module
            injections = injectedParameters(definition<OrderDetailViewModel>(String::class)),
        )
    }
}
```

`verify()` would have caught the `String` parameter immediately, and also the missing dispatcher, but only because no `CoroutineDispatcher` is defined at all. It matches by type and ignores the qualifier the lambda passes, so a dispatcher registered as `named("main")` would hide the bug. Including the module that owns `named("io")`, or replacing the qualifier with a dedicated type such as `class IoDispatcher(val value: CoroutineDispatcher)`, removes that blind spot. Alternatively, read `orderId` from `SavedStateHandle`, which survives process death and needs no parameter plumbing.

### Problem 2: Design a DI setup for a KMP app with Android and iOS clients

Requirements: shared networking (Ktor), persistence (SQLDelight), repositories and use cases in `commonMain`; Android uses Compose and ViewModels; iOS uses SwiftUI; each platform needs a few platform-specific bindings (database driver, secure storage). Pick a framework, show the structure and explain the trade-offs.

#### Solution

Two credible designs. The first, with Koin, optimises for simplicity and team speed:

```kotlin
// commonMain
expect val platformModule: Module

val sharedModule = module {
    single { HttpClient { install(ContentNegotiation) { json() } } }
    single { AppDatabase(get<SqlDriver>()) }       // driver from platformModule
    singleOf(::RemoteUserSource)
    singleOf(::OfflineFirstUserRepository) bind UserRepository::class
    factoryOf(::ObserveUserUseCase)
}

fun initKoin(extra: KoinAppDeclaration = {}) = startKoin {
    extra()
    modules(sharedModule, platformModule)
}

// androidMain
actual val platformModule = module {
    single<SqlDriver> { AndroidSqliteDriver(AppDatabase.Schema, androidContext(), "app.db") }
    single<SecureStore> { KeystoreSecureStore(androidContext()) }
}

// iosMain
actual val platformModule = module {
    single<SqlDriver> { NativeSqliteDriver(AppDatabase.Schema, "app.db") }
    single<SecureStore> { KeychainSecureStore() }
}

// iosMain: a small facade exported to Swift
class SharedGraph : KoinComponent {
    val observeUser: ObserveUserUseCase get() = get()
}
fun startSharedKoin() { initKoin() }   // Kotlin default arguments are not exported to Swift
```

Android calls `initKoin { androidContext(this@App) }` in `Application.onCreate` and uses `koinViewModel()` in Compose. iOS calls `startSharedKoin()` (exported as a top-level function) in the `App` initialiser and reads shared objects through `SharedGraph`, because Swift cannot call Kotlin's reified `get<T>()`. A `verify()` test in the Android unit tests guards the shared graph (`verify()` uses JVM reflection, so it cannot live in `commonTest`).

The second design, with **Metro**, gives compile-time checking on all targets: a `@DependencyGraph(AppScope::class)` in `commonMain`, platform bindings contributed from `androidMain` and `iosMain` binding containers, and a graph factory taking platform objects (`@Provides context: Context` on Android). The cost is a compiler plugin pinned to Kotlin versions in a project that also has to keep Swift export or SKIE interop working on Kotlin upgrades.

Trade-off summary: Koin is faster to adopt and easy for iOS engineers to read; Metro catches graph errors before any platform build runs. Either way, keep shared classes on constructor injection and expose a narrow facade to Swift so the iOS side does not depend on the framework.

### Problem 3: Write the decision record for a framework choice

Your 12-engineer Android team has a five-year-old app on Dagger 2 with kapt, around 40 Gradle modules, slow builds, and a plan to share the data layer with iOS within a year. Leadership asks whether to switch DI. Write the core of the decision.

#### Solution

```text
Context
- Dagger 2 with kapt across about 40 modules. kapt is in maintenance mode and is a known
  contributor to build time (measure: share of build time in kapt tasks from build scans).
- Plan: share data layer with iOS through KMP within 12 months. Dagger cannot run in common code.

Options
1. Stay on Dagger, move kapt to KSP.       Low risk, faster builds, does not solve KMP.
2. Move to Hilt on KSP.                     Better Android integrations, does not solve KMP.
3. Move to Metro.                           Compile-time like Dagger, KMP-capable, Dagger interop
                                             for incremental migration. Newer tool, compiler-plugin
                                             coupling to Kotlin versions.
4. Move to Koin (with compiler plugin).     KMP-capable, simplest, different mental model from
                                             Dagger for this team, runtime container.

Decision
- Step 1 now: Dagger kapt to KSP (independent win, needed either way).
- Step 2: pilot Metro on the data modules that will become KMP, using its Dagger interop.
- Keep feature modules on constructor injection with no direct container calls,
  so the choice stays reversible.

Success measures
- Incremental build time for a one-line change in a feature module: before and after.
- Zero DI-related production crashes.
- Shared data module compiles for iosArm64 with DI in place by the end of the pilot.

Revisit if
- Metro does not support the Kotlin version we need within a release cycle.
- The KMP plan is cancelled (then stop after step 1, or move to Hilt for Android integrations).
```

The reasoning an interviewer wants to hear: separate the urgent, low-risk win (KSP) from the strategic move (KMP-capable DI), pilot where the strategic need is real (the data layer), protect reversibility, and define measurable success and exit criteria.

## Recap

- Koin is a runtime container: DSL definitions in a registry keyed by type, qualifier and scope, resolved by `get()`; near-zero build cost, multiplatform, failures at runtime unless verified.
- `single`, `factory`, `scoped`, `viewModel` and `worker` define lifetimes; declare ViewModels with `viewModel` or `viewModelOf` and fetch them with `koinViewModel()` or `by viewModel()`, never `get()`, so they live in the `ViewModelStore`.
- Scopes model shorter lifetimes such as a session or an Activity; close them, and never let a `single` hold scoped or Activity-bound objects.
- `Module.verify()` in a JVM unit test and the Koin compiler plugin move error detection before release; know what each still misses.
- Koin can be used as DI or as a service locator: constructor injection with container calls only at the edges keeps it honest.
- Metro (stable 1.x since April 2026) is a compiler-plugin DI framework with Dagger-style graphs, Anvil-style contributions, KMP support and Dagger interop; kotlin-inject is a KSP-based 0.x alternative.
- Hilt remains the default for Android-only apps; Koin and Metro are the main options when code is shared with iOS.
- Choose from constraints (platforms, team, build budget, existing code), pilot on a real feature, measure build time and DI crashes, and record when to revisit.
- Migrate incrementally with two containers and a bridge; constructor injection is what makes any DI decision reversible.
