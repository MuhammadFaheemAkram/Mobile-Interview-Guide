---
title: Dependency Injection Principles
summary: What dependency injection really is, DI versus service locator, constructor versus field injection, manual DI with an AppContainer, scopes and lifetimes, testing benefits, DI across modules, and compile-time versus runtime DI.
level: core
tags: [android, kotlin, dependency-injection, architecture, testing, scopes, modularization, service-locator]
checked: 2026-12-23
---

## Overview

Dependency injection (DI) means **a class receives the objects it needs instead of creating or fetching them itself**. A `CheckoutViewModel` that takes a `PaymentRepository` in its constructor is using DI; one that calls `PaymentRepository(RetrofitClient.instance)` inside, or `ServiceLocator.get<PaymentRepository>()`, is not.

That small change has large consequences: dependencies become visible in the type signature, implementations can be swapped (fakes in tests, a different backend per flavour), object lifetimes are decided in one place, and modules can depend on interfaces rather than on each other's implementations.

Interviewers ask about principles before frameworks for a reason. Many candidates can annotate a class with `@Inject` but cannot explain what Hilt generates, why a singleton must not hold an `Activity`, or how they would wire a feature without any framework. A senior answer treats Hilt, Koin and manual DI as implementations of the same ideas and chooses between them on trade-offs.

Dagger and Hilt have their own page next in this section; Koin, Metro and choosing a framework have the page after that. SOLID & Design Principles owns the Dependency Inversion Principle in depth.

## How it works under the hood

### Dependencies, inversion and the composition root

A dependency is any object a class needs to do its work: an API client, a DAO, a clock, a dispatcher, a feature flag reader. There are three ways for a class to get one:

1. **Create it**: `private val api = UserApi(OkHttpClient())`. Hard-wired, untestable, duplicates expensive objects.
2. **Fetch it from a global**: `ServiceLocator.userApi` or `get<UserApi>()`. Decoupled from the implementation, but the dependency is hidden.
3. **Be given it**: `class UserRepository(private val api: UserApi)`. This is DI.

With option 3, *someone* still has to create the objects. That place is the **composition root**: the single location, close to the entry point of the app, where the object graph is assembled. On Android it is the `Application` (or a container it owns). With Hilt it is the generated `SingletonComponent` that the `@HiltAndroidApp` application creates. Everything else in the app only declares what it needs.

```mermaid
flowchart TD
  A["Application: composition root"] --> C["AppContainer or generated component"]
  C --> OK["OkHttpClient"]
  C --> DB["AppDatabase"]
  OK --> API["UserApi"]
  DB --> DAO["UserDao"]
  API --> R["UserRepository"]
  DAO --> R
  R --> VM["ProfileViewModel"]
  VM --> UI["ProfileScreen"]
```

Arrows point from what is created to what consumes it. No class below the root knows how its dependencies were built.

DI is one application of **inversion of control**: the framework or the root calls your code and hands it what it needs, rather than your code reaching out. The **Dependency Inversion Principle** is a related but different idea: high-level policy should depend on abstractions, not on low-level details. DI makes DIP practical because the abstraction (an interface) can be satisfied by an implementation chosen at the root.

### The three forms of injection

| Form | How | Strengths | Weaknesses |
| --- | --- | --- | --- |
| Constructor | `class Repo(private val api: Api)` | Dependencies explicit and immutable, object always complete, works in plain unit tests without any framework | Needs control over construction |
| Field (property) | `@Inject lateinit var api: Api` | Works when the framework constructs the class | Mutable, `lateinit` can be read before injection, hidden dependencies, tests need the framework or manual assignment |
| Method (setter) | `fun setApi(api: Api)` | Optional dependencies, circular breaking | Object can exist half-configured |

**Prefer constructor injection everywhere you control construction.** Field injection exists on Android for one historical reason: the framework instantiates `Activity`, `Fragment`, `Service`, `BroadcastReceiver`, `ContentProvider` and `Application` through reflection with a no-argument constructor, so you could not pass arguments.

That reason has narrowed over time:

| Framework class | Constructor injection route |
| --- | --- |
| `ViewModel` | `ViewModelProvider.Factory` with `CreationExtras`, or `@HiltViewModel` |
| `Fragment` | `FragmentFactory` (also needed so restored fragments are rebuilt with dependencies) |
| `Worker` | `WorkerFactory` through `Configuration.Provider`, or `@HiltWorker` |
| `Activity`, `Service`, receivers, providers | `AppComponentFactory` (API 28), rarely used in practice |
| Composables | Parameters, with the ViewModel or a state holder as the boundary |

In practice: field injection in Activities and Fragments (or just obtaining a ViewModel there), constructor injection for everything else.

### DI versus service locator

A service locator is a registry you ask for dependencies at runtime. It decouples you from the implementation, which is why it is sometimes confused with DI. The difference is the **direction of the dependency on the container**:

```mermaid
flowchart LR
  subgraph SL["Service locator: pull"]
    R1["UserRepository"] -->|"locator.get Api"| L["Locator"]
  end
  subgraph DI["Dependency injection: push"]
    Root["Composition root"] -->|"passes Api"| R2["UserRepository"]
  end
```

| Concern | Service locator | Dependency injection |
| --- | --- | --- |
| Visibility of dependencies | Hidden inside method bodies | In the constructor signature |
| Coupling | Every class depends on the locator | Classes depend only on what they use |
| Missing dependency | Runtime failure when the code path runs | Compile error (Dagger, Hilt, kotlin-inject, Metro) or failure at graph creation (verified runtime DI) |
| Testing | Configure a global registry, reset between tests, parallel tests interfere | Pass fakes to the constructor |
| Reuse outside the app | Class cannot be used without the locator | Class is a plain Kotlin class |

A service locator is not always wrong. It is a pragmatic bridge in legacy code, and at framework boundaries (an `Activity` asking the application container for its ViewModel factory) it is effectively what every DI setup does. The rule is: **pull at the edges, push everywhere else**. Koin is a runtime container; it can be used in DI style (constructor parameters resolved by modules) or in locator style (`get()` and `by inject()` sprinkled through classes). The latter is what reviewers object to.

### Manual DI

Before reaching for a framework, you should be able to wire an app by hand. Android's own guidance shows exactly this: an `AppContainer` that owns the app-wide objects, held by the `Application`, plus smaller containers for flows.

```kotlin
class AppContainer(context: Context) {
    private val okHttp = OkHttpClient.Builder().build()
    private val retrofit = Retrofit.Builder() /* ... */ .build()
    val userRepository: UserRepository by lazy { UserRepository(retrofit.create(), database.userDao()) }
}
```

Manual DI is a legitimate production choice for small apps, SDKs and libraries (which must not force a DI framework on their host). Its costs grow with the graph: boilerplate, manual lifetime management, and nothing to stop a developer from constructing a second `OkHttpClient` in a feature. Frameworks automate exactly that boilerplate and add compile-time checks.

### Scopes and lifetimes

A **scope** is a lifetime. A scoped binding returns the same instance for as long as its container lives; an unscoped binding creates a new instance on every request.

| Lifetime | Typical objects | Container (manual) | Hilt equivalent |
| --- | --- | --- | --- |
| App | `OkHttpClient`, database, repositories with in-memory caches, analytics | `AppContainer` in `Application` | `SingletonComponent`, `@Singleton` |
| User session | Logged-in user's repositories, encrypted store keyed by user | `SessionContainer`, rebuilt on login and dropped on logout | Custom component via `@DefineComponent` |
| Screen surviving rotation | ViewModel, its use cases | ViewModel factory | `ViewModelComponent`, `@ViewModelScoped` |
| Flow (login, checkout) | State shared by several screens | Container held by a shared ViewModel or nav graph | Nav-graph-scoped ViewModel |
| Activity or View | Things that need an `Activity` context | Created in the Activity | `ActivityComponent`, `@ActivityScoped` |
| Unscoped | Stateless mappers, use cases, formatters | Constructed on each call | No scope annotation |

```mermaid
flowchart TD
  APP["App lifetime: OkHttpClient, AppDatabase"] --> SES["User session: UserRepository, SyncScheduler"]
  SES --> FLOW["Checkout flow: CartState"]
  FLOW --> SCR["Screen: CheckoutViewModel"]
  SCR --> UNS["Unscoped: PriceFormatter"]
```

The one rule that prevents a whole class of bugs: **an object may depend on objects that live as long or longer, never on shorter-lived ones.** When a long-lived object captures a shorter-lived one, the short-lived one outlives its intended lifetime. This is called a **captive dependency**. The Android version is the classic leak: an `@Singleton` that receives an `Activity` context or a `View` keeps the whole destroyed screen in memory. The session version is a security bug: an app-scoped cache that captured the previous user's repository leaks their data after logout.

Scoping is also not free. A scoped object lives as long as its container, so scoping something "for performance" can hold memory the whole session. Scope only when you need shared state or the object is genuinely expensive to create.

### Deferred creation: `Lazy` and `Provider`

Injecting an object means constructing it, and its dependencies, when the consumer is constructed. Two indirections help:

- **`Lazy<T>`** (or Kotlin `lazy {}` in manual DI): construct on first `get()`, then reuse. Useful for expensive dependencies used only on some paths, which keeps app start-up fast.
- **`Provider<T>`** (or a `() -> T` factory lambda): construct a fresh instance (for unscoped bindings) on every call. Useful when a long-lived object needs short-lived ones repeatedly, which is the correct fix for many captive dependency bugs.

### Testing benefits

DI's biggest practical payoff is testing:

- **Unit tests need no framework.** A class with constructor injection is tested by calling its constructor with fakes. No Robolectric, no Hilt, no reflection.
- **Fakes beat mocks for data sources.** A `FakeUserRepository` backed by a `MutableStateFlow` behaves like the real thing, supports state assertions and survives refactors. Mocks verify interactions and break when internals change.
- **Time and threads become controllable.** Inject a `CoroutineDispatcher` (or a `CoroutineScope`) and a `Clock`, so tests use `StandardTestDispatcher` and a fixed instant.
- **Integration and UI tests swap whole modules.** Replace the network module with one backed by `MockWebServer`, or the repository module with fakes, while keeping the rest of the real graph.

### DI in multi-module apps

DI is what makes an api/impl split work. A feature exposes an interface in a small `:api` module; the implementation is `internal` in `:impl`; other features depend only on `:api`. Something must bind the interface to the implementation: the app module (the composition root), which depends on every `:impl`.

```mermaid
flowchart LR
  APP["app: composition root"] --> PI["feature-profile impl"]
  APP --> CI["feature-checkout impl"]
  PI --> PA["feature-profile api"]
  CI --> PA
  CI --> CA["feature-checkout api"]
  PI --> CORE["core-network, core-data"]
  CI --> CORE
```

Here `checkout:impl` uses the profile feature only through `profile:api`, so the two implementations can build in parallel and change independently. With manual DI, the app module passes the implementations into each feature's entry point or container. With Hilt, each `:impl` contributes modules with `@InstallIn`, and Hilt aggregates every module on the app's classpath into the generated components, so the app module does not have to list them.

Dynamic feature modules invert the usual direction: the base app cannot depend on them, so they build their own graph that depends on the app's (Dagger component dependencies or an entry point), rather than contributing to it.

### Compile-time versus runtime DI

| Aspect | Compile-time (Dagger, Hilt, kotlin-inject, Metro) | Runtime (Koin, hand-written registries) |
| --- | --- | --- |
| How the graph is built | Code generation (KSP, annotation processing) or a compiler plugin produces factories | A container resolves definitions in a map at runtime |
| Missing or duplicate binding | Build fails with a message | Crash when the definition is first resolved, unless verified in a test |
| Build time | Extra processing, larger with big graphs | None |
| Runtime cost | Plain constructor calls, no reflection | Map lookups and lambda calls; small but non-zero, at start-up too |
| Learning curve | Steeper (components, scopes, generated code) | Gentle Kotlin DSL |
| Multiplatform | kotlin-inject and Metro support KMP; Dagger and Hilt are JVM and Android only | Koin supports KMP |

Neither side is wrong. Compile-time validation matters more as the graph and the team grow; runtime DI is faster to adopt and has no build cost. Koin, Metro and how to choose for a team are covered in "Koin, Other Frameworks & Choosing DI".

### Kotlin features that are sometimes "DI"

- **Default arguments**: `class Repo(private val clock: Clock = Clock.systemUTC())`. Fine for leaf values with one obvious production choice; avoid for anything with resources.
- **Function injection**: pass a `suspend () -> Token` instead of a whole `AuthRepository`. Narrow, easy to fake, and often the cleanest seam.
- **`CompositionLocal`**: implicit values for the UI tree (theme, density, an image loader). It is not a replacement for DI of data-layer objects: it hides dependencies in the same way as a locator and couples data access to composition.
- **Context parameters** (stable in Kotlin 2.4): pass contextual values such as a logger or a transaction implicitly through call chains. They are explicit in the signature, so less hidden than a locator, but they are a language tool for cross-cutting context, not a replacement for object graph wiring.

## Code examples

### Constructor injection with interfaces at the seams

```kotlin
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext
import java.time.Clock
import java.time.Instant

interface UserApi { suspend fun fetchUser(id: String): UserDto } // Retrofit annotations omitted
interface UserDao {
    fun observe(id: String): Flow<UserEntity?>
    suspend fun upsert(entity: UserEntity)
}

data class UserDto(val id: String, val name: String)
data class UserEntity(val id: String, val name: String, val fetchedAt: Instant)

// Everything the class needs is in the constructor: no hidden globals
class UserRepository(
    private val api: UserApi,
    private val dao: UserDao,
    private val io: CoroutineDispatcher,   // injected so tests can use a test dispatcher
    private val clock: Clock,              // injected so tests control "now"
) {
    fun observeUser(id: String): Flow<UserEntity?> = dao.observe(id)

    suspend fun refresh(id: String) = withContext(io) {
        val dto = api.fetchUser(id)
        dao.upsert(UserEntity(dto.id, dto.name, fetchedAt = clock.instant()))
    }
}
```

Interfaces are used where an implementation is genuinely replaceable (network, database). The `Clock` and dispatcher are injected as values. Not every class needs an interface: a use case with one implementation can be injected as the concrete class and replaced in tests by constructing it with fake inputs.

### Service locator versus injection, side by side

```kotlin
// Service locator: the dependency is invisible in the signature
object ServiceLocator {
    lateinit var analytics: Analytics          // must be set before anyone calls it
}

class CheckoutTrackerLocator {
    fun onPurchase(total: Long) {
        ServiceLocator.analytics.log("purchase", mapOf("total" to total)) // crash if not initialised
    }
}

// Injection: the dependency is visible, required and replaceable
class CheckoutTracker(private val analytics: Analytics) {
    fun onPurchase(total: Long) {
        analytics.log("purchase", mapOf("total" to total))
    }
}

interface Analytics { fun log(event: String, params: Map<String, Any>) }
```

To test `CheckoutTrackerLocator` you must mutate a global, remember to reset it, and avoid running tests in parallel. To test `CheckoutTracker` you pass a fake.

### A manual AppContainer with a ViewModel factory

```kotlin
import android.app.Application
import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.room.Room
import kotlinx.coroutines.Dispatchers
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import java.time.Clock

/** App-lifetime objects. Created once, lazily, by the Application. */
class AppContainer(context: Context) {
    private val appContext = context.applicationContext   // never an Activity

    private val okHttp: OkHttpClient by lazy { OkHttpClient.Builder().build() }

    private val retrofit: Retrofit by lazy {
        Retrofit.Builder()
            .baseUrl("https://api.example.com/")
            .client(okHttp)
            .addConverterFactory(Json { ignoreUnknownKeys = true }.asConverterFactory("application/json".toMediaType()))
            .build()
    }

    private val database: AppDatabase by lazy {
        Room.databaseBuilder(appContext, AppDatabase::class.java, "app.db").build()
    }

    // Scoped to the app: one instance, so its in-memory state is shared
    val userRepository: UserRepository by lazy {
        UserRepository(
            api = retrofit.create(UserApi::class.java),
            dao = database.userDao(),
            io = Dispatchers.IO,
            clock = Clock.systemUTC(),
        )
    }
}

class MyApp : Application() {
    // `by lazy` keeps Application.onCreate cheap: nothing is built until first use
    val container: AppContainer by lazy { AppContainer(this) }
}

class ProfileViewModel(
    private val userId: String,
    private val repository: UserRepository,
) : ViewModel() {
    companion object {
        // The factory is the edge where we "pull" from the container, once
        val Factory = viewModelFactory {
            initializer {
                val app = this[APPLICATION_KEY] as MyApp
                val handle = createSavedStateHandle()
                ProfileViewModel(
                    userId = checkNotNull(handle["userId"]),  // from navigation arguments
                    repository = app.container.userRepository,
                )
            }
        }
    }
}

// In a composable: val vm: ProfileViewModel = viewModel(factory = ProfileViewModel.Factory)
```

This is the whole idea of a DI framework, written by hand: one root, lazily built singletons, and factories at the framework edges.

### A user-session scope that dies on logout

```kotlin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Everything that belongs to one signed-in user. */
class SessionContainer(
    val userId: String,
    app: AppContainer,
) {
    // Session work is cancelled together with the session
    val scope = CoroutineScope(SupervisorJob() + kotlinx.coroutines.Dispatchers.Default)

    val inbox: InboxRepository = InboxRepository(userId, app.httpForUser(userId), scope)

    fun close() {
        scope.cancel()          // stops syncs and listeners for the old user
        inbox.clearMemory()     // nothing of this user survives in memory
    }
}

class SessionManager(private val app: AppContainer) {
    private val _session = MutableStateFlow<SessionContainer?>(null)
    val session: StateFlow<SessionContainer?> = _session.asStateFlow()

    fun onLoggedIn(userId: String) {
        onLoggedOut()
        _session.value = SessionContainer(userId, app)
    }

    fun onLoggedOut() {
        val old = _session.value
        _session.value = null   // screens let go first, then the old graph is closed and collected
        old?.close()
    }
}
```

`AppContainer.httpForUser` and `InboxRepository` are assumed elsewhere. The point is structural: app-scoped objects never hold session objects; screens obtain the current session from `SessionManager`. That makes "log out leaks the previous user's data" structurally hard rather than a code review item.

### Constructor injection for Fragments and Workers

```kotlin
import android.content.Context
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentFactory
import androidx.work.CoroutineWorker
import androidx.work.ListenableWorker
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import retrofit2.HttpException
import java.io.IOException

class OrdersFragment(private val repository: OrdersRepository) : Fragment(R.layout.fragment_orders)

class AppFragmentFactory(private val container: AppContainer) : FragmentFactory() {
    override fun instantiate(classLoader: ClassLoader, className: String): Fragment =
        when (loadFragmentClass(classLoader, className)) {
            OrdersFragment::class.java -> OrdersFragment(container.ordersRepository)
            else -> super.instantiate(classLoader, className)
        }
}
// In the Activity, BEFORE super.onCreate so restored fragments also use it:
// supportFragmentManager.fragmentFactory = AppFragmentFactory(app.container)

class SyncWorker(
    context: Context,
    params: WorkerParameters,
    private val repository: OrdersRepository,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        repository.sync()
        Result.success()
    } catch (e: CancellationException) {
        throw e                       // stopped by WorkManager, not a failure
    } catch (e: IOException) {
        Result.retry()
    } catch (e: HttpException) {
        if (e.code() >= 500) Result.retry() else Result.failure()
    }
}

class AppWorkerFactory(private val container: AppContainer) : WorkerFactory() {
    override fun createWorker(
        appContext: Context,
        workerClassName: String,
        workerParameters: WorkerParameters,
    ): ListenableWorker? = when (workerClassName) {
        SyncWorker::class.java.name -> SyncWorker(appContext, workerParameters, container.ordersRepository)
        else -> null    // null lets WorkManager fall back to its default factory
    }
}
// Application implements Configuration.Provider and sets setWorkerFactory(AppWorkerFactory(container)),
// and the manifest removes WorkManagerInitializer, or the default configuration wins
```

Setting the fragment factory after `super.onCreate` is a classic bug: fragments restored after process death are created by the default factory and crash with "could not find Fragment constructor".

### Testing with a fake through the constructor

```kotlin
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals

class FakeUserApi : UserApi {
    var nextName = "Ada"
    override suspend fun fetchUser(id: String) = UserDto(id, nextName)
}

class FakeUserDao : UserDao {
    private val rows = MutableStateFlow<Map<String, UserEntity>>(emptyMap())
    override fun observe(id: String): Flow<UserEntity?> = rows.map { it[id] }
    override suspend fun upsert(entity: UserEntity) { rows.value = rows.value + (entity.id to entity) }
    fun get(id: String) = rows.value[id]
}

@OptIn(ExperimentalCoroutinesApi::class)
class UserRepositoryTest {
    private val fixed = Instant.parse("2026-12-01T10:00:00Z")

    @Test
    fun refreshStoresUserWithFetchTime() = runTest {
        val dao = FakeUserDao()
        val repository = UserRepository(
            api = FakeUserApi(),
            dao = dao,
            io = StandardTestDispatcher(testScheduler),
            clock = Clock.fixed(fixed, ZoneOffset.UTC),
        )

        repository.refresh("42")

        assertEquals(UserEntity("42", "Ada", fixed), dao.get("42"))
    }
}
```

No DI framework, no Android, no mocking library. That is what constructor injection buys.

### Wiring an api/impl split

```kotlin
// :feature:profile:api
interface ProfileNavigator { fun openProfile(userId: String) }
interface CurrentUserProvider { suspend fun currentUserId(): String? }

// :feature:profile:impl (implementation is internal: nobody can depend on it directly)
internal class DefaultCurrentUserProvider(
    private val sessionManager: SessionManager,
) : CurrentUserProvider {
    override suspend fun currentUserId(): String? = sessionManager.session.value?.userId
}

// Public factory function is the only door into the impl module
fun createCurrentUserProvider(sessionManager: SessionManager): CurrentUserProvider =
    DefaultCurrentUserProvider(sessionManager)

// :feature:checkout:impl depends only on :feature:profile:api
class CheckoutViewModelDeps(
    val currentUser: CurrentUserProvider,
    val navigator: ProfileNavigator,
)

// :app, the composition root, sees every impl and connects them
// val deps = CheckoutViewModelDeps(
//     currentUser = createCurrentUserProvider(sessionManager),
//     navigator = appNavigator,
// )
```

With Hilt the factory function becomes a module with `@Binds` in `:impl`, installed automatically; the shape of the dependency graph is the same.

## Pitfalls and interview traps

> [!TRAP]
> **"DI means using Dagger or Hilt."** DI is a design technique: pass dependencies in. A hand-written `AppContainer` is DI; a class calling `get()` on Koin everywhere is a service locator even though it uses a "DI library". Interviewers often ask you to wire a screen without a framework to check this.

> [!TRAP]
> **Captive dependency.** A singleton that takes an `Activity`, a `View`, a `Fragment` or a screen-scoped object in its constructor keeps it alive for the whole process. Long-lived objects may depend only on equally or longer-lived ones. If a singleton needs a short-lived object repeatedly, inject a `Provider` or a factory, or pass it as a method parameter.

> [!WARNING]
> **Application context versus Activity context.** Inject the application context into anything that outlives a screen. Use an Activity context only for objects scoped to that Activity (dialogs, themed inflation, permission launchers). An Activity context in a repository is a leak and also gives wrong resources after a configuration change.

> [!TRAP]
> **Field injection in ordinary classes.** `@Inject lateinit var` in a repository or use case hides dependencies, makes the class mutable and forces tests to use the framework. Field injection is for classes the framework constructs and you cannot (Activities, Services, legacy Fragments).

> [!TRAP]
> **Over-injection.** A constructor with 12 parameters is not a DI problem; it is a class with too many responsibilities. DI makes the smell visible. Split the class, or group related collaborators behind a meaningful abstraction, rather than hiding them in a "dependencies bag" object.

> [!TRAP]
> **An interface for every class.** Interfaces belong at real seams: I/O, platform APIs, module boundaries, things with several implementations. Wrapping every use case in `UseCase` plus `UseCaseImpl` doubles the files without adding a seam. Tests can construct the concrete class with fake inputs.

> [!WARNING]
> **Eager graph creation at start-up.** Building every singleton in `Application.onCreate` (or `createdAtStart` in a runtime container) puts database opening, OkHttp setup and SDK initialisation on the critical path of cold start. Make expensive dependencies lazy and initialise SDKs on first use or in the background.

> [!TRAP]
> **`CompositionLocal` as a DI container.** Providing a repository through a `CompositionLocal` hides it from the composable's signature, makes previews and tests depend on remembering to provide it, and ties data access to composition. Pass state and callbacks as parameters; get data-layer objects into the ViewModel through DI.

> [!WARNING]
> **A DI framework inside a library or SDK.** A library that requires the host to use Hilt (or Koin) forces a framework on every consumer and can clash with theirs. Libraries expose plain constructors or a builder, and let the host's DI wire them.

> [!TRAP]
> **Scoping for speed.** Making a stateless mapper `@Singleton` does not make the app faster in any measurable way and keeps the object for the whole process. Scope when you need shared state or the object is expensive to create; otherwise leave it unscoped.

## Interview questions

### Q1. What is dependency injection, in one sentence, and why bother?

A class receives its dependencies from outside instead of creating or looking them up itself. The benefits follow from that: dependencies are visible in the constructor, implementations can be swapped (fakes in tests, different backends per flavour), lifetimes are decided in one place, and modules can depend on interfaces rather than on each other's implementations.

The cost is that something must assemble the graph. That place is the composition root, and the choice is whether to write it by hand or generate it with a framework.

### Q2. What is the difference between dependency injection and a service locator?

With a service locator, a class asks a registry for what it needs (`locator.get<Api>()`), so it depends on the locator and its real dependencies are hidden in method bodies. With DI, the class declares dependencies in its constructor and is given them; it does not know a container exists.

Consequences: a locator fails at runtime when a code path first asks for something missing, tests must configure and reset global state, and the class cannot be reused without the locator. DI with a compile-time framework fails at build time, and tests just call the constructor.

> [!SENIOR]
> Be precise rather than dogmatic: every DI setup has a little locator at the framework edges (an Activity obtaining its ViewModel factory, Hilt's entry points). The guideline is "pull at the edges, push everywhere else". And a runtime container like Koin can be used either way; it is the usage style, not the library, that makes code a service locator.

### Q3. Constructor versus field injection: which do you prefer and why does Android still have field injection?

Constructor injection: dependencies are explicit, `val`, and the object is complete when constructed; tests need no framework. Field injection makes dependencies mutable, `lateinit` and hidden, and the object exists in a half-built state until injection runs.

Field injection survives on Android because the framework instantiates Activities, Services, receivers and (by default) Fragments reflectively with a no-argument constructor. The modern escape hatches are ViewModel factories with `CreationExtras`, `FragmentFactory`, `WorkerFactory` and, since API 28, `AppComponentFactory`. In practice I use field injection only in Activities and Services and keep everything else constructor-injected.

### Q4. What is a composition root, and where is it on Android?

The single place where the object graph is assembled, as close to the app's entry point as possible. Everything else declares needs and never constructs its collaborators.

On Android the root is the `Application`: a manual `AppContainer` it owns, or the `SingletonComponent` Hilt generates for the `@HiltAndroidApp` class. Framework classes reach the root at their edges (an Activity's ViewModel factory, a `WorkerFactory`). In a modular app, the `:app` module is the composition root because it is the only module that sees every implementation.

### Q5. How would you implement manual DI in an Android app?

An `AppContainer` class constructed by the `Application`, holding app-wide objects as lazily initialised properties (`by lazy`), so start-up does not build the whole graph. ViewModels get their dependencies through a `viewModelFactory { initializer { } }` that reads the `Application` from `CreationExtras` and the container from it. Flows with their own lifetime (login, checkout, a signed-in session) get smaller containers that are created and dropped at the right moment.

It works well for small apps, SDKs and teaching. As the graph grows, the boilerplate and the lack of compile-time checks are what push teams to Hilt or another framework.

### Q6. What is a scope?

A scope is a lifetime attached to a container: a scoped binding returns the same instance for as long as the container lives, while an unscoped binding creates a new instance per request. On Android the useful lifetimes are app, user session, a flow of screens, a screen surviving rotation (ViewModel), and an Activity or View.

Choosing a scope is choosing who shares state and how long memory is held. Scoping is for shared state or expensive construction, not a default.

### Q7. What is a captive dependency, and how do you avoid it?

It is a longer-lived object holding a shorter-lived one, so the short-lived one outlives its intended lifetime. Examples: a `@Singleton` analytics tracker that captured an `Activity` (a memory leak of the whole screen), or an app-scoped cache holding a session-scoped repository (the previous user's data survives logout).

The rule is that dependencies must live at least as long as their consumers. When a long-lived object needs short-lived ones, inject a `Provider` or factory and obtain a fresh instance per use, or pass the short-lived value as a method argument. Hilt and Dagger enforce part of this at compile time: a component cannot use bindings from a narrower scope.

### Q8. What do `Lazy` and `Provider` give you?

`Lazy<T>` defers construction until the first `get()` and then caches it for that injection point. It moves expensive work off the construction path, which matters for start-up: a rarely used dependency of the main screen should not delay the first frame.

`Provider<T>` returns an instance on every `get()`: a new one for unscoped bindings, the scoped instance otherwise. It is the tool for long-lived objects that need short-lived collaborators, and for breaking dependency cycles. In manual DI the equivalents are `by lazy` and a `() -> T` factory.

### Q9. How does DI make testing easier? Fakes or mocks?

Constructor-injected classes are tested by calling the constructor with test doubles, so unit tests need no framework, no Android and no reflection. Injecting the dispatcher and the clock makes time and threading deterministic.

For data sources I prefer fakes: a `FakeUserRepository` backed by a `MutableStateFlow` behaves like the real one, supports state-based assertions and survives refactors. Mocks are useful at true boundaries where the interaction is the behaviour (verifying that an analytics event was logged once), but mock-heavy tests often lock in implementation details. For integration and UI tests, DI lets me replace whole modules: the network layer with `MockWebServer`, or the repository layer with fakes.

### Q10. Should every dependency be an interface?

No. Interfaces belong at real seams: I/O (network, database, file system), platform APIs (location, notifications), module boundaries in an api/impl split, and anything with several implementations. A use case or mapper with one implementation can be injected as a concrete class; tests construct it with fake inputs.

Interface-per-class doubles the code, adds indirection in navigation, and gives a false sense of decoupling. The test that it is a seam: would I ever provide a different implementation, in production or in a test, at this point?

### Q11. How do you handle Android `Context` in DI?

Inject the application context into anything that outlives a screen: repositories, databases, WorkManager, DataStore. Never give a singleton an Activity context, because it leaks the Activity and its views and uses stale resources after configuration changes.

An Activity context is needed for UI things: themed inflation, dialogs, permission and activity result launchers. Those objects should be Activity-scoped (Hilt's `@ActivityContext` in `ActivityComponent`) or created in the UI layer. ViewModels should not hold a `Context` at all; if they need strings, expose resource IDs or a `UiText` type and resolve in the UI.

### Q12. How does DI work across feature modules?

Each feature exposes interfaces in an `:api` module and keeps implementations `internal` in `:impl`. Features depend on each other's `:api` only. The `:app` module, the composition root, depends on all `:impl` modules and binds interfaces to implementations, by hand or through the framework.

With Hilt, each `:impl` declares `@Module @InstallIn(SingletonComponent::class)` with `@Binds`, and Hilt aggregates all modules on the app's classpath, so adding a feature means adding a Gradle dependency in `:app`, not editing a central list. The benefits are build parallelism, enforced encapsulation (you cannot import what you cannot see) and the ability to swap a feature's implementation, for example a stub in a demo app.

> [!SENIOR]
> Add the governance angle: the module graph is enforced by Gradle, but a DI graph can still sneak in cross-feature coupling if teams bind concrete types in shared modules. Code ownership of `:api` modules, a lint or dependency-analysis rule that `:impl` never depends on another `:impl`, and review of every new `@Binds` in core modules keep the boundaries real as the team grows.

### Q13. Compile-time versus runtime DI: what are the trade-offs?

Compile-time DI (Dagger, Hilt, kotlin-inject, Metro) resolves the graph during the build and generates plain factory code. Missing or duplicate bindings and scope violations are build errors, and runtime cost is just constructor calls. The price is build time (annotation processing or a compiler plugin), a steeper learning curve and sometimes cryptic errors.

Runtime DI (Koin, hand-written registries) resolves definitions from a map when they are requested. There is no build cost and the DSL is approachable, but a missing definition is a crash on the path that needs it, unless a test verifies the module graph, and resolution has a small runtime cost. For a large app with many contributors I lean towards compile-time validation; for a small app, a KMP project on a deadline, or a team new to DI, runtime DI can be the better trade. The next two pages cover the frameworks.

### Q14. Where do Kotlin features like default arguments, function types and context parameters fit?

They are lightweight DI tools. Default arguments are fine for leaf values with one sensible production choice, such as a `Clock`, and tests override them. Function types are excellent narrow seams: inject `suspend () -> String` for "get the current token" instead of a whole `AuthRepository`, which is trivial to fake.

Context parameters (stable since Kotlin 2.4) pass contextual values implicitly but visibly through call chains; they suit cross-cutting context such as a logger or a transaction, not building an object graph. None of these replaces a composition root; they reduce how much the root has to wire.

### Q15. Is `CompositionLocal` a dependency injection mechanism?

Technically it is implicit parameter passing down the composition tree, so it is closer to a scoped service locator than to DI. It is appropriate for values that are genuinely ambient to the UI: theme, density, layout direction, an image loader, a haptics helper.

It is a poor fit for repositories or use cases: it hides the dependency from the composable signature, previews and tests break if you forget to provide it, and data access becomes coupled to composition. I keep composables taking state and lambdas, and inject data-layer objects into the ViewModel.

### Q16. How would you model a logged-in user session in your DI graph?

As its own lifetime between app scope and screen scope. A `SessionContainer` (or a custom Hilt component) is created on login with the user ID and holds that user's repositories, sync jobs and caches. App-scoped objects never depend on it; screens obtain the current session from a `SessionManager` exposing a `StateFlow`. On logout the manager cancels the session's coroutine scope, clears in-memory caches and drops the container, so nothing of the old user survives.

That makes "data from user A shown to user B after switching accounts" a structural impossibility rather than a checklist item, and it also makes multi-account support a matter of holding more than one container.

> [!SENIOR]
> Mention the edge cases a lead would think about: background work (WorkManager jobs must carry the user ID and refuse to run for a session that no longer exists), push messages arriving for a logged-out user, and analytics identities being reset at the same moment as the session.

### Q17. Your app's cold start is slow and a profile shows most time in object construction during `Application.onCreate`. How do you use DI to fix it?

First find what is constructed eagerly: SDK initialisation in `onCreate`, singletons injected into the `Application` or the first Activity, and their transitive graphs (a database opened because a repository is constructed because the analytics tracker depends on it).

Then cut the critical path: inject `Lazy` or `Provider` for dependencies the first screen does not need immediately, move SDK initialisation to first use or to a background coroutine (App Startup with lazy initialisers for content-provider-based SDKs), avoid opening the database until the first query, and keep the first screen's graph small. Measure with a startup macrobenchmark before and after, comparing time to initial display and time to full display.

## Problem solving

### Problem 1: Refactor hidden dependencies into an injectable, testable class

This class is impossible to unit test. Refactor it and write one test.

```kotlin
class SessionTimeoutChecker {
    fun isExpired(): Boolean {
        val prefs = MyApp.instance.getSharedPreferences("session", 0)
        val lastActive = prefs.getLong("last_active", 0L)
        return System.currentTimeMillis() - lastActive > 30 * 60 * 1000
    }
}
```

#### Solution

The hidden dependencies are the application singleton, `SharedPreferences` and the wall clock. Make each explicit and narrow: the class does not need preferences, it needs "the last active time".

```kotlin
import java.time.Clock
import java.time.Duration
import java.time.Instant

fun interface LastActiveSource { fun lastActive(): Instant? }

class SessionTimeoutChecker(
    private val lastActive: LastActiveSource,
    private val clock: Clock,
    private val timeout: Duration = Duration.ofMinutes(30),
) {
    fun isExpired(): Boolean {
        val last = lastActive.lastActive() ?: return true   // never active: treat as expired
        return Duration.between(last, clock.instant()) > timeout
    }
}

// Production wiring at the composition root
// val checker = SessionTimeoutChecker(
//     lastActive = { prefs.getLong("last_active", 0L).takeIf { it > 0 }?.let(Instant::ofEpochMilli) },
//     clock = Clock.systemUTC(),
// )
```

```kotlin
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SessionTimeoutCheckerTest {
    private val now = Instant.parse("2026-12-19T12:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)

    @Test fun activeTwentyMinutesAgoIsNotExpired() {
        val checker = SessionTimeoutChecker({ now.minusSeconds(20 * 60) }, clock)
        assertFalse(checker.isExpired())
    }

    @Test fun activeFortyMinutesAgoIsExpired() {
        val checker = SessionTimeoutChecker({ now.minusSeconds(40 * 60) }, clock)
        assertTrue(checker.isExpired())
    }

    @Test fun neverActiveIsExpired() {
        assertTrue(SessionTimeoutChecker({ null }, clock).isExpired())
    }
}
```

Choices worth explaining: a `fun interface` gives the narrowest seam (a lambda in tests), `Clock` makes time deterministic, the timeout becomes a parameter with a default, and the missing-value case is now explicit instead of relying on `0L`. The class is pure Kotlin, so the tests run on the JVM in milliseconds. Constant time per call.

### Problem 2: A tiny runtime container with cycle detection

Write a minimal type-keyed container supporting `single` (one instance, created lazily) and `factory` (new instance per call), and detect dependency cycles with a clear error. Then explain what a compile-time framework does differently.

#### Solution

```kotlin
import kotlin.reflect.KClass

class Container {
    private sealed interface Definition {
        val create: Container.() -> Any
    }
    private class Single(override val create: Container.() -> Any) : Definition {
        @Volatile var instance: Any? = null
    }
    private class Factory(override val create: Container.() -> Any) : Definition

    private val definitions = mutableMapOf<KClass<*>, Definition>()
    // Per-thread resolution stack, used to detect cycles and build readable errors
    private val resolving = ThreadLocal.withInitial { ArrayDeque<KClass<*>>() }

    fun <T : Any> single(type: KClass<T>, create: Container.() -> T) {
        check(definitions.put(type, Single(create)) == null) { "Duplicate binding for ${type.simpleName}" }
    }

    fun <T : Any> factory(type: KClass<T>, create: Container.() -> T) {
        check(definitions.put(type, Factory(create)) == null) { "Duplicate binding for ${type.simpleName}" }
    }

    inline fun <reified T : Any> get(): T = get(T::class)

    fun <T : Any> get(type: KClass<T>): T {
        val definition = definitions[type]
            ?: error("No binding for ${type.simpleName}. Path: ${path(type)}")
        val stack = resolving.get()
        if (type in stack) error("Dependency cycle: ${path(type)}")
        stack.addLast(type)
        try {
            @Suppress("UNCHECKED_CAST")
            return when (definition) {
                is Factory -> definition.create(this) as T
                is Single -> (definition.instance ?: synchronized(definitions) {   // one lock for the container
                    definition.instance ?: definition.create(this).also { definition.instance = it }
                }) as T
            }
        } finally {
            stack.removeLast()
        }
    }

    private fun path(next: KClass<*>): String =
        (resolving.get() + next).joinToString(" -> ") { it.simpleName ?: "?" }
}

// Usage
class A(val b: B)
class B(val a: A)

fun main() {
    val c = Container().apply {
        single(A::class) { A(get()) }
        single(B::class) { B(get()) }
    }
    c.get<A>() // IllegalStateException: Dependency cycle: A -> B -> A
}
```

Resolution is O(d) in the depth of the dependency chain plus a hash lookup per node; singletons use double-checked locking so concurrent first access creates one instance. The cycle check works per thread, because a resolution chain runs on one thread. That is only safe with one lock for the whole container: with a lock per definition, two threads that enter a cycle from opposite ends would deadlock before either could detect it.

What compile-time DI does differently: Dagger, Hilt, kotlin-inject and Metro build this graph during compilation. The equivalent of the `No binding` error, the duplicate check and the cycle check run on the whole graph at build time, so a cycle on a rarely used path is found before release rather than by a user. The generated code is a set of direct constructor calls with `DoubleCheck`-style providers for scoped bindings, with no map lookups or casts at runtime. The price is build time and the need for an annotation processor or compiler plugin.

### Problem 3: Find the leak in this DI setup

```kotlin
class AnalyticsTracker(private val context: Context) {
    fun track(event: String) { /* uses context.getString(...) and context.packageName */ }
}

class AppContainer {
    var tracker: AnalyticsTracker? = null
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val container = (application as MyApp).container
        if (container.tracker == null) {
            container.tracker = AnalyticsTracker(this)
        }
    }
}
```

Explain the bugs and fix the wiring.

#### Solution

Three problems:

1. **Captive dependency and leak**: the app-scoped container holds an `AnalyticsTracker` that captured the first `MainActivity`. After rotation or navigation the Activity is destroyed but stays reachable from the `Application`, with its whole view hierarchy.
2. **Stale resources**: `getString` on the old Activity context returns strings for the old configuration (locale or night mode changes are not reflected).
3. **Construction in the wrong place**: a consumer constructs a dependency and writes it into the container, so the container's contents depend on which screen ran first. A Worker or a Service that runs before any Activity will find it null.

Fix: the container constructs the tracker itself, with the application context, lazily.

```kotlin
import android.content.Context

class AnalyticsTracker(private val appContext: Context) {
    fun track(event: String) { /* appContext.packageName, appContext.getString(...) */ }
}

class AppContainer(context: Context) {
    private val appContext = context.applicationContext
    val tracker: AnalyticsTracker by lazy { AnalyticsTracker(appContext) }
}

class MyApp : android.app.Application() {
    val container by lazy { AppContainer(this) }
}

// MainActivity only consumes: (application as MyApp).container.tracker.track("open_main")
```

If the tracker needs localised strings that follow the current configuration, it should take resource IDs and resolve them where a current context exists, or receive the string as a parameter. LeakCanary would flag the original version on the first rotation with a trace from `MyApp` through `AppContainer.tracker` to the destroyed `MainActivity`.

## Recap

- DI: classes receive dependencies instead of creating or fetching them. The graph is assembled at one composition root, the `Application` or its container.
- Service locator pulls from a registry and hides dependencies; DI pushes through constructors. Pull at the framework edges, push everywhere else.
- Prefer constructor injection. Field injection is for framework-constructed classes; `FragmentFactory`, `WorkerFactory`, ViewModel factories and `AppComponentFactory` widen constructor injection on Android.
- Manual DI with an `AppContainer`, lazy properties and ViewModel factories is real DI and a valid choice for small apps and libraries.
- A scope is a lifetime. Dependencies must live at least as long as their consumers; violating that is a captive dependency, the source of Activity leaks and cross-user data leaks.
- `Lazy` defers construction (start-up), `Provider` gives fresh instances (short-lived collaborators, cycles).
- DI's main payoff is testing: constructor calls with fakes, injected dispatchers and clocks, swappable modules for integration tests.
- Multi-module: interfaces in `:api`, `internal` implementations in `:impl`, binding in `:app` or through Hilt aggregation.
- Compile-time DI catches graph errors at build time at a build-time cost; runtime DI is lighter but fails at runtime unless verified in tests.
