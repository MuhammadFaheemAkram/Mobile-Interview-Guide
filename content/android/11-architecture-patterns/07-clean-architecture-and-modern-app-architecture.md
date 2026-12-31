---
title: Clean Architecture & Modern App Architecture
summary: Google's recommended UI, domain and data layers, Clean Architecture and its dependency rule, when use cases earn their place, models per layer, Now in Android as a reference, feature module boundaries, architecture decision records and how to evolve architecture in a large team.
level: senior
tags: [android, kotlin, architecture, clean-architecture, layers, use-cases, modularization, adr, now-in-android]
checked: 2026-12-23
---

## Overview

A pull request adds a Mute button to a chat screen, and with it this class and a test:

```kotlin
class MuteChatUseCase @Inject constructor(private val chats: ChatRepository) {
    suspend operator fun invoke(chatId: String) = chats.mute(chatId)
}
```

The first reviewer writes: "Please delete it. It only forwards a call." The second answers: "Please keep it. In this app, ViewModels never touch repositories." Both have a team rule on their side, and neither has said what the class protects. If a mute must also be refused in announcement channels, the class has a job. Today it has none. Every layer on this page has to pass the same test: which decision lives here?

Two bodies of guidance shape how Android apps are structured:

1. **Google's guide to app architecture**: a UI layer, an optional domain layer and a data layer, built on separation of concerns, a single source of truth and unidirectional data flow. **Now in Android** (NiA) is the reference app that applies it.
2. **Clean Architecture** (Robert C. Martin): concentric layers where source-code dependencies only point inwards, towards business rules, so frameworks, UI and databases can change without touching the core.

Most production apps blend the two. Interviewers want to hear **why** layers exist (testability, change isolation, parallel work, build speed), where you draw the boundaries, and, at lead level, how you evolve an architecture across many teams without stopping feature work.

> [!NOTE]
> Screen-level patterns are in **MVC, MVP & MVVM** and **MVI & Unidirectional Data Flow**. Gradle module mechanics are in **Modularization Strategies** and **Build Variants, Flavors & Convention Plugins**. Offline sync is in **Offline-First & Sync**. This page is about layers, boundaries and how architecture is governed.

## How it works under the hood

### Google's recommended architecture

```mermaid
flowchart TD
  subgraph UI["UI layer"]
    E["UI elements: composables or Views"]
    SH["State holders: ViewModels"]
  end
  subgraph DOM["Domain layer, optional"]
    UC["Use cases"]
  end
  subgraph DATA["Data layer"]
    R["Repositories"]
    DS1["Local data source: Room, DataStore"]
    DS2["Remote data source: Retrofit, Ktor"]
  end
  E -->|"events"| SH
  SH -->|"UiState"| E
  SH --> UC
  SH --> R
  UC --> R
  R --> DS1
  R --> DS2
```

The rules Google's guidance gives, in practice:

| Layer | Owns | Exposes | Rules |
| --- | --- | --- | --- |
| UI | Rendering and screen state | `StateFlow<UiState>` from ViewModels; events into ViewModels | No business logic in composables; ViewModels hold no Views, Activities or `Context` |
| Domain (optional) | Reusable or complex business logic | Use cases, usually `operator fun invoke` | Pure Kotlin, main-safe, stateless (no mutable data), one action per use case |
| Data | Application data and business rules about data | Repositories with `Flow` for reads and `suspend` for writes | Main-safe; one repository per data type; data sources are used only by repositories; the repository is the single source of truth or decides which source is |

Two details people miss:

- In Google's diagram, **arrows point down**: use cases depend on repository classes in the data layer. That is the opposite of Clean Architecture's rule, where the data layer implements interfaces owned by the domain.
- The domain layer is explicitly **optional**. Google suggests it when logic is complex or reused by several ViewModels, not as a mandatory layer.

### Clean Architecture and the dependency rule

```mermaid
flowchart LR
  F["Frameworks and drivers: Compose, Room, Retrofit, WorkManager"] --> A["Interface adapters: ViewModels, repository implementations, mappers"]
  A --> U["Use cases: application business rules"]
  U --> EN["Entities: enterprise business rules and domain models"]
```

The **dependency rule**: source-code dependencies point only inwards. Nothing in an inner circle may name anything in an outer circle: no Room annotations on domain models, no Retrofit types in use cases, no `android.*` imports in the domain.

How it is achieved: **dependency inversion**. The use case needs data, so it declares an interface (`OrderRepository`) in the domain. The data layer implements it (`OfflineFirstOrderRepository`) and depends on the domain. At runtime the DI graph in the app module connects them. Control flows outwards (use case calls repository), but the source dependency points inwards.

| Aspect | Google's guide | Clean Architecture |
| --- | --- | --- |
| Domain layer | Optional | Central, mandatory |
| Who owns repository interfaces | Data layer (often concrete classes or interfaces in `core:data`) | Domain layer |
| Dependency direction | UI to domain to data | UI and data both to domain |
| Domain models | Data layer models used directly where convenient | Separate entities, mapped at the boundary |
| Typical cost | Lower | More interfaces, models and mappers |
| Best fit | Most apps, especially data-driven ones | Complex domains, multiple data sources per concept, KMP sharing, very large teams |

> [!SENIOR]
> State the trade-off directly: the inversion is worth it when the domain is valuable and stable and the data side changes (several backends, a migration from REST to GraphQL, an SDK swap). For a thin client over one API, Google's simpler layering with interfaces only where tests or modules need them is usually better engineering.

### What layers buy you on Android

The reasons are concrete, not aesthetic:

1. **Testability**: ViewModels tested with fake repositories on the JVM; use cases tested as pure functions; repositories tested with fake data sources and an in-memory database.
2. **Change isolation**: a backend field rename touches a DTO and a mapper, not 30 screens.
3. **Lifecycle safety**: data operations live in repositories scoped to the app, not in Activities that die on rotation.
4. **Parallel work and ownership**: teams own features and core modules with clear APIs.
5. **Build speed**: with modules aligned to layers and features, a change recompiles only its dependents.
6. **Platform independence**: domain and data in pure Kotlin can move to KMP `commonMain`.

### Use cases: when useful, when ceremony

A use case (interactor) encapsulates one piece of business logic: `GetFollowableTopicsUseCase`, `PlaceOrderUseCase`, `CalculateDeliveryFeeUseCase`.

Useful when:

| Situation | Example |
| --- | --- |
| Combines several repositories | Feed items joined with user bookmarks and followed topics |
| Logic reused by several ViewModels | Price calculation rules (tax, discounts) shared by cart, checkout and order history |
| Non-trivial business rule | Eligibility for a promotion based on account age, region and order history |
| A multi-step operation with ordering | Validate cart, reserve stock, create payment intent, place order |
| Shared with iOS via KMP | Domain rules in `commonMain` used by both apps |
| Enforces an invariant at one entry point | "Log out" clears session, caches, pending work and analytics identity |

Ceremony when:

```kotlin
// Adds a file, a DI binding and a test, and protects nothing.
class GetUserUseCase(private val repo: UserRepository) {
    operator fun invoke(id: String) = repo.getUser(id)
}
```

A rule many teams adopt: ViewModels may call repositories directly; introduce a use case when the logic is reused, combines sources or encodes a rule worth testing alone. The opposite rule ("ViewModels only talk to use cases") gives consistency at the price of pass-through classes; it is defensible in very large codebases where uniformity reduces review cost, but it should be a conscious decision recorded in an ADR.

Conventions for good use cases:

- Named verb plus noun plus `UseCase`, exposing one `operator fun invoke` (suspend or returning `Flow`).
- **Stateless**: no mutable fields, so a new instance per injection is fine and they are safe to share.
- **Main-safe**: move blocking or CPU work to the right dispatcher inside, typically via an injected dispatcher.
- Return domain types, not DTOs or Room entities.

### Models per layer

| Model | Lives in | Shaped by | Example |
| --- | --- | --- | --- |
| Network DTO | Remote data source | Backend JSON contract | `NetworkOrder(@SerialName("order_id") val id: String, ...)` |
| Database entity | Local data source | Table schema, indices, relations | `OrderEntity` with `@Entity` and `@PrimaryKey` |
| Domain or external model | Domain or `core:model` | Business meaning | `Order(id, items, total: Money, status: OrderStatus)` |
| UI model | UI layer | What the screen renders | `OrderRowUi(id, title, total, statusColorRole)` |

Separate models cost mappers, but they decouple change: a backend rename does not reach the UI, a schema migration does not reach the domain. The pragmatic middle ground used by NiA is a shared `core:model` module with plain Kotlin models used across data and UI, plus DTOs and entities that only the data modules can see. Locale-dependent formatting then happens in the UI or a UI mapper, so it stays correct after a language change.

### Now in Android as a reference

NiA is Google's open-source sample that applies the guidance at production quality. Its main ideas:

| Area | What NiA does | What to take from it |
| --- | --- | --- |
| Modules | `app`; `feature:*` split into `api` (navigation keys) and `impl`; `core:data`, `core:database`, `core:datastore`, `core:network`, `core:model`, `core:domain`, `core:designsystem`, `core:ui`, `core:common`, `core:testing`; `sync` | Feature `impl` modules depend on other features' `api` only, never on their `impl` |
| Build logic | Convention plugins in an included `build-logic` build, and a version catalog | Module build files shrink to a few lines and stay consistent |
| Data | Offline-first repositories: reads are `Flow`s from Room or DataStore; writes are `suspend` functions | Local storage is the source of truth; the network only fills it |
| Sync | A WorkManager `SyncWorker` enqueued at startup, retried with exponential backoff | Background sync survives process death and respects constraints |
| Domain | A small `core:domain` with use cases like `GetFollowableTopicsUseCase` that combine repository streams | Use cases where they add value, not for everything |
| UI state | Sealed `UiState` interfaces, flows converted to `StateFlow` with `stateIn` | UDF throughout |
| Testing | Test doubles (test repositories) instead of mocking libraries; Roborazzi screenshot tests; `demo` and `prod` flavors | Fakes implement the real interface and are shared through a testing module |

> [!WARNING]
> NiA is a reference, not a template. It is a mid-size app maintained by a small team with no real backend constraints, authentication, payments or legacy. Copy its principles (module boundaries, convention plugins, offline-first, fakes), then size the structure to your app. A 3-screen app with 20 modules is a maintenance cost, not good architecture.

### Feature modules and boundaries

```mermaid
flowchart TD
  APP["app: wiring, navigation host, DI root"] --> FAI["feature:orders:impl"]
  APP --> FCI["feature:checkout:impl"]
  FAI --> FCA["feature:checkout:api"]
  FCI --> FAA["feature:orders:api"]
  FAI --> CD["core:data"]
  FCI --> CD
  FAI --> UI["core:ui and core:designsystem"]
  FCI --> UI
  CD --> CM["core:model"]
  CD --> NET["core:network"]
  CD --> DB["core:database"]
  FCI --> DOM["core:domain"]
  DOM --> CD
```

Rules that keep boundaries real:

1. **`impl` never depends on another feature's `impl`.** Cross-feature navigation goes through keys or routes in the other feature's `api` module.
2. **Only the app module sees everything.** It assembles the DI graph and the navigation graph.
3. **`implementation` over `api` in Gradle**, so transitive types do not leak and changes do not ripple.
4. **`internal` by default** inside modules; only the module's API is public.
5. **Core modules do not depend on features.** Dependencies point from features to core.
6. **Enforce rules with tooling**, not documentation: a Gradle check on project dependencies, architecture tests (ArchUnit on the JVM, or Konsist for Kotlin) and module graph reports in CI.

A boundary that only exists in a diagram is ignored by the third sprint. A boundary that fails the build is respected.

### Error and threading contracts across layers

Each layer has a contract that keeps the next one simple:

| Boundary | Threading contract | Error contract |
| --- | --- | --- |
| Data source to repository | May block or suspend; repository moves to `Dispatchers.IO` if needed | Throws transport exceptions (`IOException`, `HttpException`) |
| Repository to domain or UI | Main-safe: callable from the main thread | Returns domain results or throws typed domain exceptions; never leaks `HttpException` |
| Use case to ViewModel | Main-safe | Domain result type (`sealed` result or `Result`) for expected failures |
| ViewModel to UI | State on the main thread via `StateFlow` | Errors mapped to UI state (message resource, retry flag) |

Main-safety at the repository boundary is the rule that matters most: it means no caller ever needs to know which dispatcher to use.

### Architecture decision records

An **ADR** is a short document that records one significant decision, its context and its consequences. The common format (from Michael Nygard) is:

- **Title**: "ADR-012: Feature modules use api and impl split".
- **Status**: proposed, accepted, deprecated, superseded by ADR-N.
- **Context**: the forces and constraints at the time.
- **Decision**: what we will do, stated actively.
- **Consequences**: what becomes easier and harder, including costs we accept.

ADRs live in the repository (for example `docs/adr/`), go through code review like code, and are never edited after acceptance except to change status. Their value shows up a year later, when someone asks "why do we have use cases for everything?" and the answer, with its context, is one file away. That is how an architecture survives team turnover.

### Evolving architecture in a large team

Architecture in a large app is never designed once; it is migrated continuously. The tools:

| Tool | What it is | Example |
| --- | --- | --- |
| Strangler fig | New code built in the target shape alongside the old, traffic moved over gradually | New screens in Compose and MVI inside new feature modules; old Fragments retired one by one |
| Golden path | The easiest way to do something is the right way | A feature module template, convention plugins and a base ViewModel generate a correct feature in minutes |
| Fitness functions | Automated checks that architecture rules hold | CI fails if `feature:*:impl` depends on another `impl`, or if a domain module imports `android.*` |
| Deprecation with lint | Make old patterns visible and blocked for new code | A custom lint rule flags new usages of the legacy `EventBus`, with a baseline for existing ones |
| Migration tracking | Measure progress so it finishes | A dashboard of modules still on kapt, screens still using LiveData, lines in the legacy `app` module |
| RFC plus ADR | Proposals discussed, then decisions recorded | A two-page RFC to adopt Navigation 3, reviewed by feature leads, accepted as an ADR |

> [!SENIOR]
> At lead level, the question is less "what is the right architecture" and more "how do 60 engineers converge on it without a freeze". The answer is: make the target explicit (ADRs), make it the easiest path (templates, convention plugins), make regressions impossible (fitness functions), make progress visible (metrics), and migrate opportunistically when a feature is touched anyway.

## Code examples

### A complete vertical slice: data, domain and UI

```kotlin
// core:model (pure Kotlin)
data class Order(
    val id: String,
    val items: List<OrderItem>,
    val total: Money,
    val status: OrderStatus,
    val placedAt: Instant,
)

enum class OrderStatus { PENDING, PREPARING, ON_THE_WAY, DELIVERED, CANCELLED, UNKNOWN }

// core:network: not `internal`, because core:data is another module; only core:data depends on this one
@Serializable
data class NetworkOrder(
    @SerialName("order_id") val id: String,
    val items: List<NetworkOrderItem>,
    @SerialName("total_minor") val totalMinor: Long,
    val currency: String,
    val status: String,
    @SerialName("placed_at") val placedAt: String,
    @SerialName("updated_at") val updatedAt: String,
)

interface OrdersNetworkDataSource {
    suspend fun fetchOrders(updatedSince: Instant?): List<NetworkOrder>
    suspend fun cancel(orderId: String)
}

// core:database
@Entity(tableName = "orders")
data class OrderEntity(
    @PrimaryKey val id: String,
    val totalMinor: Long,
    val currency: String,
    val status: String,
    val placedAtEpochMs: Long,
)

@Dao
interface OrderDao {
    @Transaction // OrderWithItems is a @Relation, so two queries must see the same data
    @Query("SELECT * FROM orders ORDER BY placedAtEpochMs DESC")
    fun observeAll(): Flow<List<OrderWithItems>>

    @Upsert
    suspend fun upsert(orders: List<OrderEntity>)

    @Upsert
    suspend fun upsertItems(items: List<OrderItemEntity>)

    @Transaction
    suspend fun upsertWithItems(rows: List<OrderWithItems>) {
        upsert(rows.map { it.order })
        upsertItems(rows.flatMap { it.items })
    }

    @Query("UPDATE orders SET status = :status WHERE id = :id")
    suspend fun updateStatus(id: String, status: String)
}
```

```kotlin
// core:data (mapping transport errors to domain errors is left out for brevity)
interface OrdersRepository {
    fun observeOrders(): Flow<List<Order>>         // reads: a stream from the source of truth
    suspend fun refresh()                           // writes and sync: suspend, main-safe
    suspend fun cancel(orderId: String)
}

internal class OfflineFirstOrdersRepository @Inject constructor(
    private val dao: OrderDao,
    private val network: OrdersNetworkDataSource,
    private val syncState: SyncStateStore,
    @Dispatcher(IO) private val io: CoroutineDispatcher,
) : OrdersRepository {

    override fun observeOrders(): Flow<List<Order>> =
        dao.observeAll().map { rows -> rows.map(OrderWithItems::asExternalModel) }

    override suspend fun refresh() = withContext(io) {
        val since = syncState.lastOrdersSync()
        val fresh = network.fetchOrders(since)
        dao.upsertWithItems(fresh.map(NetworkOrder::asEntityWithItems))
        // Cursor on updated_at: with placed_at, later status changes to old orders would be missed.
        syncState.setLastOrdersSync(fresh.maxOfOrNull { Instant.parse(it.updatedAt) } ?: since)
    }

    override suspend fun cancel(orderId: String) = withContext(io) {
        network.cancel(orderId)                      // server first: cancellation must be confirmed
        dao.updateStatus(orderId, OrderStatus.CANCELLED.name)
    }
}

// Mappers live next to the types they read, and are internal to the data side.
internal fun OrderWithItems.asExternalModel() = Order(
    id = order.id,
    items = items.map { it.asExternalModel() },
    total = Money(order.totalMinor, Currency.getInstance(order.currency)),
    // valueOf() would throw, and break the stream, when the backend adds a status.
    status = OrderStatus.entries.firstOrNull { it.name == order.status } ?: OrderStatus.UNKNOWN,
    placedAt = Instant.ofEpochMilli(order.placedAtEpochMs),
)
```

```kotlin
// core:domain: a use case that earns its place (combines two repositories and a rule)
class GetActiveOrdersWithEtaUseCase @Inject constructor(
    private val orders: OrdersRepository,
    private val tracking: CourierTrackingRepository,
    private val clock: Clock,
) {
    operator fun invoke(): Flow<List<ActiveOrder>> =
        combine(orders.observeOrders(), tracking.observeEtas()) { all, etas ->
            all.filter { it.status in ACTIVE }
                .map { order ->
                    ActiveOrder(
                        order = order,
                        eta = etas[order.id],
                        isLate = etas[order.id]?.let { it < clock.instant() } ?: false,
                    )
                }
        }

    private companion object {
        val ACTIVE = setOf(OrderStatus.PENDING, OrderStatus.PREPARING, OrderStatus.ON_THE_WAY)
    }
}
```

```kotlin
// feature:orders:impl
@HiltViewModel
class OrdersViewModel @Inject constructor(
    getActiveOrders: GetActiveOrdersWithEtaUseCase,
    private val ordersRepository: OrdersRepository,   // direct repository use is fine for simple writes
) : ViewModel() {

    val uiState: StateFlow<OrdersUiState> = getActiveOrders()
        .map<List<ActiveOrder>, OrdersUiState> { OrdersUiState.Success(it.map(ActiveOrder::toRow)) }
        .catch { emit(OrdersUiState.Error) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), OrdersUiState.Loading)

    fun onCancel(id: String) {
        viewModelScope.launch {
            runCatchingNonCancellable { ordersRepository.cancel(id) }
            // failure handling as UI state omitted for brevity
        }
    }
}

sealed interface OrdersUiState {
    data object Loading : OrdersUiState
    data class Success(val rows: List<OrderRowUi>) : OrdersUiState
    data object Error : OrdersUiState
}
```

`runCatchingNonCancellable` is a small project helper that catches exceptions but rethrows `CancellationException`. Note the threading contract: the ViewModel never chooses a dispatcher, because the repository is main-safe.

### Removing a pass-through use case

```diff
 @HiltViewModel
 class ProfileViewModel @Inject constructor(
-    private val getUser: GetUserUseCase,
-    private val updateUserName: UpdateUserNameUseCase,
+    private val users: UserRepository,
 ) : ViewModel() {
-    val user = getUser(userId).stateIn(viewModelScope, WhileSubscribed(5_000), null)
-    fun rename(name: String) = viewModelScope.launch { updateUserName(userId, name) }
+    val user = users.observeUser(userId).stateIn(viewModelScope, WhileSubscribed(5_000), null)
+    fun rename(name: String) = viewModelScope.launch { users.updateName(userId, name) }
 }
-
-class GetUserUseCase @Inject constructor(private val repo: UserRepository) {
-    operator fun invoke(id: String) = repo.observeUser(id)
-}
-
-class UpdateUserNameUseCase @Inject constructor(private val repo: UserRepository) {
-    suspend operator fun invoke(id: String, name: String) = repo.updateName(id, name)
-}
```

If name validation rules later appear (length, profanity filter, uniqueness check), that is the moment to add `UpdateUserNameUseCase` with the rule inside, used by both the profile and onboarding screens.

### Clean Architecture variant: interfaces owned by the domain

```kotlin
// :domain (pure Kotlin JVM module, no Android plugin)
interface PaymentGateway {
    // A retry sends the same key, so an unknown outcome (a timeout) cannot charge twice.
    suspend fun authorise(amount: Money, method: PaymentMethodId, idempotencyKey: String): AuthorisationResult
}

sealed interface AuthorisationResult {
    data class Authorised(val reference: String) : AuthorisationResult
    data class Declined(val reason: DeclineReason) : AuthorisationResult
    data object NeedsChallenge : AuthorisationResult
}

class PlaceOrderUseCase(
    private val cart: CartRepository,
    private val gateway: PaymentGateway,
    private val orders: OrderSubmission,
) {
    suspend operator fun invoke(method: PaymentMethodId): PlaceOrderResult {
        val snapshot = cart.snapshot()
        if (snapshot.items.isEmpty()) return PlaceOrderResult.EmptyCart
        if (!snapshot.allInStock) return PlaceOrderResult.OutOfStock(snapshot.unavailable)

        // checkoutId is created and saved once per checkout, before the first attempt.
        return when (val auth = gateway.authorise(snapshot.total, method, idempotencyKey = snapshot.checkoutId)) {
            is AuthorisationResult.Authorised -> PlaceOrderResult.Placed(orders.submit(snapshot, auth.reference))
            is AuthorisationResult.Declined -> PlaceOrderResult.PaymentDeclined(auth.reason)
            AuthorisationResult.NeedsChallenge -> PlaceOrderResult.ChallengeRequired
        }
    }
}

// :data:payments (Android library) depends on :domain and implements its interface
internal class CardPaymentGateway @Inject constructor(
    private val sdk: PaymentSdkWrapper,
) : PaymentGateway {
    override suspend fun authorise(
        amount: Money,
        method: PaymentMethodId,
        idempotencyKey: String,
    ): AuthorisationResult =
        sdk.confirm(amount.minorUnits, amount.currency.currencyCode, method.value, idempotencyKey).toDomain()
}
```

The payment SDK can be replaced, or a second provider added for one region, without touching `PlaceOrderUseCase` or its tests. That is the case where Clean Architecture's inversion pays off.

### Module build files with convention plugins

```kotlin
// feature/orders/impl/build.gradle.kts
plugins {
    alias(libs.plugins.app.android.feature)     // applies library, compose, hilt and common deps
}

android {
    namespace = "com.example.feature.orders.impl"
}

dependencies {
    implementation(projects.feature.orders.api)
    implementation(projects.feature.checkout.api)   // navigate to checkout by key only
    implementation(projects.core.domain)
    implementation(projects.core.data)
    testImplementation(projects.core.testing)
}
```

```kotlin
// feature/orders/api/build.gradle.kts: tiny, stable, cheap to depend on
plugins {
    alias(libs.plugins.app.jvm.library)
    alias(libs.plugins.kotlin.serialization)
}

dependencies {
    implementation(libs.kotlinx.serialization.core)
}
```

```kotlin
// feature/orders/api/src/main/kotlin/com/example/feature/orders/api/OrdersKeys.kt
@Serializable data object OrdersListKey
@Serializable data class OrderDetailKey(val orderId: String)
```

Project accessors such as `projects.feature.orders.api` come from Gradle's type-safe project accessors (`enableFeaturePreview("TYPESAFE_PROJECT_ACCESSORS")` in `settings.gradle.kts`).

### A fitness function: fail the build on forbidden module edges

```kotlin
// build-logic/convention/src/main/kotlin/ModuleBoundaryConventionPlugin.kt
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.ProjectDependency

class ModuleBoundaryConventionPlugin : Plugin<Project> {
    override fun apply(target: Project) {
        val self = target.path
        target.configurations.configureEach {
            withDependencies {
                filterIsInstance<ProjectDependency>().forEach { dep ->
                    val other = dep.path                       // ProjectDependency.getPath(), Gradle 8.11+
                    val selfIsFeatureImpl = self.startsWith(":feature:") && self.endsWith(":impl")
                    val otherIsFeatureImpl = other.startsWith(":feature:") && other.endsWith(":impl")
                    when {
                        selfIsFeatureImpl && otherIsFeatureImpl && other != self ->
                            throw GradleException("$self must not depend on $other. Depend on its :api module.")
                        self.startsWith(":core:") && other.startsWith(":feature:") ->
                            throw GradleException("Core module $self must not depend on feature $other.")
                        self == ":core:domain" && other in FORBIDDEN_FOR_DOMAIN ->
                            throw GradleException("$self must stay free of $other.")
                    }
                }
            }
        }
    }

    private companion object {
        val FORBIDDEN_FOR_DOMAIN = setOf(":core:database", ":core:network")
    }
}
```

This check reads only the project's own declared dependencies, so it stays compatible with the configuration cache and with project isolation, unlike scripts that walk every project from the root. Import-level rules (no `android.*` in the domain, no `androidx.room` in ViewModels) are better enforced with architecture tests such as Konsist, or by making the domain a plain JVM module so the Android SDK is not on its classpath at all.

### Fakes shared through a testing module

```kotlin
// core:testing
class TestOrdersRepository : OrdersRepository {
    private val orders = MutableSharedFlow<List<Order>>(replay = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val cancelled = mutableListOf<String>()
    var refreshError: Throwable? = null

    /** Test hook: push a new value as if the database changed. */
    fun send(value: List<Order>) { orders.tryEmit(value) }

    override fun observeOrders(): Flow<List<Order>> = orders
    override suspend fun refresh() { refreshError?.let { throw it } }
    override suspend fun cancel(orderId: String) { cancelled += orderId }
}
```

```kotlin
class GetActiveOrdersWithEtaUseCaseTest {
    private val orders = TestOrdersRepository()
    private val tracking = TestCourierTrackingRepository()
    private val clock = Clock.fixed(Instant.parse("2026-12-01T12:00:00Z"), ZoneOffset.UTC)
    private val useCase = GetActiveOrdersWithEtaUseCase(orders, tracking, clock)

    @Test
    fun `delivered orders are excluded and late orders are flagged`() = runTest {
        orders.send(listOf(order("a", OrderStatus.ON_THE_WAY), order("b", OrderStatus.DELIVERED)))
        tracking.send(mapOf("a" to Instant.parse("2026-12-01T11:50:00Z")))

        val result = useCase().first()

        assertEquals(listOf("a"), result.map { it.order.id })
        assertTrue(result.single().isLate)
    }
}
```

The fake implements the real interface, so when the interface changes, one class stops compiling and is fixed once, and its behaviour is written once instead of being stubbed again with `every {}` calls in each test. This is the NiA approach.

### An ADR in the repository

```text
docs/adr/0014-use-cases-only-for-shared-or-combined-logic.md

# ADR-0014: Use cases only for shared or combined logic

Status: Accepted (supersedes ADR-0006)

Context
ADR-0006 required every ViewModel to access data only through use cases.
After 18 months we have 212 use cases; 141 of them forward one call to a
repository. New engineers report confusion about where logic belongs, and
reviews spend time on naming pass-through classes.

Decision
ViewModels may call repositories directly. A use case is required when logic
(a) combines two or more repositories, (b) is used by two or more ViewModels,
or (c) encodes a business rule that needs its own tests. Existing
pass-through use cases are removed when their feature is next modified.

Consequences
+ Fewer classes and DI bindings; logic location is clearer.
+ Use cases signal real business logic.
- Two ways to reach data; reviewers must apply the criteria above.
- A lint check that forbade repository injection in ViewModels is removed.
```

The ADR is written with plain headings so it renders anywhere; in the repository it is a Markdown file reviewed like code.

## Pitfalls and interview traps

> [!TRAP]
> **"Clean Architecture means three modules: presentation, domain, data."** That is layering by technical type, and in a large app it produces three huge modules where every feature change touches all three. Clean Architecture is about dependency direction, not folder names. Large apps slice by feature first, then by layer inside or beside each feature.

> [!TRAP]
> **"The domain layer is mandatory in Google's architecture."** It is explicitly optional. Google recommends it for complex or reused logic. Saying "every app needs use cases" signals template thinking.

> [!TRAP]
> **Putting `@Entity` or `@Serializable` on domain models to avoid mappers.** It saves a mapper and couples the business model to a table schema and a JSON contract. Then a change to the backend contract can force a database migration. Mapping at the boundary is cheap insurance; the pragmatic alternative is one shared model module with DTOs and entities kept private.

> [!TRAP]
> **Repositories returning `LiveData` or exposing `MutableStateFlow`.** `LiveData` is a UI-layer, Android-bound type; repositories should expose `Flow` and `suspend` functions. Exposing a mutable flow lets any caller write the source of truth.

> [!WARNING]
> **Repositories that are not main-safe.** If `repo.save()` does blocking disk I/O on the caller's thread, every ViewModel must remember `withContext(Dispatchers.IO)`, and one that forgets causes jank or an ANR. Main-safety belongs at the repository boundary.

> [!TRAP]
> **"Use cases should hold state for the screen."** Use cases are stateless by guidance. State belongs to state holders (ViewModel) or to the data layer (repositories, caches). A use case with a mutable field shared through DI becomes a hidden global.

> [!WARNING]
> **Feature modules depending on each other's `impl`.** It starts with one shortcut ("I just need that composable") and ends in cycles, slow builds and features that cannot be removed. Navigate through `api` keys and move shared UI into `core:ui` or a design system.

> [!TRAP]
> **A `core:common` or `utils` module that everything depends on.** It becomes a dumping ground; a change to its public API recompiles every module that depends on it, and it pulls dependencies into modules that do not need them. Split by purpose (`core:coroutines`, `core:time`) or move code to its user.

> [!TRAP]
> **Architecture by diagram only.** Rules not enforced by Gradle visibility, module dependencies or tests are broken within weeks under deadline pressure. Interviewers like candidates who mention fitness functions.

> [!WARNING]
> **Big-bang rewrites.** Stopping features for months to "migrate to Clean Architecture" rarely finishes and is hard to justify to the business. Migrate incrementally with the strangler fig pattern and measure progress.

## Interview questions

### Q1. Describe Google's recommended app architecture.

Three layers. The **UI layer** has UI elements (composables or Views) and state holders (ViewModels) that expose UI state and handle events. The **data layer** has repositories, one per data type, that expose data as `Flow` and `suspend` functions and coordinate data sources such as Room, DataStore and network APIs. Between them is an **optional domain layer** of use cases for complex or reused business logic.

It is built on four principles: separation of concerns, driving UI from data models (ideally persistent ones), a single source of truth for each piece of data, and unidirectional data flow. Repositories are main-safe and the data layer's models are not tied to the UI.

### Q2. What is the dependency rule in Clean Architecture?

Source-code dependencies only point inwards, towards higher-level policy. Entities know nothing about use cases, use cases know nothing about ViewModels, Room or Retrofit, and frameworks are on the outside.

It is achieved with dependency inversion: when a use case needs data, it declares an interface that the outer data layer implements. Control flow goes outwards at runtime, but the compile-time dependency goes inwards.

The payoff is that business rules compile and test without Android, and you can change the database, network library or UI toolkit without touching them. On Android you can enforce it physically by making the domain a pure Kotlin JVM module: an `android.*` import then fails to compile.

### Q3. How does Google's layering differ from Clean Architecture?

The main difference is dependency direction. In Google's guide, use cases depend on repositories in the data layer, so the arrows go UI, domain, data. In Clean Architecture, the domain owns the repository interfaces and the data layer depends on the domain.

Google also makes the domain layer optional and is relaxed about separate domain models, while Clean Architecture treats both as central.

In practice many apps sit between: repository interfaces in a `core:data` or `core:domain` module, a shared model module, and use cases where they add value. I choose full inversion when the data side is volatile (several providers, a planned backend migration) or when the domain is shared through KMP.

### Q4. What is a use case, and when do you create one?

A use case is a class that encapsulates one piece of business logic, usually with a single `operator fun invoke`. It is stateless and main-safe and returns domain types.

I create one when the logic combines several repositories, is reused by more than one ViewModel, encodes a business rule worth testing alone, or orchestrates a multi-step operation like placing an order. I do not create one that only forwards a call to a repository; that adds a file, a binding and a test with no protection.

> [!SENIOR]
> Mention that this is a team-level decision worth recording. Some large organisations deliberately require use cases everywhere for uniformity; that is a valid trade-off if it is chosen consciously, and an ADR should say why and when to revisit it.

### Q5. Should ViewModels call repositories directly?

Yes, when there is no logic to encapsulate. Google's guidance allows the UI layer to use repositories directly, and Now in Android does it in many ViewModels.

The risk is business logic creeping into ViewModels. I guard against it with a clear criterion (logic that is reused, combines sources or is a business rule goes into a use case) and with code review. ViewModels should contain presentation logic: mapping to UI state, handling UI events, deciding what to show.

### Q6. Why have separate models per layer? Isn't that a lot of mapping?

Separate models isolate change. A network DTO follows the backend contract, a Room entity follows the schema, a domain model follows business meaning, and a UI model follows what the screen renders. When the backend renames a field, only the DTO and its mapper change.

The cost is mapping code and allocation, which is small compared to the coupling it removes. I use a pragmatic setup: DTOs and entities are visible only to the data modules, one shared `core:model` set is used by data, domain and UI, and UI-specific models only where formatting or display logic justifies them.

### Q7. What does "single source of truth" mean in the data layer?

Each piece of data has exactly one owner that is allowed to modify it, and everyone else reads from it. In an offline-first app the owner is the local database: the network writes into Room, and the UI observes Room through the repository's `Flow`.

This removes a class of bugs where the UI shows network data, then a different cached value, or two screens disagree about the same entity. It also means writes are "update the source of truth, then let the stream propagate", rather than updating several in-memory copies.

### Q8. What does main-safe mean, and which layer is responsible for it?

A main-safe function can be called from the main thread without blocking it. It does any blocking or CPU-heavy work by switching to an appropriate dispatcher inside itself.

The data layer is responsible: repositories and data sources make themselves main-safe (Room and Retrofit suspend functions already are), and use cases that do heavy computation switch to `Dispatchers.Default` internally. The ViewModel then launches coroutines in `viewModelScope` on the main dispatcher without thinking about threads. Injecting the dispatcher keeps it testable.

### Q9. How would you structure modules for a large app?

By feature first, with shared core modules. Each feature has an `api` module (navigation keys, maybe a small public interface) and an `impl` module (screens, ViewModels, feature-specific data). Core modules provide data, network, database, model, design system, UI utilities and testing helpers. The app module wires DI and navigation.

Rules: `impl` depends only on other features' `api`; core never depends on features; `implementation` over `api` in Gradle; `internal` by default. These are enforced by a convention plugin or a CI check.

The benefits are build speed (changing a feature recompiles that feature and the app), ownership (CODEOWNERS per module), and the ability to remove or experiment with a feature cleanly.

### Q10. What can you learn from Now in Android, and what would you not copy blindly?

Worth taking: offline-first repositories with Room as source of truth and WorkManager sync, feature `api`/`impl` modules, convention plugins in `build-logic` with a version catalog, sealed UI state with `stateIn`, test doubles instead of mocks shared through a testing module, screenshot tests, and `demo`/`prod` flavors for working without a backend.

Not to copy blindly: the number of modules for a small app, and the absence of concerns real apps have, such as authentication and token refresh, payments, feature flags, analytics, legacy View code and large teams with different release cadences. I treat it as a set of reference implementations, not a structure to clone.

### Q11. How do you enforce architecture rules in a codebase with 50 engineers?

With automation in three layers.

The build: module boundaries with `implementation` and `internal`, a pure JVM domain module, and a convention plugin that fails on forbidden project dependencies (feature `impl` to feature `impl`, core to feature).

Tests: architecture tests with Konsist or ArchUnit for import rules ("ViewModels do not import Room", "use cases end with UseCase and have one public function"), and custom lint checks for deprecated patterns with a baseline for old code.

Process: ADRs for decisions, module templates so the default is correct, CODEOWNERS on core modules, and a dependency graph report in CI so reviewers see new edges.

> [!SENIOR]
> The point to make is that documentation alone does not survive deadlines. Rules must fail the build or the PR check, with a clear message that says what to do instead.

### Q12. What is an ADR, and why should a mobile team write them?

An architecture decision record is a short file in the repository that captures one significant decision: context, the decision, its status and its consequences. Accepted ADRs are not edited; a new ADR supersedes an old one.

Mobile teams benefit because many decisions are long-lived and expensive to reverse: navigation library, DI framework, module structure, state management, minimum SDK. Without records, the reasoning leaves with the people who made it, and teams re-argue the same decisions or keep patterns whose original reason no longer applies. ADRs also make onboarding faster and turn architecture discussions into reviewable pull requests.

### Q13. How do you handle errors across layers?

Each layer translates errors into the vocabulary of the next one. Data sources throw transport exceptions. Repositories catch them and either return a domain result for expected failures (not found, unauthorised, offline) or rethrow as typed domain exceptions; `HttpException` never leaves the data layer. Use cases add business failures (`OutOfStock`, `PaymentDeclined`) as sealed results. ViewModels map those to UI state: a message resource, a retry action, a full-screen error.

Two rules: never swallow `CancellationException` (rethrow it in every catch-all), and do not model programming errors as results; let them crash and be reported.

### Q14. How do KMP plans affect your architecture?

They reward clean boundaries. Domain models, use cases, repository interfaces and often repository implementations with Ktor, SQLDelight or Room KMP can live in `commonMain`. The UI layer stays native (Compose and SwiftUI) or uses Compose Multiplatform.

So I keep the domain free of `android.*` and Java-only APIs (use `kotlinx-datetime` or `kotlin.time` rather than `java.time` where it must be shared), avoid Android types like `Context` in repository constructors (pass platform services behind interfaces), and keep ViewModels thin. If KMP is likely, Clean Architecture's inversion is worth more, because platform implementations plug into interfaces defined in common code.

### Q15. Your app has 200 use cases and most just forward calls. What do you do?

First, confirm the diagnosis with data: count pass-through use cases, look at the bugs and review comments they cause, and ask the team where they find the friction.

Then propose a change through an RFC and ADR: use cases only for combined, reused or rule-bearing logic; ViewModels may use repositories directly. Migrate opportunistically: remove pass-through use cases when the feature is touched, not in a big-bang PR. Remove any lint rule that forced them, and update the feature template.

I would also look for the opposite problem: logic that should be a use case but lives duplicated in several ViewModels. The goal is not fewer classes, it is logic in the right place.

### Q16. How do you migrate a legacy monolith to a modular, layered architecture without stopping feature work?

With the strangler fig approach.

1. Set up the foundation: version catalog, convention plugins, core modules for model, design system and networking extracted from the monolith.
2. Write new features in new feature modules following the target architecture from day one.
3. Extract existing features when they are next significantly changed, starting with leaves that few others depend on.
4. Break cycles with interfaces in `api` modules and move shared code downwards into core.
5. Add fitness functions as each rule becomes true, so it cannot regress.
6. Track progress with numbers: share of code in the legacy `app` module, build times, number of forbidden edges.

The business sees continuous delivery throughout, and each step improves build times, which is often the argument that funds the work.

### Q17. Which decisions in an Android architecture are hardest to reverse, and how do you de-risk them?

The ones that spread through every file: the UI toolkit, the DI framework, the navigation library, the async primitive (coroutines versus Rx), the database, and the module structure.

De-risking means isolating them behind seams: repositories hide Room and Retrofit; navigation keys in `api` modules hide the navigation library; ViewModels hide the async library from the UI by exposing `StateFlow`; feature code depends on interfaces, not on a DI framework's annotations where avoidable. Then a later migration (Nav2 to Navigation 3, Room 2 to Room 3, kapt to KSP) is a contained project rather than a rewrite.

For each such choice I write an ADR including the exit cost, and prototype the riskiest path in one feature before committing the whole app.

### Q18. How do you evaluate whether an architecture is working?

By outcomes, not by conformance. Signals I track:

- **Change cost**: how many modules and files a typical feature change touches; lead time from ticket to release.
- **Build health**: incremental build times for a typical change, configuration time, cache hit rate.
- **Quality**: crash-free users, regression rate per release, flaky test rate.
- **Testability**: share of logic covered by fast JVM tests versus slow instrumented tests.
- **Team signals**: onboarding time to first meaningful PR, how often architecture comes up as friction in retros.

If a rule costs more than it prevents (for example pass-through use cases), the architecture should change. The architecture exists to keep the cost of change low as the team and codebase grow.

## Problem solving

### Problem 1: Split a "god" ViewModel into layers

A `ProductViewModel` creates its own `Retrofit` instance, caches products in a `HashMap`, writes favourites to `SharedPreferences`, formats prices with `NumberFormat` and decides whether to show a discount banner based on the user's account age. Describe the target structure and show the key signatures.

#### Solution

Assign each responsibility to its layer:

| Responsibility | Target |
| --- | --- |
| HTTP calls | `ProductNetworkDataSource` in `core:network`, Retrofit created once in DI |
| Product cache | Room table as the source of truth, `ProductRepository.observeProduct(id)` |
| Favourites | `FavouritesRepository` over DataStore, exposing `Flow<Set<String>>` |
| Discount eligibility rule | `IsEligibleForWelcomeDiscountUseCase` in the domain, with an injected `Clock` |
| Price formatting | In the feature's UI, with the current locale; the ViewModel passes the raw `Money` |
| Screen state and events | Thin `ProductViewModel` combining streams into `ProductUiState` |

```kotlin
interface ProductRepository {
    fun observeProduct(id: String): Flow<Product?>
    suspend fun refresh(id: String)
}

interface FavouritesRepository {
    val favourites: Flow<Set<String>>
    suspend fun toggle(id: String)
}

class IsEligibleForWelcomeDiscountUseCase @Inject constructor(
    private val account: AccountRepository,
    private val clock: Clock,
) {
    operator fun invoke(): Flow<Boolean> = account.observeAccount().map { acc ->
        acc != null && Duration.between(acc.createdAt, clock.instant()) < Duration.ofDays(30)
    }
}

@HiltViewModel
class ProductViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    private val products: ProductRepository,
    private val favourites: FavouritesRepository,
    isEligibleForDiscount: IsEligibleForWelcomeDiscountUseCase,
) : ViewModel() {
    private val id: String = checkNotNull(savedStateHandle["productId"])
    private val refreshFailed = MutableStateFlow(false)

    val uiState: StateFlow<ProductUiState> = combine(
        products.observeProduct(id),
        favourites.favourites,
        isEligibleForDiscount(),
        refreshFailed,
    ) { product, favs, eligible, failed ->
        when {
            product == null && failed -> ProductUiState.Error
            product == null -> ProductUiState.Loading
            else -> ProductUiState.Content(
                title = product.title,
                price = product.price, // Money, formatted by the composable in the current locale
                isFavourite = product.id in favs,
                showDiscountBanner = eligible,
            )
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProductUiState.Loading)

    init {
        viewModelScope.launch {
            // Without this flag, a first open that is offline would show Loading forever.
            refreshFailed.value = runCatchingNonCancellable { products.refresh(id) }.isFailure
        }
    }

    fun onFavouriteClicked() = viewModelScope.launch { favourites.toggle(id) }
}
```

Trade-offs: more classes, but each one is testable with fakes, the rule has its own unit test with a fixed clock, and the product cache now survives process death and is shared with other screens. Do the split incrementally: extract the data source and repository first (the biggest risk), then the rule, then formatting.

### Problem 2: Design module boundaries for a food delivery app

The app has: onboarding and login, restaurant browsing and search, restaurant menu, cart and checkout, order tracking, and account settings. Three teams own them. Propose modules, dependency rules and how checkout opens order tracking after payment.

#### Solution

```mermaid
flowchart TD
  APP["app"] --> AUTHI["feature:auth:impl"]
  APP --> DISCI["feature:discovery:impl"]
  APP --> MENUI["feature:menu:impl"]
  APP --> CHKI["feature:checkout:impl"]
  APP --> TRKI["feature:tracking:impl"]
  APP --> ACCI["feature:account:impl"]
  CHKI --> TRKA["feature:tracking:api"]
  MENUI --> CHKA["feature:checkout:api"]
  DISCI --> MENUA["feature:menu:api"]
  CHKI --> CART["core:cart"]
  MENUI --> CART
  CHKI --> PAY["core:payments"]
  TRKI --> RT["core:realtime"]
  AUTHI --> SESS["core:session"]
  CHKI --> SESS
```

Modules and owners:

| Team | Modules |
| --- | --- |
| Growth | `feature:auth`, `feature:account`, `core:session` |
| Discovery | `feature:discovery`, `feature:menu`, `core:search` |
| Transactions | `feature:checkout`, `feature:tracking`, `core:cart`, `core:payments`, `core:realtime` |
| Platform (shared) | `core:designsystem`, `core:ui`, `core:network`, `core:database`, `core:model`, `core:analytics`, `core:testing`, `build-logic` |

Rules: feature `impl` depends only on feature `api` modules and core; `core:cart` is a shared core module because both menu (add to cart) and checkout (pay) use it, and neither feature should own state the other needs; `core:payments` hides the payment SDK behind an interface; the app module owns the navigation host and DI root.

Checkout to tracking: `feature:tracking:api` exposes `@Serializable data class TrackOrderKey(val orderId: String)`. After payment succeeds, the checkout ViewModel puts `Completed(orderId)` into its state; the checkout UI calls an injected navigator or a navigation callback with `TrackOrderKey(orderId)`, replacing the checkout entries on the back stack so Back does not return to payment. Checkout never imports tracking's screens.

Enforcement: the boundary convention plugin from the code examples, CODEOWNERS per module, and a CI report of the module graph on each PR.

### Problem 3: Use case or not?

For each case, say whether you would create a use case and why: (a) observe the current user's display name for a header; (b) apply a coupon that requires checking cart total, coupon expiry, user tier and region; (c) log out; (d) format a timestamp as "5 min ago"; (e) fetch a list of restaurants filtered by the user's dietary preferences, used by search and the home feed.

#### Solution

| Case | Use case? | Reason |
| --- | --- | --- |
| (a) Display name | No | A direct `userRepository.observeUser().map { it?.displayName }` in the ViewModel; no rule, no reuse |
| (b) Apply coupon | Yes: `ApplyCouponUseCase` | Several sources (cart, coupon, account, region) and a business rule with many branches, needing focused tests with a fixed clock |
| (c) Log out | Yes: `LogOutUseCase` | One entry point that must clear session, tokens, database, pending WorkManager jobs, push token registration and analytics identity in the right order; every caller must get all of it |
| (d) Relative time | No, a formatter | Presentation logic, locale-dependent and UI-specific; a `RelativeTimeFormatter` injected into UI mappers, with a clock for tests |
| (e) Filtered restaurants | Yes: `GetRestaurantsForUserUseCase` | Combines restaurant and preferences repositories and is reused by two ViewModels; keeping the filter rule in one place prevents the two screens drifting apart |

The pattern behind the answers: create a use case for business rules, combination of sources and invariants that must hold for every caller; do not create one for forwarding or for presentation formatting.

## Recap

- Google's architecture: UI layer (elements and state holders), optional domain layer (use cases), data layer (repositories and data sources), built on separation of concerns, single source of truth and UDF.
- Clean Architecture: dependencies point inwards; the domain owns interfaces and the data layer implements them; frameworks are details.
- The key difference is dependency direction and how mandatory the domain is; most real apps blend the two deliberately.
- Use cases earn their place when they combine sources, are reused, encode rules or enforce invariants; pass-through use cases are ceremony.
- Repositories are main-safe, expose `Flow` for reads and `suspend` for writes, and keep transport errors and DTOs inside the data layer.
- Now in Android shows offline-first repositories, feature `api`/`impl` modules, convention plugins and fakes over mocks; copy the principles, size the structure.
- Real boundaries are enforced by Gradle (`implementation`, `internal`, pure JVM domain), convention plugin checks and architecture tests.
- ADRs record context, decision and consequences so decisions survive turnover and can be revisited with evidence.
- Evolve architecture with the strangler fig, golden paths, fitness functions and visible metrics, not big-bang rewrites.
