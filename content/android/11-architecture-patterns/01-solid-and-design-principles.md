---
title: SOLID & Design Principles
summary: Each SOLID principle with Kotlin and Android examples and real violations, plus DRY, KISS, YAGNI, composition over inheritance, the Law of Demeter, coupling and cohesion, and how to apply them in code review without dogma.
level: advanced
tags: [android, kotlin, architecture, solid, design-principles, clean-code, code-review]
checked: 2026-12-23
---

## Overview

**Design principles** are the reasons behind architecture. Patterns (factory, strategy, repository) and architectures (MVVM, MVI, Clean Architecture) are applications of a few ideas: keep things that change together close, keep things that change for different reasons apart, depend on stable abstractions, and make the simple path the correct one.

SOLID is the best-known set:

| Letter | Principle | One-line version |
| --- | --- | --- |
| S | Single Responsibility | A unit should have one reason to change, meaning one owner or actor it serves |
| O | Open/Closed | Add behaviour by adding code, not by editing stable code |
| L | Liskov Substitution | A subtype must keep every promise its supertype makes |
| I | Interface Segregation | Clients should not depend on methods they do not use |
| D | Dependency Inversion | High-level policy and low-level detail both depend on abstractions owned by the policy |

Interviewers ask about principles for three reasons. They test whether you can **name a violation in real Android code** (a 2,000-line Activity, a `BaseFragment` with fifteen hooks, a ViewModel that imports `android.content.Context`). They test **judgement**: whether you know when a principle is costing more than it saves. And in lead interviews they test whether you can **turn principles into team practice**: review comments, module rules and lint checks rather than lectures.

> [!NOTE]
> This page owns the principles. The patterns that implement them are in **Creational**, **Structural** and **Behavioral Design Patterns**, and the architectures in **MVC, MVP & MVVM**, **MVI & Unidirectional Data Flow** and **Clean Architecture & Modern App Architecture**.

## How it works under the hood

### Principles are about who changes the code

Robert C. Martin later restated SRP as "a module should be responsible to one, and only one, actor". That framing makes every principle concrete: you are not counting methods, you are asking **which people or forces will ask for changes**, and whether one change request forces edits in unrelated places.

| Force that causes change | Where it should be isolated on Android |
| --- | --- |
| Backend contract changes (fields, endpoints) | DTOs and mappers in the data layer |
| Product rules change (pricing, eligibility) | Domain classes and use cases, pure Kotlin |
| Design changes (layout, colours, copy) | Composables or Views and string resources |
| Platform changes (new API level, permission model) | Thin platform adapters behind interfaces |
| Analytics or experiment changes | A tracking layer the screens call through one interface |

A class that mixes two of these rows will be edited for both reasons, by different people, often at the same time, which is where merge conflicts and regressions come from.

### Abstraction has a cost on Android, and R8 removes most of it

Interfaces and small classes are cheap on modern ART. An interface call is a virtual dispatch through an interface method table, and ART's JIT and profile-guided AOT compilation can inline monomorphic call sites. At build time, **R8** goes further in release builds: it can merge an interface into its only implementation, devirtualise calls whose receiver type is known, and inline small methods. So "this interface has one implementation, delete it for performance" is rarely a real argument.

The real costs of abstraction are human: indirection when reading code, more files to navigate, and abstractions that encode the wrong idea. That is what KISS and YAGNI guard against.

### Modules turn principles into compiler errors

In a single Gradle module, principles are conventions. Across modules they become **enforced by the build**:

- A feature module that depends only on `:core:domain` **cannot** reference Retrofit or Room classes, so dependency inversion is checked by the compiler.
- `internal` visibility hides implementation classes from other modules, so callers can only use the interface (encapsulation, ISP).
- `implementation` instead of `api` in `build.gradle.kts` stops transitive types leaking into consumers' compile classpath, keeping coupling low and incremental builds fast.

```mermaid
flowchart TD
  F["feature:checkout, UI and ViewModels"] --> D["core:domain, interfaces and models, pure Kotlin"]
  Data["core:data, Retrofit and Room implementations"] --> D
  App["app, composition root"] --> F
  App --> Data
  F -.->|"no dependency allowed, enforced by Gradle"| Data
```

The arrow from `core:data` to `core:domain` is the dependency inversion: the low-level module depends on the abstraction that the high-level policy owns.

### Principles pull against each other

No principle is free. SRP and ISP push towards more, smaller types; KISS pushes towards fewer. OCP pushes towards extension points; YAGNI says do not build them until needed. DRY pushes towards shared code; low coupling says shared code couples its callers. A senior engineer resolves these by asking **what is most likely to change, and who pays when it does**, rather than by applying a principle mechanically.

## Code examples

### S: Single Responsibility Principle

A real-world violation: one ViewModel that talks to the network, parses JSON, formats prices, decides eligibility and fires analytics.

```kotlin
// Before: five reasons to change in one class.
class CheckoutViewModel(
    private val context: Context,                     // Android type in a ViewModel
) : ViewModel() {

    private val _state = MutableStateFlow(CheckoutUiState())
    val state: StateFlow<CheckoutUiState> = _state.asStateFlow()

    fun load(cartId: String) = viewModelScope.launch {
        // 1. Networking and parsing (backend team)
        val json = withContext(Dispatchers.IO) {
            URL("https://api.example.com/carts/$cartId").readText()
        }
        val cart = Json.decodeFromString<CartDto>(json)

        // 2. Business rule (product team)
        val freeShipping = cart.items.sumOf { it.priceCents * it.quantity } >= 5_000 &&
            cart.country in setOf("GB", "IE")

        // 3. Formatting (design team, localisation)
        val total = NumberFormat.getCurrencyInstance(Locale.UK)
            .format(cart.items.sumOf { it.priceCents * it.quantity } / 100.0)

        // 4. Analytics (growth team)
        FirebaseAnalytics.getInstance(context).logEvent("checkout_viewed", null)

        // 5. Presentation state
        _state.value = CheckoutUiState(total = total, freeShipping = freeShipping)
    }
}
```

After: each reason to change has its own home, and the ViewModel only coordinates.

```kotlin
// Data layer: backend contract changes stay here.
interface CartRepository {
    /** Fails only with IOException: the implementation maps Retrofit's HttpException to one. */
    suspend fun cart(id: String): Cart
}

// Domain: pure Kotlin, owned by the product rule, trivially unit-testable.
class ShippingPolicy(private val freeShippingThreshold: Money, private val eligibleCountries: Set<String>) {
    fun isFreeShipping(cart: Cart): Boolean =
        cart.subtotal >= freeShippingThreshold && cart.country in eligibleCountries
}

// Presentation formatting: locale and design concerns.
class PriceFormatter(private val locale: Locale) {
    fun format(money: Money): String {
        val unit = Currency.getInstance(money.currency)
        val digits = unit.defaultFractionDigits      // GBP 2, JPY 0, KWD 3: never assume 100
        return NumberFormat.getCurrencyInstance(locale).apply {
            currency = unit
            minimumFractionDigits = digits
            maximumFractionDigits = digits
        }.format(BigDecimal.valueOf(money.minorUnits, digits))
    }
}

// Analytics behind an interface the growth team owns.
interface CheckoutTracker {
    fun checkoutViewed(cartId: String)
}

class CheckoutViewModel(
    private val repository: CartRepository,
    private val shippingPolicy: ShippingPolicy,
    private val formatter: PriceFormatter,
    private val tracker: CheckoutTracker,
) : ViewModel() {

    private val _state = MutableStateFlow<CheckoutUiState>(CheckoutUiState.Loading)
    val state: StateFlow<CheckoutUiState> = _state.asStateFlow()

    fun load(cartId: String) {
        viewModelScope.launch {
            tracker.checkoutViewed(cartId)
            _state.value = try {
                val cart = repository.cart(cartId)
                CheckoutUiState.Ready(
                    total = formatter.format(cart.subtotal),
                    freeShipping = shippingPolicy.isFreeShipping(cart),
                )
            } catch (e: IOException) {
                CheckoutUiState.Error(retryable = true)
            }
        }
    }
}
```

The test for the free-shipping rule no longer needs a ViewModel, coroutines or a fake network: `ShippingPolicy` is a plain class with two inputs.

> [!TIP]
> A quick SRP smell test in review: list the **imports**. A file importing `retrofit2`, `androidx.room`, `java.text.NumberFormat`, `com.google.firebase.analytics` and `androidx.compose` serves at least four owners.

### O: Open/Closed Principle

Adding a new payment method should not mean editing a growing `when` in five places. The classic fix is a strategy interface plus registration:

```kotlin
interface PaymentMethodHandler {
    val type: PaymentType
    fun canHandle(order: Order): Boolean
    suspend fun pay(order: Order): PaymentResult
}

class CardHandler(private val gateway: CardGateway) : PaymentMethodHandler {
    override val type = PaymentType.CARD
    override fun canHandle(order: Order) = true
    override suspend fun pay(order: Order) = gateway.charge(order.total, order.cardToken)
}

class GooglePayHandler(private val client: GooglePayClient) : PaymentMethodHandler {
    override val type = PaymentType.GOOGLE_PAY
    override fun canHandle(order: Order) = order.total.currency in client.supportedCurrencies
    override suspend fun pay(order: Order) = client.requestPayment(order)
}

// Closed for modification: adding a handler does not touch this class.
class PaymentProcessor(handlers: Set<PaymentMethodHandler>) {
    private val byType = handlers.associateBy { it.type }

    fun availableMethods(order: Order): List<PaymentType> =
        byType.values.filter { it.canHandle(order) }.map { it.type }

    suspend fun pay(type: PaymentType, order: Order): PaymentResult =
        byType[type]?.pay(order) ?: PaymentResult.Unsupported(type)
}
```

With Hilt, each handler is contributed into the set with `@Binds @IntoSet`, so a new payment method is a new class, one binding and a new `PaymentType` value; the processor and the other handlers do not change.

**Sealed types are the opposite trade-off**, deliberately. A `sealed interface PaymentType` with an exhaustive `when` is closed to new types but open to new **operations**: add a function with a `when`, and the compiler lists every case. Adding a type forces you to edit every `when`, and the compiler finds all of them for you.

```kotlin
sealed interface UiEvent {
    data class ShowSnackbar(val message: String) : UiEvent
    data class Navigate(val route: Route) : UiEvent
    data object OpenPaymentSheet : UiEvent
}

// Exhaustive: adding a new UiEvent subtype breaks the build here, which is what you want
// when every screen must decide how to handle it.
fun handle(event: UiEvent, nav: NavController, snackbar: SnackbarHostState, scope: CoroutineScope) =
    when (event) {
        is UiEvent.ShowSnackbar -> scope.launch { snackbar.showSnackbar(event.message) }
        is UiEvent.Navigate -> nav.navigate(event.route)
        UiEvent.OpenPaymentSheet -> Unit
    }
```

This is the **expression problem**: you can make it easy to add types (interfaces and polymorphism) or easy to add operations (sealed hierarchies and `when`), not both. Choose based on which axis changes more often. Payment methods grow (open hierarchy); UI events and states are a closed set the screen must handle exhaustively (sealed).

### L: Liskov Substitution Principle

LSP is about **behavioural contracts**, not just type signatures. A subtype must accept everything the supertype accepts (no stronger preconditions), deliver everything the supertype promises (no weaker postconditions) and keep its invariants. It applies to interface implementations and fakes as much as to subclasses.

**Violation 1: a read-only repository that throws.**

```kotlin
interface NoteRepository {
    fun observeNotes(): Flow<List<Note>>
    suspend fun save(note: Note)
}

// Breaks callers that rely on save() working: a stronger precondition in disguise.
class DemoNoteRepository : NoteRepository {
    override fun observeNotes() = flowOf(sampleNotes)
    override suspend fun save(note: Note) = throw UnsupportedOperationException("read-only demo")
}
```

The fix is to split the interface (which is also ISP) so a read-only source does not claim to write:

```kotlin
interface NoteReader { fun observeNotes(): Flow<List<Note>> }
interface NoteWriter { suspend fun save(note: Note) }
interface NoteRepository : NoteReader, NoteWriter
```

**Violation 2: Kotlin's read-only `List` is not immutable.**

```kotlin
fun render(items: List<Item>) { /* assumes items will not change while rendering */ }

val backing = mutableListOf<Item>()
render(backing)          // legal: MutableList is a List
backing.add(newItem)     // the "read-only" view changed underneath
```

`List` promises you cannot mutate through **this reference**, not that nobody can. If a consumer needs immutability, give it a copy (`toList()`) or use `kotlinx.collections.immutable` (`ImmutableList`), which Compose's compiler also treats as stable.

**Violation 3: an Android subclass that breaks the framework's contract.**

```kotlin
class ReportActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Missing super.onCreate(): throws SuperNotCalledException at runtime.
        setContentView(R.layout.activity_report)
    }
}
```

The framework calls `onCreate` expecting `super` to restore state, attach fragments and dispatch lifecycle events. Skipping it breaks the postcondition the base class relies on. The `@CallSuper` annotation exists to turn this into a lint error.

**Violation 4: a fake that does not behave like the real thing.** A `FakeUserRepository` that returns data synchronously and never emits again, while the real one is a Room-backed `Flow` that re-emits on every write, makes ViewModel tests pass against behaviour production never has. The fix is a **contract test** run against both implementations:

```kotlin
abstract class UserRepositoryContract {
    abstract fun createRepository(): UserRepository

    @Test
    fun `observe emits again after save`() = runTest {
        val repo = createRepository()
        repo.observeUsers().test {                   // Turbine
            assertEquals(emptyList<User>(), awaitItem())
            repo.save(User("1", "Ada"))
            assertEquals(listOf(User("1", "Ada")), awaitItem())
        }
    }
}

class FakeUserRepositoryTest : UserRepositoryContract() {
    override fun createRepository() = FakeUserRepository()
}

@RunWith(AndroidJUnit4::class)
class RoomUserRepositoryTest : UserRepositoryContract() {
    override fun createRepository() = RoomUserRepository(inMemoryDatabase().userDao())
}
```

### I: Interface Segregation Principle

The Android SDK has a textbook example. `TextWatcher` forces three methods on anyone who only cares about one:

```kotlin
editText.addTextChangedListener(object : TextWatcher {
    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
    override fun afterTextChanged(s: Editable?) { viewModel.onQueryChanged(s.toString()) }
})

// core-ktx segregates it for you:
editText.doAfterTextChanged { viewModel.onQueryChanged(it.toString()) }
```

Other examples in the platform: `Animator.AnimatorListener` with its `AnimatorListenerAdapter` (an adapter class exists only because the interface is too wide), and `DefaultLifecycleObserver`, whose methods all have default empty bodies so an observer overrides only the events it needs.

In your own code, ISP usually means **splitting a repository or service by client**:

```kotlin
// One interface, four very different clients.
interface UserService {
    suspend fun profile(id: String): Profile               // profile screen
    suspend fun updateAvatar(bytes: ByteArray)              // settings
    suspend fun deleteAccount()                             // account deletion flow
    suspend fun exportData(): Uri                           // GDPR export
}

// Segregated by what each client needs.
fun interface ProfileLoader { suspend fun profile(id: String): Profile }
fun interface AvatarUpdater { suspend fun updateAvatar(bytes: ByteArray) }
fun interface AccountDeleter { suspend fun deleteAccount() }

// One implementation can still provide all three.
class DefaultUserService(private val api: UserApi) : ProfileLoader, AvatarUpdater, AccountDeleter {
    override suspend fun profile(id: String) = api.profile(id).toDomain()
    override suspend fun updateAvatar(bytes: ByteArray) = api.uploadAvatar(bytes.toRequestBody())
    override suspend fun deleteAccount() = api.deleteAccount()
}

// The profile ViewModel cannot delete the account, even by accident, and its test fake is one lambda.
class ProfileViewModel(private val loadProfile: ProfileLoader) : ViewModel()

val fake = ProfileLoader { id -> Profile(id, "Test User") }
```

`fun interface` makes single-method interfaces cheap to declare and to fake, which removes most of the friction of segregating.

> [!NOTE]
> ISP is not "one method per interface". Group methods that the **same client** uses together. A `NoteRepository` with `observe`, `save` and `delete` used by the same editor screen is cohesive and fine.

### D: Dependency Inversion Principle

DIP has two parts: high-level policy should not depend on low-level detail, and the **abstraction belongs to the policy side**. On Android, "policy" is your domain and ViewModels; "detail" is Retrofit, Room, DataStore, Firebase and the system clock.

```kotlin
// :core:domain (pure Kotlin module, no Android, no Retrofit)
interface SessionStore {
    val session: Flow<Session?>
    suspend fun save(session: Session)
    suspend fun clear()
}

interface Clock { fun now(): Instant }

class IsSessionValidUseCase(private val store: SessionStore, private val clock: Clock) {
    // Evaluated when the session changes, not when time passes: check again right before using the token.
    operator fun invoke(): Flow<Boolean> =
        store.session.map { s -> s != null && s.expiresAt > clock.now() }
}
```

```kotlin
// :core:data (depends on :core:domain and on DataStore)
class DataStoreSessionStore(private val dataStore: DataStore<Preferences>) : SessionStore {
    override val session: Flow<Session?> = dataStore.data.map { prefs -> prefs.toSessionOrNull() }
    override suspend fun save(session: Session) { dataStore.edit { it.write(session) } }
    override suspend fun clear() { dataStore.edit { it.clear() } }
}

class SystemClock : Clock {
    override fun now(): Instant = Instant.now()     // java.time is available on API 26+ or via desugaring
}
```

```kotlin
// Test: no DataStore, no Android, no waiting for real time.
class IsSessionValidUseCaseTest {
    @Test
    fun `expired session is invalid`() = runTest {
        val now = Instant.parse("2026-12-19T10:00:00Z")
        val store = FakeSessionStore(Session(token = "t", expiresAt = now.minusSeconds(1)))
        val useCase = IsSessionValidUseCase(store, clock = object : Clock { override fun now() = now })
        assertFalse(useCase().first())
    }
}
```

```mermaid
flowchart LR
  subgraph Domain["core:domain owns the abstraction"]
    UC["IsSessionValidUseCase"] --> SS["SessionStore interface"]
    UC --> CL["Clock interface"]
  end
  subgraph Data["core:data implements it"]
    DS["DataStoreSessionStore"]
    SC["SystemClock"]
  end
  DS -.->|"implements"| SS
  SC -.->|"implements"| CL
```

Note the direction: `core:data` depends on `core:domain`, never the reverse. If `SessionStore` lived in `core:data` next to its implementation, the domain would depend on the data module and the inversion would be lost, even though an interface exists.

> [!TRAP]
> "We use interfaces, so we follow DIP." Not if the interface mirrors the implementation's shape (`fun getPreferences(): SharedPreferences`) or lives in the low-level module. DIP is about **ownership and shape**: the consumer defines what it needs in its own terms.

### DRY: duplicated knowledge, not duplicated characters

DRY (from *The Pragmatic Programmer*) says every piece of **knowledge** should have a single authoritative representation. It does not say "never write similar code twice".

```kotlin
// Real DRY violation: the same business rule in two places.
// ProductViewModel.kt
val canBuy = product.stock > 0 && !product.isRestricted && user.age >= 18
// CartViewModel.kt
val canAdd = item.stock > 0 && !item.isRestricted && user.age >= 18
```

When the legal age rule changes per country, someone updates one of them. Extract the rule once (`PurchaseEligibility.canBuy(product, user)`).

```kotlin
// Not a DRY violation: two screens with similar-looking mapping code that serve different owners.
fun Order.toHistoryRow() = HistoryRow(id, placedAt.format(), total.format())
fun Order.toReceiptHeader() = ReceiptHeader(id, placedAt.format(), total.format())
```

These look alike today but change for different reasons (history list design versus legal receipt requirements). Merging them into one `toDisplayModel(mode)` with flags couples the two screens. The "rule of three" (extract on the third real duplication, not the second) and Sandi Metz's "duplication is far cheaper than the wrong abstraction" are the usual guidance.

### KISS and YAGNI

**KISS** (keep it simple): prefer the solution with the fewest concepts that solves today's problem. **YAGNI** (you aren't gonna need it): do not build capability for a requirement that does not exist yet.

```kotlin
// Over-engineered for one settings toggle:
interface FeatureFlagProvider
interface FeatureFlagCache
abstract class BaseFlagResolver<T>
class RemoteFlagResolverFactoryImpl /* ... */

// Simple and enough until there is a second source:
class Flags(private val prefs: DataStore<Preferences>) {
    val newCheckout: Flow<Boolean> = prefs.data.map { it[NEW_CHECKOUT] ?: false }
}
```

Two exceptions where building ahead is justified: things that are **expensive to change later** (a public API or SDK surface, a database schema and its migration path, a module boundary) and things that are **cheap now and expensive to retrofit** (an abstraction over the clock or the network for testing, structured analytics event names). YAGNI applies to features and speculative flexibility, not to testability or data safety.

### Composition over inheritance

The Android-specific version of this principle is the **BaseActivity problem**:

```kotlin
// Inheritance: every screen gets every concern whether it needs it or not.
abstract class BaseActivity : AppCompatActivity() {
    protected lateinit var analytics: Analytics
    protected open val screenName: String = javaClass.simpleName
    protected open val requiresLogin = true
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (requiresLogin && !session.isLoggedIn) { redirectToLogin(); return }
        setupToolbar(); observeNetwork(); registerForPush()
    }
    // ...and 30 more protected hooks
}
abstract class BaseListActivity<T> : BaseActivity() { /* paging, pull to refresh */ }
abstract class BaseSearchListActivity<T> : BaseListActivity<T>() { /* ... */ }
```

Problems: a screen that needs search but not paging cannot have it; a change to `BaseActivity` risks every screen; the order of `super` calls becomes a hidden protocol; tests must build the whole hierarchy.

Composition splits each concern into a component the screen opts into:

```kotlin
// Each concern is a lifecycle-aware component.
class ScreenTracker(private val analytics: Analytics, private val name: String) : DefaultLifecycleObserver {
    override fun onResume(owner: LifecycleOwner) = analytics.screenView(name)
}

class ConnectivityBanner(private val monitor: NetworkMonitor, private val show: (Boolean) -> Unit) :
    DefaultLifecycleObserver {
    private var job: Job? = null
    override fun onStart(owner: LifecycleOwner) {
        job = owner.lifecycleScope.launch { monitor.isOnline.collect { show(!it) } }
    }
    override fun onStop(owner: LifecycleOwner) { job?.cancel() }
}

class OrdersActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycle.addObserver(ScreenTracker(analytics, "orders"))   // opt in, explicitly
        lifecycle.addObserver(ConnectivityBanner(networkMonitor, ::showOfflineBanner))
    }
}
```

In Compose, composition is the default model: a screen is a function that calls smaller functions, and cross-cutting behaviour is a modifier or a wrapper composable (`TrackScreen("orders") { OrdersScreen(...) }`), not a superclass.

Kotlin also gives you **class delegation** to compose behaviour without inheritance:

```kotlin
interface Logger { fun log(message: String) }
interface Cache<K, V> { operator fun get(key: K): V?; operator fun set(key: K, value: V) }

// Implements both interfaces by delegating to components, overriding only what it adds.
class LoggingCache<K, V>(
    private val inner: Cache<K, V>,
    logger: Logger,
) : Cache<K, V> by inner, Logger by logger {
    override fun set(key: K, value: V) {
        log("cache put $key")
        inner[key] = value
    }
}
```

```mermaid
flowchart TD
  subgraph Inheritance["Inheritance: fixed, deep, all or nothing"]
    B1["BaseActivity"] --> B2["BaseListActivity"] --> B3["BaseSearchListActivity"] --> S1["OrdersActivity"]
  end
  subgraph Composition["Composition: flat, opt in per screen"]
    S2["OrdersActivity"] --> C1["ScreenTracker"]
    S2 --> C2["ConnectivityBanner"]
    S2 --> C3["SearchController"]
  end
```

Inheritance is still right when there is a genuine "is a" relationship with a stable contract and the framework demands it (`ViewModel`, `CoroutineWorker`, a custom `View` extending `FrameLayout`), and for sealed hierarchies that model a closed set of states.

### Law of Demeter: talk to your neighbours

"Only talk to your immediate friends": a method should call methods on itself, its parameters, objects it creates and its own fields, not on objects returned by those.

```kotlin
// Violation: the screen knows the shape of four objects.
val city = order.customer.address.city.name

// Android version: a Fragment reaching through the Activity into its navigation bar.
(requireActivity() as MainActivity).bottomNav.menu.findItem(R.id.cart).isEnabled = false
```

Fixes: give the closest object a method that answers the question (`order.deliveryCityName()`), or expose a UI model from the ViewModel that already contains `cityName`. For the Fragment case, communicate through a shared ViewModel or a Fragment result, not by reaching into the Activity.

Chains are fine when they are a **fluent API on one object** (`OkHttpClient.Builder().addInterceptor(a).build()`), Kotlin collection pipelines (`items.filter { }.map { }`), or navigating plain data in a mapper whose job is exactly to know that shape.

### Coupling and cohesion

**Cohesion** is how strongly the contents of a unit belong together. **Coupling** is how much one unit depends on another's internals. You want high cohesion and low coupling at every level: function, class, package, Gradle module.

| Kind of coupling (worst to best) | Android example |
| --- | --- |
| Content: reaching into internals | Reflection on a library's private fields (breaks across versions; apps targeting Android 17 can no longer change `static final` fields this way) |
| Common: shared mutable global state | A `companion object` holding `var currentUser` read by ten screens |
| Control: passing flags that change behaviour | `fun render(mode: Int)` where `mode` selects one of four layouts |
| Stamp: passing a whole object to use one field | Passing `User` to a composable that only shows `user.name` (also hurts Compose skipping) |
| Data: passing only the values needed | `fun Avatar(url: String, contentDescription: String)` |

Practical moves on Android: pass the narrowest parameters to composables (better skipping and previews), keep `implementation` dependencies over `api`, make implementation classes `internal`, and organise packages **by feature** (high cohesion) rather than by layer type (`ui/`, `viewmodels/`, `repositories/`), which scatters one feature across the codebase.

### Tell, don't ask

Closely related to Demeter and cohesion: rather than querying an object's state and deciding for it, tell the object what you want and let it decide.

```kotlin
// Ask: the ViewModel duplicates the timer's logic.
if (otpTimer.secondsLeft == 0 && otpTimer.attempts < 3) { otpTimer.restart(); api.resendOtp() }

// Tell: the rule lives with the data it uses.
when (val result = otpTimer.tryResend()) {
    ResendResult.Allowed -> api.resendOtp()
    is ResendResult.Wait -> showWait(result.seconds)
    ResendResult.LockedOut -> showLockedOut()
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"SRP means a class should do one thing."** That is closer to the definition of a good function. SRP is about **one reason to change**, one actor. A `CheckoutViewModel` that coordinates loading, applying a coupon and placing an order has one owner (the checkout screen's presentation logic) and is fine; one that also formats currency and parses JSON is not.

> [!TRAP]
> **"Open/Closed means never modify existing code."** It means design the parts that change often so that new cases are added, not edited in. Bug fixes and refactors modify code all the time. And a sealed hierarchy with exhaustive `when` intentionally rejects OCP on the type axis to get compiler-checked handling.

> [!TRAP]
> **"Liskov is about inheritance."** It applies to every implementation of an interface, including fakes and decorators. A fake that does not emit on writes, or a decorator that swallows exceptions the interface promises to throw, violates LSP and makes tests lie.

> [!TRAP]
> **"Dependency inversion and dependency injection are the same thing."** DIP is a design rule about the **direction** of source dependencies and **ownership** of abstractions. DI is a technique for supplying dependencies from outside. You can use Hilt and still violate DIP (the domain depends on `core:data` because the interface lives there), and you can follow DIP with no framework at all.

> [!TRAP]
> **Extracting a shared `BaseViewModel` "for DRY".** It starts with a loading flag and an error channel, then accumulates analytics, paging and retry logic, and every ViewModel inherits all of it. Prefer small composable helpers (a `LoadingTracker` you instantiate, an extension on `ViewModel`) that each ViewModel opts into.

> [!WARNING]
> **Android types leaking into ViewModels and domain code.** `Context`, `Resources` or `View` in a ViewModel couples it to the framework, risks leaking an Activity (a ViewModel outlives it), and forces instrumented or Robolectric tests. Provide strings through a `StringProvider` interface or return resource ids in UI state, and keep the domain module free of Android dependencies entirely.

> [!TRAP]
> **Interfaces for everything.** Wrapping every class in an interface with one implementation, "for testability", adds files and indirection. Interfaces pay off at **boundaries**: I/O, the clock, platform services, other modules. Pure logic classes can be tested directly and need no interface.

## Interview questions

### Q1. What is SOLID and why should an Android engineer care?

SOLID is five design principles popularised as a set by Robert C. Martin (Open/Closed comes from Bertrand Meyer and substitution from Barbara Liskov): Single Responsibility, Open/Closed, Liskov Substitution, Interface Segregation and Dependency Inversion. Together they aim for code where a change request lands in one place, new behaviour is added rather than patched in, implementations can be swapped safely, clients see only what they need, and business policy does not depend on frameworks.

For Android specifically they address the platform's typical failure modes: god Activities and Fragments, ViewModels full of networking and formatting, `BaseActivity` hierarchies, and domain logic tangled with `Context`. Following them gives code that is testable on the JVM without an emulator, modules that build independently, and teams that can work in parallel without constant merge conflicts.

I treat them as tools for judging a design, not rules to satisfy. Each one has a cost (more types, more indirection), and the skill is knowing when that cost is worth paying.

### Q2. Show me an SRP violation you have seen in Android code and how you would fix it.

The most common one is a ViewModel or Activity that does the whole feature: builds the HTTP request, parses the response, applies business rules, formats values for display and logs analytics. It has at least four reasons to change (backend contract, product rule, design and localisation, tracking), each owned by different people.

I would split it along those reasons: a repository behind an interface for the data source and mapping; a pure Kotlin policy or use case for the business rule; a formatter for locale-dependent display; a tracker interface for analytics. The ViewModel then coordinates them and maps results into UI state.

I would do it incrementally, starting with the part that changes most or has bugs (usually the business rule), and adding a unit test for it as I extract. The win is measurable: the rule becomes testable in milliseconds on the JVM, and analytics changes stop touching screen code.

### Q3. How does the Open/Closed Principle fit with Kotlin sealed classes and exhaustive `when`?

They pull in opposite directions on purpose. An open hierarchy (an interface with implementations registered in a set) makes adding **new types** easy: a new payment method is a new class and a binding, and no existing code changes. But adding a new **operation** means touching every implementation.

A sealed hierarchy makes adding **operations** easy: a new function with an exhaustive `when` handles every case, and the compiler proves it. Adding a new **type** means editing every `when`, but the compiler points to each one, so nothing is forgotten.

This is the expression problem. I use sealed types where the set is closed and every consumer must handle every case (UI state, UI events, navigation results, domain errors). I use open interfaces with registration where new variants arrive regularly and are handled uniformly (payment methods, analytics destinations, deep link handlers, RecyclerView view-type delegates).

### Q4. Explain the Liskov Substitution Principle with an Android example. Does it only apply to subclasses?

LSP says code written against a type must keep working with any subtype. That means behavioural compatibility: a subtype cannot demand more (stronger preconditions), deliver less (weaker postconditions) or break invariants.

It applies to any implementation of an interface, not only subclasses. An Android example: a `NoteRepository` interface with `save()`, and a demo implementation that throws `UnsupportedOperationException` from `save()`. Callers that depend on saving now crash, so the demo is not a valid substitute. The fix is to segregate `NoteReader` from `NoteWriter`.

Another one that bites in tests: a fake repository that returns a one-shot `flowOf(list)` while the real Room-backed one keeps emitting after every write. ViewModel tests pass against the fake, but the real screen behaves differently. I prevent that with an abstract contract test class that runs the same tests against the fake and the real implementation.

A framework example: overriding `onCreate` without calling `super` breaks the contract the Activity base class relies on; `@CallSuper` exists to make lint catch it.

### Q5. What is the difference between dependency inversion, dependency injection and inversion of control?

**Inversion of control** is the broad idea that a framework calls your code rather than your code calling the framework. Android itself is IoC: the system creates Activities and calls `onCreate`.

**Dependency injection** is one form of IoC applied to object creation: an object receives its collaborators from outside (constructor, setter, field) instead of creating them. Hilt, Koin and manual wiring are ways to do it.

**Dependency inversion** is a design principle about source-code dependencies: high-level modules should not depend on low-level modules; both depend on abstractions, and the abstraction is owned by the high-level side.

They are related but independent. DI is the usual way to satisfy DIP at runtime, because the policy class receives an implementation of its own interface. But you can inject concrete classes and violate DIP, or follow DIP with a hand-written factory and no DI framework.

### Q6. In a modular Android app, which module should own the repository interface, and why?

The module that **uses** it, typically `:core:domain` or the feature's own API module, not the data module that implements it.

If `UserRepository` lives in `:core:data` alongside `RetrofitUserRepository`, every feature that uses the interface depends on `:core:data`. It can see every public class there, plus Retrofit and Room types if the module exposes them with `api`, and a change to the data module's public API recompiles every feature. And the interface tends to drift towards the implementation's shape (`fun getUserDto()`).

With the interface in `:core:domain` (pure Kotlin), features depend only on the domain. `:core:data` depends on the domain to implement it. The app module wires them together. Gradle then enforces the rule: a feature cannot import a Retrofit type because it is not on its classpath.

There is a pragmatic variant: Google's architecture guidance and Now in Android keep repository interfaces in `core:data` and treat the domain layer as optional. That works for many apps. I move interfaces into a domain or API module when multiple data implementations exist, when build times suffer, or when the domain is shared with KMP.

### Q7. DRY is a core principle. When is duplication the right call?

When the duplicated code represents **different knowledge** that happens to look the same today. Two mappers for an order history row and a legal receipt header may be identical now, but they change for different reasons and owners. Merging them creates a shared function with flags, and every change to one screen risks the other.

DRY is about not having two authoritative sources for the same fact or rule: the age requirement for purchases, the API base URL, the definition of "free shipping". That kind of duplication is always worth removing.

My working rules: extract on the third real occurrence (rule of three), extract only when the copies change together, and when a shared abstraction starts growing boolean parameters, inline it back into its callers and let them diverge. Duplication is cheaper than the wrong abstraction.

### Q8. Why favour composition over inheritance in Android, and when is inheritance still right?

Because inheritance on Android tends to produce `BaseActivity` and `BaseFragment` hierarchies where every screen inherits every concern: analytics, login checks, toolbars, connectivity banners, paging. You cannot pick one concern without the others, the order of `super` calls becomes an undocumented protocol, and a change to the base risks every screen.

Composition puts each concern in its own component that a screen opts into: `DefaultLifecycleObserver` implementations added to `lifecycle`, delegates with Kotlin's `by`, small helper classes injected into the ViewModel, and in Compose, wrapper composables and modifiers. Each piece is testable alone, and a screen's dependencies are visible in its code.

Inheritance remains right when the framework requires it (`ViewModel`, `CoroutineWorker`, `Application`, a custom `View`), for a genuine and stable "is a" relationship, and for sealed hierarchies that model closed sets of states or events.

### Q9. What is the Law of Demeter, and when is a long chain of calls acceptable?

The Law of Demeter says an object should only call methods on itself, its fields, its parameters and objects it creates, not on objects returned from those calls. `order.customer.address.city.name` in a screen couples it to four types' internal structure; if `Address` changes, the screen changes.

On Android a common violation is a Fragment casting `requireActivity()` to `MainActivity` and reaching into its views or another Fragment. The fixes are to ask the nearest object for what you need (`order.deliveryCity()`), expose a ready UI model from the ViewModel, or communicate through a shared ViewModel or Fragment result.

Chains are fine when they do not cross object boundaries in a coupling sense: builders and fluent APIs on one object (`Retrofit.Builder().baseUrl(x).build()`), collection pipelines, and mapper code whose entire job is to know the DTO's shape.

### Q10. How do coupling and cohesion apply at the Gradle module level?

**Cohesion** at module level means a module contains things that change together: a feature's UI, ViewModels and navigation in one module rather than spread across `:ui`, `:viewmodels` and `:navigation` modules. Organising by feature gives high cohesion; organising by technical layer type tends to give low cohesion, because every feature change touches every layer module.

**Coupling** shows up in the dependency graph. Low coupling means features depend on small API or domain modules, not on each other's implementations; dependencies are declared with `implementation` rather than `api` so types do not leak transitively; and implementation classes are `internal`.

The payoff is concrete: a change in one feature recompiles only that feature and the app module, teams own modules with clear boundaries, and the graph can be checked automatically (for example a Gradle task or plugin that fails the build when a feature depends on another feature's implementation module).

> [!SENIOR]
> Lead-level answers mention **measuring** coupling: module graph visualisation, counting `api` dependencies, tracking which modules recompile for a typical change in build scans, and setting rules (no feature-to-feature dependencies) that CI enforces.

### Q11. What does Interface Segregation look like in the Android SDK, and how do you apply it?

The SDK shows both the problem and the fixes. `TextWatcher` forces three methods on clients that usually need one; `core-ktx` added `doAfterTextChanged` and friends to segregate it. `Animator.AnimatorListener` needed an `AnimatorListenerAdapter` with empty methods, which is a symptom of a too-wide interface. `DefaultLifecycleObserver` fixes it differently, with default method bodies so you override only the events you need.

In app code I split wide service or repository interfaces by **client**: a profile screen gets a `ProfileLoader`, settings gets an `AvatarUpdater`, the deletion flow gets an `AccountDeleter`. One class can implement all of them. `fun interface` makes each a one-line fake in tests, and a screen cannot call capabilities it should not have.

I do not split to the point of one method per interface for its own sake. If the same client uses `observe`, `save` and `delete` together, they belong in one interface.

### Q12. Should ViewModels have Android dependencies like `Context` or `Resources`?

No, with narrow exceptions. A ViewModel outlives Activities across configuration changes, so holding an Activity `Context` leaks it. Even an Application `Context` (`AndroidViewModel`) couples the class to the framework and pushes its tests towards Robolectric or instrumentation.

For strings, I put resource ids or a sealed `UiText` (`Resource(id, args)` or `Dynamic(text)`) into UI state and resolve them in the UI layer, which also handles locale changes correctly. For anything platform-specific (connectivity, location, files, notifications), I inject an interface implemented in the data or platform layer.

`SavedStateHandle` is the acceptable Android-adjacent dependency: it is designed for ViewModels and easy to construct in tests.

### Q13. When does applying a principle make the code worse? Give an example.

Often. Three examples I have seen:

Applying **OCP and DIP everywhere**: an interface, a factory and a DI binding for every class, including pure calculators with one implementation. The result is more files and indirection with no change in flexibility, because nothing will ever substitute them.

Applying **DRY too early**: two similar screens merged into one configurable composable with eight boolean parameters, which then needs `if` branches for every difference. Splitting them back is costly.

Applying **SRP mechanically**: a use case class per repository method that only forwards the call (`GetUserUseCase` calling `repository.getUser()`). It adds a layer without isolating any rule.

The test I use: does this abstraction isolate something that is likely to change, or make something testable that is not otherwise? If neither, it is ceremony.

### Q14. How do you apply these principles in code review without being dogmatic?

I review for **consequences**, not for principle names. Instead of "this violates SRP", I write "this ViewModel now formats prices too; when the design team changes the currency display, this file and its tests change. Could the formatter move to the UI layer?" That explains the cost and suggests a fix.

I separate blocking from non-blocking comments. Blocking: Android types in ViewModels or domain, a feature depending on another feature's implementation, a fake that does not match the real contract, business rules duplicated across screens. Non-blocking: naming, a method that could be extracted, an interface that may not be needed.

I also move recurring comments into tooling, so reviews stop repeating them: module dependency rules checked in the build, lint or Konsist rules (no `android.*` imports in `:core:domain`, no `KoinComponent` outside DI code), and `@CallSuper` and `@VisibleForTesting` annotations.

> [!SENIOR]
> The lead-level point is that principles scale through **defaults and automation**, not through reviewers remembering them: module templates that set up domain and data correctly, architecture tests in CI, and an architecture decision record that says which principles the team applies strictly and where it accepts trade-offs.

### Q15. How would you refactor a 3,000-line Activity that handles a payment flow?

Safely and incrementally, because payments are high risk.

First, **characterise behaviour**: add tests around what it does today. Often that means instrumented or Robolectric tests for the main paths and screenshot tests for key states, because the code is not unit-testable yet.

Second, **extract the pure logic** with the highest change rate: validation, fee calculation, state transitions. Move them into plain Kotlin classes with unit tests. These are low-risk, high-value moves.

Third, **introduce a ViewModel** with a single `UiState` and move state and coordination from the Activity into it, behind interfaces for the payment SDK, the network and analytics. The Activity shrinks to rendering and forwarding events.

Fourth, **put the payment SDK behind an adapter** so that its callbacks become suspend functions or a `Flow`, and its quirks are isolated.

Fifth, migrate the UI (to Compose, or to a cleaner View implementation) once logic is out, possibly screen by screen of the flow.

Throughout, ship small changes behind a feature flag where possible and watch payment success rate and crash rate per release.

### Q16. How do the SOLID principles show up in Jetpack Compose?

Composition over inheritance is built in: there is no base composable to extend, and behaviour is added by calling functions and chaining modifiers.

SRP and ISP appear as **state hoisting and narrow parameters**: a screen composable takes the state it renders and lambdas for events, not a ViewModel. That makes it previewable and testable, and keeping parameters narrow (a `String` rather than a whole `User`) also helps recomposition skipping.

OCP appears in **slot APIs**: `Scaffold(topBar = { ... }, floatingActionButton = { ... })` and `Button(content = { ... })` let callers extend a component's content without modifying it.

DIP appears at the route level: the route composable obtains a ViewModel (`hiltViewModel()` or `koinViewModel()`) and passes plain state down; nothing below depends on the DI framework or the data layer.

LSP matters for `Modifier`: a custom modifier must respect the contract of the layout or draw phase it participates in, and a component that ignores its `modifier` parameter breaks callers that expect padding or semantics to apply.

### Q17. What is "tell, don't ask" and how does it relate to the other principles?

It says: rather than reading an object's state to make a decision on its behalf, tell the object what you want and let it apply its own rules. `if (timer.secondsLeft == 0 && timer.attempts < 3) timer.restart()` spreads the timer's rules to every caller; `timer.tryResend()` returning a sealed result keeps them in one place.

It is cohesion applied to behaviour (logic lives with the data it uses), it reduces Demeter-style chains, and it supports SRP because the rule has one home. On Android it is a good guide for moving logic out of ViewModels into domain objects: if a ViewModel inspects several fields of a model to decide something, that decision probably belongs on the model or in a policy class.

The limit is presentation: UI code legitimately asks state objects for values to render. The principle is about decisions, not display.

### Q18. How do you introduce design principles to a team that has none and a large legacy codebase?

Not by a big rewrite and not by a slide deck. I start with **pain**: which areas cause the most bugs, merge conflicts or slow builds. Those show where missing boundaries cost the most.

Then I set a few rules that new code must follow and that tooling can check: no Android types in ViewModels or domain, constructor injection only, repository interfaces owned by the consuming module, new features in their own module. I add a module template and an example feature that follows them, so the right way is also the easy way.

For legacy code I use the boy scout rule: every change to an old area leaves it slightly better (extract one rule with a test, inject one dependency). I track a few indicators (unit-test coverage of domain logic, number of classes over a size threshold, build time for a typical change) and share progress.

Finally, I write down the trade-offs we accept, so principles do not become dogma: where we skip a domain layer, where duplication is preferred, when an interface is required.

## Problem solving

### Problem 1: Make a search ViewModel testable

The ViewModel below cannot be unit-tested on the JVM. Identify which principles it violates and refactor it.

```kotlin
class SearchViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("search", Context.MODE_PRIVATE)
    private val api = Retrofit.Builder().baseUrl("https://api.example.com/").build().create(SearchApi::class.java)

    val results = MutableLiveData<List<String>>()
    val error = MutableLiveData<String>()

    fun search(query: String) {
        if (query.length < 3) { error.value = app.getString(R.string.too_short); return }
        prefs.edit().putString("last", query).apply()
        viewModelScope.launch {
            try {
                results.value = api.search(query).items.map { it.title.uppercase() }
                FirebaseAnalytics.getInstance(getApplication()).logEvent("search", bundleOf("q" to query))
            } catch (e: Exception) {
                error.value = e.message
            }
        }
    }
}
```

#### Solution

Violations: **DIP** (creates Retrofit, SharedPreferences and Firebase itself, depends on concrete details), **SRP** (validation, persistence of history, networking, formatting, analytics and presentation state in one class), Android types in the ViewModel (`Application`, `getString`), and `catch (e: Exception)` also swallows `CancellationException`, which breaks coroutine cancellation.

```kotlin
// Domain abstractions owned by the feature.
fun interface SearchRepository { suspend fun search(query: String): List<SearchResult> }   // HTTP errors arrive as IOException
interface SearchHistory { suspend fun save(query: String) }   // best effort: does not throw
fun interface SearchTracker { fun searched(query: String) }

// Pure rule, testable alone.
object QueryValidator {
    const val MIN_LENGTH = 3
    fun isValid(query: String) = query.trim().length >= MIN_LENGTH
}

sealed interface SearchUiState {
    data object Idle : SearchUiState
    data object Loading : SearchUiState
    data class Results(val titles: List<String>) : SearchUiState
    data class Error(@StringRes val message: Int) : SearchUiState   // resolved in the UI
}

class SearchViewModel(
    private val repository: SearchRepository,
    private val history: SearchHistory,
    private val tracker: SearchTracker,
) : ViewModel() {

    private val _state = MutableStateFlow<SearchUiState>(SearchUiState.Idle)
    val state: StateFlow<SearchUiState> = _state.asStateFlow()

    private var searchJob: Job? = null

    fun search(query: String) {
        searchJob?.cancel()          // an older search must not overwrite a newer one
        if (!QueryValidator.isValid(query)) {
            _state.value = SearchUiState.Error(R.string.too_short)
            return
        }
        searchJob = viewModelScope.launch {
            _state.value = SearchUiState.Loading
            history.save(query)
            _state.value = try {
                val results = repository.search(query)
                tracker.searched(query)
                SearchUiState.Results(results.map { it.title })   // display casing belongs in the UI theme
            } catch (e: IOException) {
                SearchUiState.Error(R.string.network_error)
            }
            // CancellationException is not caught, so cancellation propagates correctly.
        }
    }
}
```

```kotlin
class SearchViewModelTest {
    @get:Rule val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun `short query shows error and does not hit the network`() = runTest {
        var called = false
        val vm = SearchViewModel(
            repository = { called = true; emptyList() },
            history = FakeSearchHistory(),
            tracker = { },
        )
        vm.search("ab")
        assertEquals(SearchUiState.Error(R.string.too_short), vm.state.value)
        assertFalse(called)
    }
}
```

The trade-off: three small interfaces and a validator object instead of one class. In return, every behaviour is tested on the JVM in milliseconds, and analytics, storage or API changes no longer touch the ViewModel. `R.string` ids are plain `Int`s, so using them in state does not require Android at test time.

### Problem 2: Fix a Liskov violation in a cache hierarchy

```kotlin
open class MemoryCache<K, V>(private val maxSize: Int) {
    protected val map = LinkedHashMap<K, V>()
    open fun put(key: K, value: V) {
        map[key] = value
        if (map.size > maxSize) map.remove(map.keys.first())
    }
    open fun get(key: K): V? = map[key]
}

// "Never evicts important images."
class PinnedImageCache(maxSize: Int) : MemoryCache<String, Bitmap>(maxSize) {
    private val pinned = mutableSetOf<String>()
    fun pin(key: String) { pinned += key }
    override fun put(key: String, value: Bitmap) {
        if (key in pinned) { map[key] = value; return }   // skips eviction
        super.put(key, value)
    }
}
```

Code that relies on `MemoryCache` never exceeding `maxSize` (for example a memory budget calculation) breaks with `PinnedImageCache`. Explain the violation and redesign.

#### Solution

The base type's **invariant** is "size never exceeds `maxSize`". The subclass weakens it: pinned entries are added without eviction, so the cache can grow without bound, and with `Bitmap` values that means `OutOfMemoryError` on low-memory devices. Code written against `MemoryCache` cannot substitute `PinnedImageCache` safely, which is an LSP violation. The `protected val map` also lets subclasses bypass the base class's rules, which is what made the violation easy.

Redesign with composition and an explicit eviction policy, so the invariant is enforced in one place and pinning is a policy choice, not an override:

```kotlin
fun interface EvictionPolicy<K> {
    /** Returns the key to evict from [candidates] (oldest first), or null if none may be evicted. */
    fun choose(candidates: Sequence<K>): K?
}

class BoundedCache<K, V>(
    private val maxSize: Int,
    private val policy: EvictionPolicy<K> = EvictionPolicy { it.firstOrNull() },
) {
    private val map = LinkedHashMap<K, V>(16, 0.75f, true)   // access order = LRU

    @Synchronized
    fun put(key: K, value: V): Boolean {
        map[key] = value
        while (map.size > maxSize) {
            val victim = policy.choose(map.keys.asSequence().filter { it != key }) ?: run {
                map.remove(key)          // cannot make room: reject the insert, keep the invariant
                return false
            }
            map.remove(victim)
        }
        return true
    }

    @Synchronized
    operator fun get(key: K): V? = map[key]
}

class PinningPolicy(private val pinned: Set<String>) : EvictionPolicy<String> {
    override fun choose(candidates: Sequence<String>) = candidates.firstOrNull { it !in pinned }
}

val imageCache = BoundedCache<String, Bitmap>(maxSize = 50, policy = PinningPolicy(setOf("logo", "avatar")))
```

Now every cache honours `size <= maxSize`. If every other entry is pinned, `put` returns `false` instead of silently growing, which makes the conflict visible to the caller. In production you would usually bound by bytes (`LruCache` with `sizeOf` returning `bitmap.allocationByteCount`) rather than count, and the same design applies. Complexity: `put` is O(1) amortised for LRU, O(n) in the worst case when the policy must skip many pinned keys.

### Problem 3: Design notifications so that new channels do not modify existing code

The app sends order updates by push today. Product wants in-app banners next quarter, and email for some markets. Currently `OrderUpdatesService` has a `when (channel)` with push logic inline. Design a structure that follows OCP and DIP, and say where you would stop.

#### Solution

```kotlin
// :core:domain, owned by the policy.
data class OrderUpdate(val orderId: String, val status: OrderStatus, val userId: String)

interface UpdateChannel {
    val id: String
    suspend fun isEnabledFor(userId: String): Boolean
    suspend fun deliver(update: OrderUpdate)
}

class OrderUpdateNotifier @Inject constructor(
    private val channels: Set<@JvmSuppressWildcards UpdateChannel>,
    private val logger: Logger,
) {
    suspend fun notify(update: OrderUpdate) = coroutineScope {
        channels.forEach { channel ->
            launch {
                try {
                    if (channel.isEnabledFor(update.userId)) channel.deliver(update)
                } catch (e: IOException) {
                    logger.warn("channel ${channel.id} failed for ${update.orderId}", e)
                }
            }
        }
    }
}
```

```kotlin
// :core:notifications (Android), detail behind the abstraction.
class PushChannel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val prefs: NotificationPrefs,
) : UpdateChannel {
    override val id = "push"
    override suspend fun isEnabledFor(userId: String) =
        NotificationManagerCompat.from(context).areNotificationsEnabled() && prefs.orderPushEnabled()
    override suspend fun deliver(update: OrderUpdate) { /* build and post the notification */ }
}

// Next quarter: one new class and one binding; nothing existing changes.
class InAppBannerChannel @Inject constructor(private val bus: InAppMessageBus) : UpdateChannel {
    override val id = "in_app"
    override suspend fun isEnabledFor(userId: String) = true
    override suspend fun deliver(update: OrderUpdate) = bus.show(update.toBanner())
}

// Hilt wiring
@Module
@InstallIn(SingletonComponent::class)
abstract class ChannelModule {
    @Binds @IntoSet abstract fun push(impl: PushChannel): UpdateChannel
    @Binds @IntoSet abstract fun inApp(impl: InAppBannerChannel): UpdateChannel
}
```

Each channel runs in its own child coroutine, and an `IOException` in one does not stop the others. The notifier depends only on the abstraction it owns, and channels are added by registration.

Where to stop (YAGNI): do not build a generic rules engine for "which channel for which market" until a second rule exists; `isEnabledFor` on each channel is enough. Do not abstract email until it is scheduled, because email is probably sent by the backend, and the right client design might be "do nothing". The extension point is justified now because the second channel is already planned, not hypothetical.

## Recap

- SRP means one reason to change, one actor; spot it by listing a file's imports and the teams that would ask for changes.
- OCP: open interfaces with registration make new types cheap; sealed types with exhaustive `when` make new operations cheap and compiler-checked. Choose by which axis changes.
- LSP is behavioural and applies to fakes and decorators; contract tests run against both fake and real implementations catch violations.
- ISP: split interfaces by client; `fun interface` makes small interfaces and fakes cheap; the SDK's `TextWatcher` and `doAfterTextChanged` are the classic example.
- DIP is about direction and ownership: the consuming (domain or feature) module owns the interface, the data module implements it, and Gradle enforces it.
- DRY is about duplicated knowledge; prefer duplication over the wrong abstraction and extract on the third real occurrence.
- KISS and YAGNI guard against speculative layers; build ahead only for things that are expensive to change later, such as schemas, public APIs and module boundaries.
- Prefer composition (lifecycle observers, delegation, Compose wrappers) over `BaseActivity` hierarchies; keep inheritance for framework types and sealed state.
- Keep Android types out of ViewModels and domain code, pass narrow parameters, and organise modules by feature for high cohesion and low coupling.
- Apply principles in review by explaining consequences, and scale them through module rules, lint and architecture tests rather than reminders.
