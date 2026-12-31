---
title: Creational Design Patterns
summary: Singleton (Kotlin object, thread safety and why DI is better), factory method, abstract factory, builder and why named arguments often replace it, prototype, object pool, and static factory functions, each with practical Android examples.
level: advanced
tags: [android, kotlin, design-patterns, creational, singleton, factory, builder, prototype, object-pool]
checked: 2026-12-23
---

## Overview

**Creational patterns** answer one question: who creates an object, when, and with which collaborators. On Android that question appears constantly. Who builds the `OkHttpClient` and how many exist? Who creates a ViewModel that needs a repository and a `SavedStateHandle`? How does the system create your `Fragment` after process death, or your `Worker` with constructor dependencies? How does one codebase produce a Google Play build and a build for devices without Google Mobile Services?

Interviewers use creational patterns to probe:

- **Singletons**, because every Android app has too many. A senior answer explains how Kotlin `object` and `by lazy` are initialised on the JVM, what thread safety they do and do not give, why process death and multi-process apps matter, and how to make a singleton injectable without a big-bang rewrite.
- **Factories**, because Android is full of them: `ViewModelProvider.Factory`, `FragmentFactory`, `WorkerFactory`, `RecyclerView.Adapter.onCreateViewHolder`, Retrofit's `Converter.Factory`.
- **Builders**, because the SDK and Square libraries use them everywhere (`NotificationCompat.Builder`, `Retrofit.Builder`, `OkHttpClient.Builder`, `Room.databaseBuilder`), while Kotlin's named and default arguments make most hand-written builders unnecessary. Knowing when a builder still pays is a judgement question.
- **Prototype and object pools**, which appear in performance discussions: `copy()`, `OkHttpClient.newBuilder()`, `Message.obtain()`, `RecycledViewPool`.

> [!NOTE]
> Dependency injection is the creational technique that matters most in modern apps. Its principles and frameworks have their own section (**Dependency Injection**). This page shows how the classic patterns relate to it, and why DI usually replaces hand-rolled singletons.

## How it works under the hood

### How a Kotlin `object` is initialised

A Kotlin `object` compiles to a final class with a private constructor and a `public static final INSTANCE` field assigned in the class's static initialiser (`<clinit>`).

```kotlin
object Clock { fun now() = System.currentTimeMillis() }
```

```java
// Roughly what the JVM sees (decompiled)
public final class Clock {
    public static final Clock INSTANCE;
    private Clock() {}
    static { INSTANCE = new Clock(); }
    public final long now() { return System.currentTimeMillis(); }
}
```

The JVM specification guarantees that **class initialisation runs exactly once** and that other threads trying to use the class block until it finishes (the initialisation lock in JLS 12.4.2). So an `object` is created lazily on first use of the class and safely, without any code from you. That is the "initialisation-on-demand holder" idiom from Java, done by the compiler.

What it does **not** give you:

- **Thread safety of the object's state.** A `var cache = mutableMapOf<...>()` inside the `object` is shared by every thread in the process.
- **Constructor parameters.** An `object` cannot take a `Context`, so anything that needs one ends up with a mutable `lateinit var context` and an `init(context)` call, which is a source of crashes when it is forgotten.
- **Control over when.** The first caller pays the cost, often on the main thread during startup.
- **Replaceability.** Callers refer to the concrete `Clock` directly, so tests cannot substitute it.

### `by lazy` and double-checked locking

`by lazy` creates a `Lazy<T>` whose default mode is `LazyThreadSafetyMode.SYNCHRONIZED`: the initialiser runs once, guarded by a lock, and the result is stored in a `@Volatile` field so later reads take no lock. That is double-checked locking implemented correctly.

| Mode | Guarantee | Use when |
| --- | --- | --- |
| `SYNCHRONIZED` (default) | Initialiser runs at most once; other threads wait | Shared values that are expensive or must be unique |
| `PUBLICATION` | Initialiser may run on several threads; first published value wins | Cheap, idempotent initialisers where you want to avoid blocking |
| `NONE` | No synchronisation at all | Single-threaded use only, such as a View property touched only on the main thread |

The hand-written form, used by Room's classic `getInstance(context)`, needs `@Volatile`. Without it, the Java Memory Model allows another thread to see the reference before the object's fields are fully written.

```kotlin
@Volatile private var instance: AppDatabase? = null

fun getInstance(context: Context): AppDatabase =
    instance ?: synchronized(this) {
        instance ?: build(context.applicationContext).also { instance = it }
    }
```

### Singletons live per process, not per app

On Android a "singleton" is really a **per-process static**:

- **Process death** destroys it. When the user returns, the system recreates the last Activity in a new process, and any state that only existed in a singleton is gone. A singleton must not be the only home of state the UI needs (use `SavedStateHandle` or persistence).
- **Multi-process apps** (`android:process=":sync"` on a service) get **one instance per process**. A singleton cache or in-memory session is silently duplicated, and the processes do not see each other's writes.
- **Unit tests** run many tests in one JVM, so a singleton's state leaks from one test into the next unless every test resets it.

### Where Android uses creational patterns

| Pattern | In the Android SDK, Jetpack and common libraries |
| --- | --- |
| Singleton or shared instance | `Application` (one per process), `WorkManager.getInstance(context)`, `ProcessLifecycleOwner.get()`, `Dispatchers.IO` |
| Factory method | `RecyclerView.Adapter.onCreateViewHolder`, `ViewModelProvider.Factory.create`, `FragmentFactory.instantiate`, `WorkerFactory.createWorker`, `LayoutInflater.Factory2.onCreateView`, `Fragment.newInstance` idiom |
| Abstract factory | Retrofit `Converter.Factory` and `CallAdapter.Factory`, a Compose design system theme providing colours, typography and shapes as one family |
| Builder | `NotificationCompat.Builder`, `AlertDialog.Builder`, `Retrofit.Builder`, `OkHttpClient.Builder`, `Room.databaseBuilder`, `Constraints.Builder`, `PeriodicWorkRequestBuilder`, DSL builders such as `navOptions { }` |
| Prototype | `data class` `copy()`, `OkHttpClient.newBuilder()`, `Intent(Intent)` copy constructor, `Bundle.deepCopy()` (API 26+), `Paint(Paint)` |
| Object pool | `Message.obtain()`, `MotionEvent.obtain()`, `VelocityTracker.obtain()`, `RecyclerView.RecycledViewPool`, OkHttp `ConnectionPool`, `androidx.core.util.Pools`, image loaders' bitmap pools |

### Framework-created objects need factories

Android creates many of your objects itself, often through reflection on a no-argument constructor. That is why the platform exposes factory hooks: they are the only way to get constructor injection into objects you do not instantiate.

```mermaid
flowchart LR
  Sys["System or Jetpack creates an object"] --> Q["Is there a factory hook?"]
  Q -->|"ViewModel"| VMF["ViewModelProvider.Factory with CreationExtras"]
  Q -->|"Fragment"| FF["FragmentFactory.instantiate"]
  Q -->|"Worker"| WF["WorkerFactory.createWorker"]
  Q -->|"Activity, Service, Receiver"| ACF["AppComponentFactory, API 28+"]
  VMF --> CI["Constructor injection possible"]
  FF --> CI
  WF --> CI
  ACF --> CI
```

Hilt and Koin plug into exactly these hooks: `HiltViewModelFactory`, `HiltWorkerFactory`, Koin's `workManagerFactory()`. For Activities, Hilt uses field injection after a bytecode transformation rather than `AppComponentFactory`, because `AppComponentFactory` only exists from API 28.

### Dependency injection as the creational pattern behind the others

Every creational pattern answers "who calls the constructor". DI gives one uniform answer: classes do not create their collaborators; a **composition root** (the `Application` or the DI graph) creates long-lived objects once and passes them down. Factories and builders become tools the composition root uses, rather than code scattered through features.

```mermaid
flowchart TD
  Root["Composition root: Application or DI graph"] --> Net["OkHttpClient, Retrofit, APIs"]
  Root --> Db["Room database and DAOs"]
  Net --> Repo["Repositories"]
  Db --> Repo
  Repo --> F["ViewModel factories"]
  F --> VM["ViewModels"]
  VM --> UI["Composables, Fragments, Activities"]
```

## Code examples

### Singleton: the three Kotlin forms

```kotlin
// 1. Stateless utility: an object is ideal.
object Hashing {
    fun sha256(bytes: ByteArray): String =
        java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

// 2. Needs a Context: companion getInstance with double-checked locking (Room's classic pattern).
//    Room 3 (package androidx.room3) also takes a SQLiteDriver via setDriver(...); the pattern is the same.
@Database(entities = [NoteEntity::class], version = 1)
abstract class AppDatabase : RoomDatabase() {
    abstract fun noteDao(): NoteDao

    companion object {
        @Volatile private var instance: AppDatabase? = null

        fun getInstance(context: Context): AppDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,          // never hold an Activity
                    AppDatabase::class.java,
                    "app.db",
                ).build().also { instance = it }
            }
    }
}

// 3. Expensive value created on first use: by lazy (SYNCHRONIZED by default).
class App : Application() {
    val imageLoader: ImageLoader by lazy {
        ImageLoader.Builder(this).crossfade(true).build()
    }
}
```

The `applicationContext` call is not a detail. A singleton that stores an Activity `Context` keeps that Activity, its views and its bitmaps alive for the life of the process, and LeakCanary will report it after the first rotation.

### Why singletons hurt, and the DI alternative

```kotlin
// Hard-wired: the dependency is invisible and cannot be replaced.
object Analytics {
    private val firebase by lazy { Firebase.analytics }
    fun track(event: String, params: Map<String, Any> = emptyMap()) {
        firebase.logEvent(event) { params.forEach { (k, v) -> param(k, v.toString()) } }
    }
}

class CheckoutViewModel(private val repository: CartRepository) : ViewModel() {
    fun onPay() {
        Analytics.track("pay_tapped")      // hidden dependency: tests now log to Firebase
        // ...
    }
}
```

Problems: the ViewModel's constructor lies about what it needs, tests either crash (Firebase is not initialised on the JVM) or send real events, and state inside the singleton survives between tests.

The fix keeps **one shared instance** but makes sharing a wiring decision:

```kotlin
interface EventTracker {
    fun track(event: String, params: Map<String, Any> = emptyMap())
}

class FirebaseEventTracker @Inject constructor(
    private val analytics: FirebaseAnalytics,
) : EventTracker {
    override fun track(event: String, params: Map<String, Any>) {
        analytics.logEvent(event) { params.forEach { (k, v) -> param(k, v.toString()) } }
    }
}

@Module
@InstallIn(SingletonComponent::class)
abstract class TrackingModule {
    @Binds @Singleton
    abstract fun tracker(impl: FirebaseEventTracker): EventTracker
}

@HiltViewModel
class CheckoutViewModel @Inject constructor(
    private val repository: CartRepository,
    private val tracker: EventTracker,               // explicit, replaceable
) : ViewModel() {
    fun onPay() { tracker.track("pay_tapped") }
}

// Test
class RecordingTracker : EventTracker {
    val events = mutableListOf<String>()
    override fun track(event: String, params: Map<String, Any>) { events += event }
}
```

`@Singleton` on the binding gives the same "one instance per process" as `object`, but the scope is a property of the graph, not of the class, and tests replace it with `@TestInstallIn` or by constructing the ViewModel with a fake.

### Migrating an existing singleton without touching every call site

```kotlin
// Step 1: extract an interface and make the existing object implement it. No call sites change.
object Analytics : EventTracker {
    override fun track(event: String, params: Map<String, Any>) { /* existing code */ }
}

// Step 2: new and touched classes take the interface, defaulting to the singleton.
class ProfileViewModel(
    private val repository: ProfileRepository,
    private val tracker: EventTracker = Analytics,   // production unchanged, tests can pass a fake
) : ViewModel()

// Step 3: a lint or Konsist rule flags new direct uses of `Analytics.` outside the DI module,
// so the count only goes down. When it reaches zero, remove the default and bind it in the graph.
```

### Factory method: `onCreateViewHolder` is the textbook case

In the GoF definition, a **factory method** is a method that a framework calls to create an object, and that subclasses override to decide the concrete type. `RecyclerView.Adapter` is exactly that: `RecyclerView` decides **when** a holder is needed, and your adapter decides **what** to create.

```kotlin
sealed interface FeedItem {
    val id: String
    data class Post(override val id: String, val text: String) : FeedItem
    data class Ad(override val id: String, val imageUrl: String) : FeedItem
}

class FeedAdapter : ListAdapter<FeedItem, RecyclerView.ViewHolder>(Diff) {

    override fun getItemViewType(position: Int): Int = when (getItem(position)) {
        is FeedItem.Post -> R.layout.item_post
        is FeedItem.Ad -> R.layout.item_ad
    }

    // Factory method: RecyclerView calls this only when its pools have no reusable holder.
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val view = LayoutInflater.from(parent.context).inflate(viewType, parent, false)
        return when (viewType) {
            R.layout.item_post -> PostHolder(view)
            R.layout.item_ad -> AdHolder(view)
            else -> error("Unknown view type $viewType")
        }
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        when (val item = getItem(position)) {
            is FeedItem.Post -> (holder as PostHolder).bind(item)
            is FeedItem.Ad -> (holder as AdHolder).bind(item)
        }
    }

    private object Diff : DiffUtil.ItemCallback<FeedItem>() {
        override fun areItemsTheSame(a: FeedItem, b: FeedItem) = a.id == b.id
        override fun areContentsTheSame(a: FeedItem, b: FeedItem) = a == b
    }
}
```

Using the layout id as the view type is a common trick: it is unique per layout and avoids a separate constant table.

### Factory method: `ViewModelProvider.Factory` and `CreationExtras`

`ViewModelProvider` decides whether a ViewModel already exists in the `ViewModelStore`. Only when it does not, it calls the factory's `create`. That is why you never call a ViewModel's constructor yourself: a direct call would create a new instance on every configuration change.

```kotlin
class NoteDetailViewModel(
    private val noteId: String,
    private val repository: NoteRepository,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    companion object {
        // lifecycle-viewmodel's DSL builds a ViewModelProvider.Factory from initializers.
        fun factory(noteId: String): ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val app = this[ViewModelProvider.AndroidViewModelFactory.APPLICATION_KEY] as NotesApp
                NoteDetailViewModel(
                    noteId = noteId,
                    repository = app.container.noteRepository,
                    savedStateHandle = createSavedStateHandle(),   // from CreationExtras
                )
            }
        }
    }
}

// Compose
@Composable
fun NoteDetailRoute(noteId: String) {
    val viewModel: NoteDetailViewModel = viewModel(factory = NoteDetailViewModel.factory(noteId))
    // ...
}
```

`CreationExtras` is how the owner passes context to the factory without the factory holding references: the `Application`, the `SavedStateRegistryOwner` and the default arguments (navigation arguments) that `createSavedStateHandle()` uses. With Hilt you write none of this; `@HiltViewModel` generates the equivalent factory.

### Factory method: `FragmentFactory` and the `newInstance` idiom

The system recreates Fragments after configuration changes and process death by calling their **no-argument constructor** through reflection. So arguments go into a `Bundle`, and a companion `newInstance` is the conventional static factory:

```kotlin
class ReceiptFragment : Fragment(R.layout.fragment_receipt) {
    private val orderId: String get() = requireArguments().getString(ARG_ORDER_ID)!!

    companion object {
        private const val ARG_ORDER_ID = "order_id"
        fun newInstance(orderId: String) = ReceiptFragment().apply {
            arguments = bundleOf(ARG_ORDER_ID to orderId)    // survives recreation
        }
    }
}
```

When a Fragment needs **constructor** dependencies, install a `FragmentFactory`, which the `FragmentManager` uses for every recreation:

```kotlin
class AppFragmentFactory(
    private val tracker: EventTracker,
) : FragmentFactory() {
    override fun instantiate(classLoader: ClassLoader, className: String): Fragment =
        when (loadFragmentClass(classLoader, className)) {
            ReceiptFragment::class.java -> ReceiptFragment(tracker)
            else -> super.instantiate(classLoader, className)
        }
}

class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Must be set before super.onCreate, which restores fragments.
        supportFragmentManager.fragmentFactory = AppFragmentFactory(appContainer.tracker)
        super.onCreate(savedInstanceState)
    }
}
```

Setting the factory **after** `super.onCreate` is a classic bug: restored Fragments are created with the default factory and crash with `Fragment$InstantiationException` because there is no no-argument constructor.

### Factory functions: Kotlin's idiomatic static factories

Kotlin has no `static`, but top-level functions and companion functions give named constructors with real advantages over constructors: they can return a subtype, return a cached instance, validate and return `null` or a `Result`, and have descriptive names.

```kotlin
@JvmInline
value class Email private constructor(val value: String) {
    companion object {
        private val pattern = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")

        // Validating factory: an invalid Email cannot exist.
        fun parse(raw: String): Email? = raw.trim().lowercase().takeIf(pattern::matches)?.let(::Email)
    }
}

// Factory function named like the type it returns: the Kotlin convention used by
// MutableStateFlow(), Channel(), CoroutineScope(), Job().
fun RetryPolicy(maxAttempts: Int = 3, baseDelayMs: Long = 200): RetryPolicy =
    if (maxAttempts <= 1) NoRetry else ExponentialRetry(maxAttempts, baseDelayMs)

sealed interface RetryPolicy
data object NoRetry : RetryPolicy
data class ExponentialRetry(val maxAttempts: Int, val baseDelayMs: Long) : RetryPolicy
```

`Channel(capacity)` is a good real example: the function picks an internal implementation (a buffered channel, or a conflating one for `CONFLATED` and the drop-on-overflow policies) from its arguments, all hidden behind the `Channel` interface.

### Abstract factory: Google Play services versus a non-GMS build

An **abstract factory** creates a **family** of related objects that must be consistent with each other. A practical Android case: the same app shipped to Google Play devices and to devices without Google Mobile Services (for example, an AppGallery build using Huawei Mobile Services). Maps, location and push must all come from the same provider family.

```kotlin
// :core:platform-api (pure interfaces; LatLng is your own data class, not the Google Maps one)
interface LocationClient { fun locations(intervalMs: Long): Flow<LatLng> }
interface PushTokenProvider { suspend fun token(): String }
interface MapRenderer { @Composable fun Map(markers: List<LatLng>, modifier: Modifier) }

// The abstract factory: one method per product in the family.
interface MobileServicesFactory {
    fun locationClient(context: Context): LocationClient
    fun pushTokenProvider(): PushTokenProvider
    fun mapRenderer(): MapRenderer
}
```

```kotlin
// :platform:gms, compiled only into the "play" flavour.
class GmsServicesFactory : MobileServicesFactory {
    override fun locationClient(context: Context): LocationClient =
        FusedLocationClient(LocationServices.getFusedLocationProviderClient(context))
    override fun pushTokenProvider(): PushTokenProvider = FcmTokenProvider()
    override fun mapRenderer(): MapRenderer = GoogleMapRenderer()
}

// :platform:hms, compiled only into the "gallery" flavour.
class HmsServicesFactory : MobileServicesFactory {
    override fun locationClient(context: Context): LocationClient = HmsLocationClient(context)
    override fun pushTokenProvider(): PushTokenProvider = HmsTokenProvider()
    override fun mapRenderer(): MapRenderer = PetalMapRenderer()
}
```

```kotlin
// app/build.gradle.kts
android {
    flavorDimensions += "services"
    productFlavors {
        create("play") { dimension = "services" }
        create("gallery") { dimension = "services" }
    }
}
dependencies {
    "playImplementation"(project(":platform:gms"))
    "galleryImplementation"(project(":platform:hms"))
}
```

```kotlin
// src/play/kotlin/.../ServicesModule.kt (a gallery copy binds HmsServicesFactory)
@Module
@InstallIn(SingletonComponent::class)
object ServicesModule {
    @Provides @Singleton
    fun factory(): MobileServicesFactory = GmsServicesFactory()

    @Provides fun location(f: MobileServicesFactory, @ApplicationContext c: Context) = f.locationClient(c)
    @Provides fun push(f: MobileServicesFactory) = f.pushTokenProvider()
    @Provides fun map(f: MobileServicesFactory) = f.mapRenderer()
}
```

Features depend only on `LocationClient`, `PushTokenProvider` and `MapRenderer`. The factory guarantees consistency (you cannot accidentally pair FCM tokens with HMS location), and the build-time flavour split keeps the other provider's SDK out of the APK entirely.

```mermaid
flowchart TD
  F["Feature code"] --> I["LocationClient, PushTokenProvider, MapRenderer"]
  AF["MobileServicesFactory"] --> I
  G["GmsServicesFactory, play flavour"] -.->|"implements"| AF
  H["HmsServicesFactory, gallery flavour"] -.->|"implements"| AF
```

### Abstract factory: a Compose design system theme

A design system theme is also an abstract factory: one brand produces a consistent family of colours, typography, shapes and illustrations. In Compose the family travels through `CompositionLocal`s.

```kotlin
interface BrandKit {
    val colors: ColorScheme
    val typography: Typography
    val shapes: Shapes
    @Composable fun Logo(modifier: Modifier = Modifier)
    fun emptyStateIllustration(): Int     // drawable res
}

object FreshMartBrand : BrandKit {
    override val colors = lightColorScheme(primary = Color(0xFF2E7D32))
    override val typography = Typography()
    override val shapes = Shapes(medium = RoundedCornerShape(12.dp))
    @Composable override fun Logo(modifier: Modifier) =
        Image(painterResource(R.drawable.logo_freshmart), contentDescription = "FreshMart", modifier = modifier)
    override fun emptyStateIllustration() = R.drawable.empty_freshmart
}

val LocalBrandKit = staticCompositionLocalOf<BrandKit> { error("No BrandKit provided") }

@Composable
fun BrandTheme(kit: BrandKit, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalBrandKit provides kit) {
        MaterialTheme(colorScheme = kit.colors, typography = kit.typography, shapes = kit.shapes, content = content)
    }
}
```

`staticCompositionLocalOf` fits here because the brand never changes while the app runs; a change would recompose the whole subtree, which is acceptable for a value that changes at most once.

### Builder: the SDK and library builders you use daily

Builders exist in Android mainly because of **Java**: no named or default arguments, so objects with many optional settings were built step by step, then frozen with `build()`.

```kotlin
// NotificationCompat.Builder: many optional settings, one immutable Notification.
fun orderShippedNotification(context: Context, order: Order): Notification =
    NotificationCompat.Builder(context, CHANNEL_ORDERS)                 // channel required on API 26+
        .setSmallIcon(R.drawable.ic_truck)
        .setContentTitle(context.getString(R.string.order_shipped_title))
        .setContentText(context.getString(R.string.order_shipped_body, order.number))
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setCategory(NotificationCompat.CATEGORY_STATUS)
        .setAutoCancel(true)
        .setContentIntent(order.detailPendingIntent(context))
        .build()

// OkHttp and Retrofit builders: configuration assembled once at the composition root.
val okHttp: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .addInterceptor(authInterceptor)
    .build()

val retrofit: Retrofit = Retrofit.Builder()
    .baseUrl("https://api.example.com/")       // validated: must end in '/'
    .client(okHttp)
    .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
    .build()

// WorkManager: builders for constraints and requests.
val syncRequest = PeriodicWorkRequestBuilder<SyncWorker>(1, TimeUnit.HOURS)
    .setConstraints(
        Constraints.Builder()
            .setRequiredNetworkType(NetworkType.UNMETERED)
            .setRequiresBatteryNotLow(true)
            .build()
    )
    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
    .build()
```

Note `Retrofit.Builder().build()` validates (a base URL is required, and it must end in `/`). A good builder's `build()` is where cross-field validation happens, after every optional setting has been applied. In your own Kotlin class, an `init { require(...) }` block can do the same check.

### Builder versus named and default arguments

For your own Kotlin types, a hand-written builder is usually unnecessary:

```kotlin
// Java-style builder in Kotlin: boilerplate, mutable intermediate state, no compile-time required fields.
class BannerConfigBuilder {
    private var title: String? = null
    private var subtitle: String? = null
    private var dismissible = true
    fun title(t: String) = apply { title = t }
    fun subtitle(s: String) = apply { subtitle = s }
    fun dismissible(d: Boolean) = apply { dismissible = d }
    fun build() = BannerConfig(requireNotNull(title), subtitle, dismissible)
}

// Kotlin: required parameters have no default, so the compiler enforces them.
data class BannerConfig(
    val title: String,
    val subtitle: String? = null,
    val dismissible: Boolean = true,
    val style: BannerStyle = BannerStyle.Info,
)

val banner = BannerConfig(title = "Offline", dismissible = false)
```

A builder still earns its place when:

| Situation | Why a builder helps | Example |
| --- | --- | --- |
| Called from Java | No named or default arguments in Java (`@JvmOverloads` only helps with trailing defaults) | A library with Java consumers |
| Validation across fields at the end | `build()` can check combinations (for a plain Kotlin class, `init { require(...) }` can too) | `Retrofit.Builder`, `Room.databaseBuilder` (migrations versus `fallbackToDestructiveMigration`) |
| Step-by-step or conditional assembly | Settings added in loops or branches before freezing | Adding interceptors per flavour, building a request with optional headers |
| Binary-compatible public APIs | Adding a builder method does not break existing callers; adding a constructor parameter changes the JVM signature | SDKs published to other teams |
| Nested, tree-shaped structures | A DSL reads like the structure | Gradle KTS, `navOptions { }`, `buildList { }`, Compose itself |

The last row is Kotlin's idiomatic builder: a **type-safe DSL** using a lambda with receiver.

```kotlin
@DslMarker annotation class NotificationDsl

@NotificationDsl
class NotificationSpec(private val context: Context, private val channelId: String) {
    var title: CharSequence = ""
    var text: CharSequence = ""
    @DrawableRes var icon: Int = R.drawable.ic_notification
    private val actions = mutableListOf<NotificationCompat.Action>()

    fun action(@DrawableRes icon: Int, title: CharSequence, intent: PendingIntent) {
        actions += NotificationCompat.Action.Builder(icon, title, intent).build()
    }

    internal fun build(): Notification {
        require(title.isNotEmpty()) { "Notification title is required" }
        return NotificationCompat.Builder(context, channelId)
            .setSmallIcon(icon)
            .setContentTitle(title)
            .setContentText(text)
            .apply { actions.forEach(::addAction) }
            .build()
    }
}

fun notification(context: Context, channelId: String, block: NotificationSpec.() -> Unit): Notification =
    NotificationSpec(context, channelId).apply(block).build()

// Usage
val n = notification(context, CHANNEL_ORDERS) {
    title = "Order shipped"
    text = "Arriving Thursday"
    action(R.drawable.ic_track, "Track", trackIntent)
}
```

`@DslMarker` stops inner blocks from accidentally calling outer receivers' members, which matters once DSLs nest.

### Prototype: `copy()`, `newBuilder()` and their traps

**Prototype** creates new objects by copying a configured instance. In Kotlin, every `data class` has it built in:

```kotlin
data class FilterState(
    val query: String = "",
    val categories: Set<Category> = emptySet(),
    val priceRange: IntRange = 0..Int.MAX_VALUE,
    val sort: Sort = Sort.Relevance,
)

// Immutable UI state updated by copying: the basis of StateFlow-based ViewModels.
_state.update { it.copy(sort = Sort.PriceLowToHigh) }
```

`copy()` is **shallow**. If a property holds a mutable object, the copy shares it:

```kotlin
data class Draft(val title: String, val tags: MutableList<String>)

val a = Draft("Trip", mutableListOf("travel"))
val b = a.copy(title = "Trip copy")
b.tags += "work"
println(a.tags)   // [travel, work]: both drafts share one list
```

Keep state classes deeply immutable (read-only types holding new collections, or `kotlinx.collections.immutable`) so a shallow copy is always safe, and so `StateFlow`'s equality-based deduplication and Compose's stability inference behave correctly.

OkHttp's `newBuilder()` is prototype used for performance: a client derived from a base client **shares its connection pool, dispatcher and cache**, so each feature can tweak timeouts or interceptors without opening new connection pools.

```kotlin
val baseClient: OkHttpClient = OkHttpClient.Builder()
    .addInterceptor(authInterceptor)
    .build()

// Shares connections and threads with baseClient; only the timeout differs.
val uploadClient: OkHttpClient = baseClient.newBuilder()
    .writeTimeout(2, TimeUnit.MINUTES)
    .build()
```

Creating a fresh `OkHttpClient()` per request or per repository is a classic performance bug: each one brings its own pool and threads, so connections are not reused and memory grows.

### Object pool: `Message.obtain()`, `RecycledViewPool` and allocation-free drawing

An **object pool** keeps a set of reusable objects so callers borrow and return them rather than allocate. The Android framework pools objects that are created at very high frequency on the main thread:

```kotlin
// Message.obtain reuses Message objects from a global pool; the Looper recycles them after dispatch.
val msg = Message.obtain(handler, WHAT_REFRESH, itemId, 0)
handler.sendMessageDelayed(msg, 300)
```

`RecyclerView` is a pool of views. Nested horizontal lists in a vertical feed can share one pool so that rows reuse each other's item views:

```kotlin
class FeedActivity : AppCompatActivity() {
    private val sharedPool = RecyclerView.RecycledViewPool().apply {
        setMaxRecycledViews(R.layout.item_poster, 20)
    }

    // In the outer adapter's onCreateViewHolder for a carousel row:
    fun bindCarousel(row: RecyclerView) {
        row.setRecycledViewPool(sharedPool)
        (row.layoutManager as LinearLayoutManager).initialPrefetchItemCount = 4
    }
}
```

For your own code, `androidx.core.util.Pools` provides simple and synchronised pools. A typical legitimate use is avoiding allocations in a custom View's `onDraw`, which runs every frame:

```kotlin
class SparklineView(context: Context, attrs: AttributeSet?) : View(context, attrs) {
    private val pointPool = Pools.SimplePool<PointF>(64)   // main-thread only, so not synchronised
    private val points = ArrayList<PointF>(64)
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { strokeWidth = 4f; style = Paint.Style.STROKE }
    private val path = Path()                               // reused, never allocated in onDraw

    var values: List<Float> = emptyList()
        set(value) { field = value; invalidate() }

    override fun onDraw(canvas: Canvas) {
        points.forEach { pointPool.release(it) }
        points.clear()
        if (values.size < 2) return
        val step = width.toFloat() / (values.size - 1)
        val max = values.max().coerceAtLeast(1f)
        values.forEachIndexed { i, v ->
            val p = pointPool.acquire() ?: PointF()
            p.set(i * step, height - (v / max) * height)
            points += p
        }
        path.rewind()
        path.moveTo(points[0].x, points[0].y)
        for (i in 1 until points.size) path.lineTo(points[i].x, points[i].y)
        canvas.drawPath(path, paint)
    }
}
```

> [!NOTE]
> On modern ART with a generational, concurrent collector, small short-lived objects are cheap, and pooling them often adds bugs (use after release, leaks of pooled objects) for no measurable gain. Pool when profiling shows allocation churn on a hot path (per frame, per touch event) or when objects are genuinely expensive (connections, threads, large bitmaps). Lint's `DrawAllocation` check flags allocations in `onDraw` for exactly this reason.

## Pitfalls and interview traps

> [!TRAP]
> **"A Kotlin `object` is thread-safe."** Its **creation** is, because JVM class initialisation is guarded by a lock and runs once. Its **state** is not: a mutable map inside the `object` is shared by every thread in the process and needs a concurrent collection, a `Mutex`, or confinement to one thread or dispatcher.

> [!TRAP]
> **Double-checked locking without `@Volatile`.** Writing `if (instance == null) synchronized(this) { if (instance == null) instance = Foo() }` with a plain field is broken under the Java Memory Model: another thread may see a non-null reference to a partially constructed object. Mark the field `@Volatile`, or use `by lazy`, which does it for you.

> [!TRAP]
> **`object` with `lateinit var context` and an `init()` call.** Every access before `init` crashes, multi-process apps need `init` in each process, tests must remember to call it, and storing anything but `applicationContext` leaks. If a singleton needs a `Context`, create it at the composition root with the Application context and inject it.

> [!WARNING]
> **Singletons and process death.** State held only in a singleton (the current cart, a selected filter, a "logged in" flag cached in memory) is gone after the system kills the backgrounded process, but the user returns to the screen that expected it. Restore from persistence or `SavedStateHandle`; treat in-memory singletons as caches.

> [!TRAP]
> **Calling a ViewModel's constructor directly.** `val vm = MyViewModel(repo)` inside an Activity or composable creates a new instance on every recreation or recomposition and never registers it with the `ViewModelStore`, so it is not cleared and state is lost. Always obtain it through `ViewModelProvider` (`by viewModels()`, `viewModel()`, `hiltViewModel()`) with a factory.

> [!TRAP]
> **Setting `FragmentFactory` after `super.onCreate()`.** Fragments are restored inside `super.onCreate`, so they are created with the default factory and crash on a missing no-argument constructor. Set the factory first.

> [!TRAP]
> **"Builders are always better for many parameters."** In Kotlin, a data class with named and default arguments gives compile-time required fields, immutability and readable call sites with no extra class. Use builders for Java consumers, cross-field validation in `build()`, step-by-step assembly or binary-compatible public APIs.

> [!TRAP]
> **`copy()` is a deep copy.** It is shallow: properties referencing mutable collections or objects are shared between the original and the copy. Keep state deeply immutable or copy nested structures explicitly.

> [!WARNING]
> **A new `OkHttpClient` per call or per repository.** Each instance has its own connection pool and dispatcher threads, so HTTP/2 connections and TLS sessions are not reused. Create one client at the composition root and derive variants with `newBuilder()`.

## Interview questions

### Q1. How do you write a singleton in Kotlin, and is it thread-safe?

For a stateless or self-contained singleton, use `object`. It compiles to a class with a static `INSTANCE` field assigned in the static initialiser, and JVM class initialisation is lazy (on first use) and guarded by the class initialisation lock, so creation happens exactly once even under concurrent access.

When the instance needs a parameter such as a `Context`, use a companion `getInstance(context)` with double-checked locking over a `@Volatile` field (Room's classic pattern), or `by lazy` in the `Application`, whose default `SYNCHRONIZED` mode does the same safely.

All of these protect **creation only**. Mutable state inside the singleton is shared across threads and needs its own protection: a `ConcurrentHashMap`, a `Mutex` for suspend code, atomics, or confining access to one dispatcher. And in a modern app I would rather not write the singleton at all: a `@Singleton` binding in Hilt (or `single` in Koin) gives one instance per process while keeping it injectable.

### Q2. Why is `@Volatile` required in double-checked locking?

Because without it the Java Memory Model allows reordering. Constructing an object is several steps: allocate memory, run the constructor, assign the reference. The JIT or CPU may publish the reference before the constructor's writes are visible to other threads. A second thread doing the unsynchronised first check sees a non-null reference and uses a partially initialised object.

`@Volatile` creates a happens-before edge: everything written before the volatile write (the constructor's field writes) is visible to any thread that reads the volatile field and sees the new value. The `synchronized` block then guarantees only one thread constructs.

In Kotlin I rarely hand-write it: `by lazy` (default `SYNCHRONIZED`) uses exactly this pattern internally, and DI frameworks generate it for scoped bindings.

### Q3. Why do singletons hurt testability, concretely?

Four ways. They are **hidden dependencies**: a class calling `Analytics.track()` does not declare it, so a test does not know what it must control. They carry **state across tests**: tests share one JVM, so a token cached by one test changes the result of another, giving order-dependent failures. They resist **substitution**: callers reference the concrete object, so you cannot run the code against a fake, and the real one may need Firebase or a database that does not exist on the JVM. And they make **parallel test execution** risky, since a test that swaps global state affects others running at the same time.

The fix is not "never share an instance". One `OkHttpClient` and one database per process are correct. The fix is to make consumers depend on an interface through the constructor, and let the composition root decide that one instance is shared.

### Q4. How would you make an existing singleton injectable without changing 200 call sites at once?

Incrementally. First, extract an interface describing what callers use, and make the existing `object` implement it; nothing at call sites changes. Second, in new code and every file touched for other reasons, take the interface as a constructor parameter, with the singleton as the **default argument** (`tracker: EventTracker = Analytics`), so production is unchanged and tests can pass a fake. Third, add a lint or Konsist rule that flags new direct references to the singleton outside the DI module, so usage only goes down. Fourth, once usage is low, bind the interface in the DI graph as `@Singleton`, remove the default argument and let the graph supply it.

This keeps every step shippable and reviewable, and the team can see progress as a count of remaining direct references.

### Q5. What is the difference between a singleton and a shared instance? Give Android examples.

A **true singleton** represents something that exists once by nature, and creating a second one is a bug or impossible. `Application` is one: the system creates exactly one per process. `WorkManager.getInstance(context)` behaves like one too: you choose its configuration, but there is one instance per process.

A **shared instance** is a convenient default you usually use, but more can be created. `Dispatchers.IO` is shared, but you can create your own dispatcher. An `OkHttpClient` should be shared, but you can derive variants.

The distinction matters for design: most of your own "singletons" should be shared instances whose class has a normal constructor, created once by the composition root and creatable fresh in tests. Reserve enforced uniqueness for real process-wide resources.

### Q6. Explain the factory method pattern with Android examples.

A factory method is a creation method that a framework or base class calls, and that subclasses or implementations override to choose the concrete type. The caller decides **when** an object is needed; the factory decides **what** to create.

`RecyclerView.Adapter.onCreateViewHolder` is the clearest example: `RecyclerView` calls it only when its caches and pools have no reusable holder, and your adapter returns the right holder for the view type. `ViewModelProvider.Factory.create` is called by `ViewModelProvider` only when the `ViewModelStore` has no instance. `FragmentFactory.instantiate` and `WorkerFactory.createWorker` are called by the `FragmentManager` and WorkManager when they need instances.

The pattern is what lets the framework control lifecycle and reuse while you keep control of construction, including constructor injection.

### Q7. How does a `ViewModelProvider.Factory` work, and what are `CreationExtras`?

`ViewModelProvider` first checks the owner's `ViewModelStore` for an existing instance under the ViewModel's key. Only if there is none does it call the factory's `create(modelClass, extras)` and store the result. That is why ViewModels survive configuration changes and why you must not call their constructors yourself.

`CreationExtras` is a typed map the owner passes to the factory so it does not need to hold references: it contains the `Application` (`APPLICATION_KEY`), the `SavedStateRegistryOwner` and `ViewModelStoreOwner` used by `createSavedStateHandle()`, and default arguments such as navigation arguments. The `viewModelFactory { initializer { ... } }` DSL builds a factory from lambdas that read those extras.

With Hilt or Koin you do not write factories; they generate or provide one. But knowing the mechanism matters when debugging "ViewModel recreated on rotation" bugs, or when a ViewModel needs runtime arguments (assisted injection, or `SavedStateHandle`).

### Q8. Why does every Fragment need a no-argument constructor, and how do you inject constructor dependencies?

Because the system recreates Fragments after configuration changes and process death. The `FragmentManager` saves the class name and arguments `Bundle`, and later instantiates the class by reflection. By default it calls the no-argument constructor, so any constructor parameters would be unavailable, and data must travel in `arguments`, hence the `newInstance(orderId)` idiom.

To use constructor injection, set a custom `FragmentFactory` on the `FragmentManager` **before** `super.onCreate()` in the Activity. Its `instantiate(classLoader, className)` builds the Fragment with its dependencies, both on first creation and on recreation. Hilt does not use this route; it uses field injection via `@AndroidEntryPoint`. Either way, arguments that identify the content (ids) still belong in the `Bundle` or `SavedStateHandle`, because they must survive process death.

### Q9. Factory method versus abstract factory: what is the difference? Give an Android example of each.

**Factory method** varies **one product**: `onCreateViewHolder` returns one holder; `WorkerFactory.createWorker` returns one worker.

**Abstract factory** creates a **family** of related products that must be used together consistently. An Android example is supporting Google Mobile Services and a non-GMS build: a `MobileServicesFactory` with `locationClient()`, `pushTokenProvider()` and `mapRenderer()`, implemented once with Google services and once with an alternative provider. Each flavour binds one implementation, so features can never mix an FCM token with another provider's location client, and each APK contains only one SDK.

Retrofit's `Converter.Factory` and `CallAdapter.Factory` are factories for families of converters and call adapters keyed by type, and a Compose design system theme is an abstract factory for colours, typography, shapes and branded components.

### Q10. When is a builder justified in Kotlin, given named and default arguments?

Usually it is not for your own types. A data class with defaults gives readable call sites, compile-time required parameters (no default means required) and immutability, which is what Java builders exist to simulate.

A builder is justified when: the API is called from **Java**, where named and default arguments do not exist; **validation across fields** belongs at the end (`Retrofit.Builder().build()` checks the base URL, `Room.databaseBuilder` checks migration settings); construction is **step by step or conditional**, such as adding interceptors per build type in a loop; the type is part of a **published API** where adding a builder method is binary compatible while adding a constructor parameter changes the JVM signature; or the structure is **tree-shaped**, where a type-safe DSL with a lambda with receiver reads like the result (`navOptions { }`, Gradle KTS, `buildList { }`).

### Q11. How does a Kotlin type-safe builder (DSL) work, and why use `@DslMarker`?

A DSL function takes a **lambda with receiver**, such as `block: NotificationSpec.() -> Unit`. Inside the lambda, `this` is the spec object, so you can set its properties and call its functions without a qualifier. The DSL function creates the spec, applies the block (`apply(block)`) and builds the result, often validating in that final step.

When DSLs nest (a `menu { item { } }`), the inner lambda can still see the outer receiver implicitly, so you could call `item { }` inside another `item` by accident. Annotating the spec classes with an annotation marked `@DslMarker` makes the compiler forbid implicit access to outer receivers; you must write `this@menu.item` explicitly if you really mean it.

Compose and Gradle KTS are the best-known DSLs on Android; `buildList` and `buildString` are small standard-library ones.

### Q12. What is the prototype pattern in Kotlin, and what is the trap with `copy()`?

Prototype creates new objects by copying an existing configured one. In Kotlin, `data class` `copy()` is the everyday form, and it underpins immutable UI state: `_state.update { it.copy(isLoading = false) }`. `OkHttpClient.newBuilder()` is another: a derived client shares the base client's connection pool, dispatcher and cache while changing a timeout or adding an interceptor. `Intent(Intent)` and `Bundle.deepCopy()` (API 26+) are SDK examples.

The trap is that `copy()` is **shallow**. A property holding a `MutableList` or a mutable object is shared between original and copy, so mutating one changes both, and StateFlow's equality-based deduplication or Compose skipping can then behave unexpectedly because the "old" state changed too. The fix is deeply immutable state: read-only collection types holding new collections, or persistent collections from `kotlinx.collections.immutable`.

### Q13. Where does Android use object pools, and when should you pool your own objects?

The framework pools objects created at very high frequency on the main thread: `Message.obtain()` (recycled by the `Looper` after dispatch), `MotionEvent.obtain()` and `VelocityTracker.obtain()` with `recycle()`, `TypedArray` (which you must `recycle()` after `obtainStyledAttributes`, or wrap in core-ktx's `use { }`). `RecyclerView` is a view pool with `RecycledViewPool`, which nested lists can share. OkHttp's `ConnectionPool` and the threads behind `Dispatchers.IO` pool expensive resources. Image loaders pool bitmaps to reduce allocation of large buffers.

For my own objects, I pool only when a profiler shows allocation churn on a hot path (per frame in `onDraw`, per touch event, per item in a tight loop) or when objects are expensive to create. Modern ART's generational concurrent GC makes small short-lived allocations cheap, and pools bring their own bugs: using an object after releasing it, forgetting to release it, and thread-safety issues (`Pools.SimplePool` is not synchronised; `SynchronizedPool` is).

### Q14. How do creational patterns relate to dependency injection?

DI generalises them. Each pattern answers "who calls the constructor", and DI answers it once for the whole app: a composition root creates objects and passes them in.

Singletons become **scoped bindings** (`@Singleton` in Hilt, `single` in Koin): still one instance, but the class has a normal constructor and the scope belongs to the graph. Factory methods become **providers** (`@Provides`, `Provider<T>`) and **assisted factories** for objects that need runtime arguments. Abstract factories often become **flavour-specific modules** that bind a family of interfaces. Builders like `Retrofit.Builder` remain, but are called once inside a provider at the composition root rather than throughout features.

The framework factories (`ViewModelProvider.Factory`, `FragmentFactory`, `WorkerFactory`) are the bridges that let a DI graph construct objects the system creates.

### Q15. How would you create an expensive dependency, such as a database or an encrypted store, without hurting startup?

First, make creation **lazy**: inject `Lazy<AppDatabase>` or `Provider<T>` (Dagger and Hilt), use a lazy `single` in Koin, or `by lazy` at the composition root, so nothing is built until a screen needs it. Room itself does not open the database file until the first query, so building the `RoomDatabase` object is cheaper than opening it.

Second, keep the work **off the main thread**: first access usually happens inside a suspend repository function on `Dispatchers.IO`, so the open happens there. For things that must be ready early (remote config, a crypto key), start initialisation in the background from `Application.onCreate` or App Startup and expose readiness as a `Deferred` or `StateFlow` that consumers await.

Third, **measure**: a Macrobenchmark cold-start test and a Perfetto trace show whether DI graph creation or a specific provider is on the critical path. The fix is often moving one eager singleton (an SDK initialised in `Application.onCreate`) to lazy or background creation.

> [!SENIOR]
> Senior answers connect creation to startup metrics: which objects are created before the first frame, which are required for it, and a rule in code review that `Application.onCreate` only initialises what the first frame needs.

### Q16. How does the system create an Activity, and can you use constructor injection there?

The system process asks the app process to launch an Activity, and `ActivityThread` asks the `Instrumentation` to instantiate the class by name using reflection on the no-argument constructor. So by default there is no constructor injection.

Since API 28 an app can declare an `AppComponentFactory` in the manifest, which intercepts instantiation of the `Application`, Activities, Services, Receivers and Providers, so constructor injection is technically possible. In practice most apps support lower API levels and use field injection instead: Hilt's `@AndroidEntryPoint` (its Gradle plugin rewrites the superclass so injection happens in `onCreate`), or Koin's `by inject()`. The Activity then stays a thin shell that obtains a ViewModel and renders it, so field injection is limited to a few framework classes.

### Q17. Design object creation for one codebase that ships several branded apps.

I separate **what varies** (brand assets, colours, copy, API environment, enabled features, sometimes analytics keys) from what does not (features, domain, data).

Build-time: one product flavour per brand in a `brand` dimension, possibly combined with an `environment` dimension. Each flavour sets its own `applicationId` and has a source set with resources (logo, strings, Firebase config) and a small Kotlin file that binds the brand's implementations.

Runtime structure: a `BrandKit` abstract factory providing the theme family (colours, typography, shapes, logo composable, illustrations), injected at the root and provided to Compose through a `CompositionLocal`; a `BrandConfig` data class (API base URL, support email, feature flags) bound per flavour. Feature code depends only on these interfaces.

I keep the number of flavour-specific Kotlin files tiny (ideally one DI module per brand) so a new brand is mostly resources plus one module, add screenshot tests per brand for key screens, and use convention plugins so each brand's Gradle configuration is generated rather than copied.

### Q18. A class in your codebase has a constructor with twelve parameters. How do you approach it?

Twelve parameters is a signal, not automatically a problem, so I first look at **what kind** of parameters they are.

If most are **dependencies** (repositories, trackers, dispatchers), the class probably has too many responsibilities. I group related collaborators behind a cohesive abstraction (a `CheckoutDependencies` is a smell; a `PriceCalculator` that encapsulates three of them is a real fix) or split the class by responsibility.

If they are **configuration values**, I group them into a data class with defaults (`CacheConfig(maxEntries, ttl, diskSizeBytes)`), which gives named arguments and one object to pass around and test.

If the type is constructed from **Java** or published as an SDK, a builder may be the right tool.

What I avoid is hiding the problem: a builder or a service locator around a class with twelve dependencies makes the call site shorter without making the class simpler.

## Problem solving

### Problem 1: Make a hard-wired session singleton safe and testable

```kotlin
object SessionManager {
    lateinit var context: Context
    var token: String? = null
    private val prefs by lazy { context.getSharedPreferences("session", Context.MODE_PRIVATE) }

    fun init(ctx: Context) { context = ctx; token = prefs.getString("token", null) }
    fun login(t: String) { token = t; prefs.edit().putString("token", t).apply() }
    fun logout() { token = null; prefs.edit().clear().apply() }
}
```

It is called from 40 places, initialised in `MainActivity.onCreate`, and crashes occasionally with `UninitializedPropertyAccessException`. List the problems and redesign it.

#### Solution

Problems:

1. `init` is called from an Activity, so any code path that runs before it (a `BroadcastReceiver`, a `Worker`, a push service, a restored process starting from another Activity) crashes on `lateinit`.
2. It may store the Activity `Context`, leaking the Activity for the life of the process.
3. `token` is a plain `var` read and written from several threads with no visibility guarantees.
4. Plain SharedPreferences with `apply()` is fire-and-forget, and the token is stored unencrypted.
5. It cannot be replaced in tests, and its state leaks across tests.
6. No observable state: screens poll `token` instead of reacting to login and logout.

Redesign: a normal class with an interface, constructed at the composition root with the Application context, backed by DataStore and exposing a `StateFlow`.

```kotlin
interface SessionRepository {
    val session: StateFlow<Session>
    suspend fun login(token: String)
    suspend fun logout()
}

sealed interface Session {
    data object Unknown : Session          // not loaded yet
    data object LoggedOut : Session
    data class LoggedIn(val token: String) : Session
}

class DataStoreSessionRepository(
    private val dataStore: DataStore<Preferences>,
    appScope: CoroutineScope,              // application-lifetime scope from DI
) : SessionRepository {

    override val session: StateFlow<Session> = dataStore.data
        .map { prefs -> prefs[TOKEN]?.let { Session.LoggedIn(it) } ?: Session.LoggedOut }
        .stateIn(appScope, SharingStarted.Eagerly, Session.Unknown)

    override suspend fun login(token: String) { dataStore.edit { it[TOKEN] = token } }
    override suspend fun logout() { dataStore.edit { it.remove(TOKEN) } }

    private companion object { val TOKEN = stringPreferencesKey("token") }
}

@Module
@InstallIn(SingletonComponent::class)
object SessionModule {
    @Provides @Singleton
    fun dataStore(@ApplicationContext context: Context): DataStore<Preferences> =
        PreferenceDataStoreFactory.create(
            // Imports the old "session" preferences once, so the update does not sign everyone out.
            migrations = listOf(SharedPreferencesMigration(context, "session")),
        ) { context.preferencesDataStoreFile("session") }

    @Provides @Singleton
    fun session(store: DataStore<Preferences>, @ApplicationScope scope: CoroutineScope): SessionRepository =
        DataStoreSessionRepository(store, scope)
}
```

Migration: make the old `SessionManager` delegate to the new repository (bridging until call sites move), then migrate the 40 call sites feature by feature. In production, also handle an `IOException` from `dataStore.data` (retry or `catch`) and set a `ReplaceFileCorruptionHandler`, because an uncaught read error in the application scope crashes the app. The `Unknown` state lets the splash screen wait for the first read instead of guessing. For a real auth token, encrypt it (a key in the Android Keystore used to encrypt the DataStore value) because DataStore alone is not encrypted. Tests use a `FakeSessionRepository` backed by a `MutableStateFlow`.

### Problem 2: A notification factory for several channels

The app posts four kinds of notifications (order updates, chat messages, promotions, download progress). Code to build them is duplicated across a `FirebaseMessagingService`, two Workers and a foreground service, with inconsistent channels and icons. Design a creation layer.

#### Solution

Use a **factory** that owns channel setup and maps a typed model to a `Notification`, with the builder confined inside it.

```kotlin
sealed interface AppNotification {
    val id: Int
    data class OrderUpdate(val orderId: String, val status: String) : AppNotification {
        override val id = orderId.hashCode()
    }
    data class ChatMessage(val threadId: String, val sender: String, val text: String) : AppNotification {
        override val id = threadId.hashCode()
    }
    data class Promotion(val campaignId: String, val title: String, val body: String) : AppNotification {
        override val id = campaignId.hashCode()
    }
    data class Download(val fileName: String, val progress: Int) : AppNotification {
        override val id = DOWNLOAD_ID
    }
    companion object { const val DOWNLOAD_ID = 1001 }
}

enum class Channel(val id: String, @StringRes val nameRes: Int, val importance: Int) {
    ORDERS("orders", R.string.channel_orders, NotificationManagerCompat.IMPORTANCE_DEFAULT),
    CHAT("chat", R.string.channel_chat, NotificationManagerCompat.IMPORTANCE_HIGH),
    PROMOTIONS("promotions", R.string.channel_promotions, NotificationManagerCompat.IMPORTANCE_LOW),
    DOWNLOADS("downloads", R.string.channel_downloads, NotificationManagerCompat.IMPORTANCE_LOW),
}

class NotificationFactory(
    private val context: Context,                // Application context
    private val intents: DeepLinkIntents,        // builds PendingIntents for destinations
) {
    fun ensureChannels() {
        val manager = NotificationManagerCompat.from(context)
        manager.createNotificationChannelsCompat(
            Channel.entries.map {
                NotificationChannelCompat.Builder(it.id, it.importance)
                    .setName(context.getString(it.nameRes))
                    .build()
            }
        )
    }

    fun create(notification: AppNotification): Notification = when (notification) {
        is AppNotification.OrderUpdate -> base(Channel.ORDERS)
            .setSmallIcon(R.drawable.ic_truck)
            .setContentTitle(context.getString(R.string.order_update_title))
            .setContentText(notification.status)
            .setContentIntent(intents.order(notification.orderId))
            .setAutoCancel(true)
            .build()

        is AppNotification.ChatMessage -> base(Channel.CHAT)
            .setSmallIcon(R.drawable.ic_chat)
            .setStyle(
                NotificationCompat.MessagingStyle(Person.Builder().setName("Me").build())
                    .addMessage(notification.text, System.currentTimeMillis(),
                        Person.Builder().setName(notification.sender).build())
            )
            .setContentIntent(intents.chat(notification.threadId))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .build()

        is AppNotification.Promotion -> base(Channel.PROMOTIONS)
            .setSmallIcon(R.drawable.ic_offer)
            .setContentTitle(notification.title)
            .setContentText(notification.body)
            .setContentIntent(intents.campaign(notification.campaignId))
            .setAutoCancel(true)
            .build()

        is AppNotification.Download -> base(Channel.DOWNLOADS)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(notification.fileName)
            .setProgress(100, notification.progress, false)
            .setOngoing(notification.progress < 100)
            .setOnlyAlertOnce(true)               // do not buzz on every progress update
            .build()
    }

    private fun base(channel: Channel) = NotificationCompat.Builder(context, channel.id)
        .setColor(ContextCompat.getColor(context, R.color.brand_primary))
}
```

Callers (`FirebaseMessagingService`, Workers, the foreground service) map their payload to an `AppNotification` and call `factory.create(...)`, then post it after checking the `POST_NOTIFICATIONS` permission on API 33+. Use `notify(tag, id, ...)` with the channel id as the tag, so equal hash codes of two different types cannot replace each other. The sealed model makes the `when` exhaustive, so a new notification type cannot be forgotten, and the factory is unit-testable with Robolectric by asserting on the built `Notification`'s extras.

Trade-off: a sealed `when` means adding a type edits the factory (closed hierarchy, compiler-checked). If teams added notification types independently from separate modules, I would switch to an open `NotificationRenderer` interface registered per type in a DI multibinding.

### Problem 3: Choose between `by lazy`, `object`, and a DI scope

For each of these, say how you would create it and why: (a) a `Json` instance with app-wide settings; (b) a `Regex` used to validate postcodes in a form; (c) the Room database; (d) a per-screen `PagingSource`; (e) a `SimpleDateFormat` used from several threads.

#### Solution

| Object | Creation | Reason |
| --- | --- | --- |
| `Json { ignoreUnknownKeys = true }` | DI singleton (`@Singleton @Provides`) or a top-level `val` | Immutable and thread-safe; configuration is an app-wide decision; injection lets tests use strict settings |
| Postcode `Regex` | `private val` in a companion object or top-level, or `by lazy` | Compiling the pattern costs something, the object is immutable and thread-safe, and it is an implementation detail of the validator, so no DI needed |
| Room database | DI singleton built with the Application context | One instance per process is required (multiple instances on one file risk inconsistent invalidation); must be replaceable with an in-memory database in tests |
| `PagingSource` | New instance per generation via a factory lambda (`Pager(config) { dao.pagingSource() }`) | Paging invalidates and asks for a **new** `PagingSource` after every data change; reusing one throws |
| `SimpleDateFormat` | Do not share. Use `java.time.format.DateTimeFormatter` (immutable and thread-safe; available via desugaring on older APIs) as a constant | `SimpleDateFormat` is mutable and not thread-safe; sharing it corrupts output under concurrency. If stuck with it, use `ThreadLocal` |

The general rule this shows: **immutable and thread-safe** objects can be shared freely (constants or singletons); **mutable** shared objects need a defined owner and synchronisation; **objects with a lifecycle** (database, paging source) are created by whoever owns that lifecycle; and anything tests need to replace goes through the DI graph.

## Recap

- A Kotlin `object` is created lazily and safely by JVM class initialisation; its state is not thread-safe, and it cannot take constructor parameters.
- `by lazy` defaults to `SYNCHRONIZED` double-checked locking; hand-written double-checked locking needs `@Volatile`.
- Android singletons are per process: lost on process death, duplicated in multi-process apps, shared across unit tests.
- Prefer scoped DI bindings over hand-written singletons; migrate with an interface, a default argument and a lint rule.
- Factory methods let the framework control lifecycle while you control construction: `onCreateViewHolder`, `ViewModelProvider.Factory` with `CreationExtras`, `FragmentFactory` (set before `super.onCreate`), `WorkerFactory`.
- Abstract factories produce consistent families: GMS versus non-GMS services per flavour, or a brand theme kit in Compose.
- Builders exist mostly for Java; in Kotlin use data classes with defaults, and keep builders for Java callers, cross-field validation, step-by-step assembly, published APIs and DSLs.
- `copy()` is a shallow prototype; keep state deeply immutable. `OkHttpClient.newBuilder()` shares pools and threads, so create one base client.
- Pool only proven hot paths or expensive resources; the framework already pools `Message`, `MotionEvent`, views and connections.
