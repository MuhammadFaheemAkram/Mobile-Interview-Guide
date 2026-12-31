---
title: Navigation in Compose
summary: Navigation Compose with type-safe routes (NavHost, back stack, arguments, nested graphs, deep links, ViewModel scoping), Navigation 3 where you own the back stack (NavDisplay, entries, decorators, scenes), predictive back, and how to choose between them.
level: advanced
tags: [android, kotlin, compose, navigation, navigation3, type-safe-routes, deep-links, predictive-back, viewmodel]
checked: 2026-12-23
---

## Overview

Navigation is where UI architecture meets the Android platform: process death, configuration changes, deep links, the system back gesture, tablets showing two screens at once, and feature modules that must not know about each other. Interviewers use it to see whether you can reason about state that outlives a screen and about who owns that state.

In 2026 there are two Jetpack answers, and you should know both:

- **Navigation Compose** (the `androidx.navigation` library, often called Nav2). A `NavController` owns the back stack; you declare a graph in a `NavHost`; since 2.8 routes are type-safe Kotlin classes serialised with kotlinx.serialization. It is in most production Compose apps. The current stable line is 2.10, and the release page now describes the library as being in maintenance mode, receiving only critical fixes.
- **Navigation 3** (`androidx.navigation3`), stable since November 2025, with 1.2 the current stable line. **You own the back stack**: it is a list of keys in snapshot state, and `NavDisplay` renders it. Entries, decorators and scenes replace graphs and destinations, and multi-pane adaptive layouts are first-class.

A senior answer explains the mechanism of each, the state each one keeps across process death, how ViewModels are scoped, how back and predictive back work, and why you would choose one over the other for a new app or an existing one.

## How it works under the hood

### Navigation Compose: the moving parts

| Piece | Role |
| --- | --- |
| `NavController` | Owns the back stack, performs navigate and pop operations, saves and restores state |
| `NavGraph` | The set of destinations and nested graphs, each identified by a route |
| `NavHost` | Composable that builds the graph and displays the current destination with transitions |
| `NavBackStackEntry` | One destination instance on the stack; a `LifecycleOwner`, `ViewModelStoreOwner` and `SavedStateRegistryOwner` |
| `Navigator` | Knows how to show a destination type: `ComposeNavigator` for screens, `DialogNavigator` for dialogs |

`rememberNavController()` creates a controller whose state is saved with `rememberSaveable`. The current entry is exposed as a flow (`currentBackStackEntryFlow`), and `currentBackStackEntryAsState()` turns it into Compose state for things like highlighting the selected bottom bar item.

Each `NavBackStackEntry` has its own lifecycle. The top entry is `RESUMED`, entries below it are `CREATED` (an entry visible behind a dialog destination is `STARTED`), and an entry that is popped goes to `DESTROYED` once its exit transition finishes, which is when its `ViewModelStore` is cleared. During a transition both the entering and exiting entries are composed and neither is `RESUMED`; the entering one becomes `RESUMED` when the animation ends.

```mermaid
flowchart TD
  NC["NavController: back stack of NavBackStackEntry"] --> E1["Entry: Home, lifecycle CREATED"]
  NC --> E2["Entry: Profile id=42, lifecycle RESUMED"]
  E2 --> VS["ViewModelStore of this entry"]
  E2 --> SSH["SavedStateHandle with route arguments"]
  NH["NavHost"] -->|"observes"| NC
  NH -->|"composes top entry with transitions"| UI["Profile screen"]
  UI -->|"viewModel or hiltViewModel"| VS
```

### Type-safe routes

Before Navigation 2.8, routes were strings (`"profile/{userId}"`) and arguments were declared with `navArgument` and read from a `Bundle` by name, which was easy to get wrong. Since 2.8 a route is a `@Serializable` class or object:

```kotlin
@Serializable object Home
@Serializable data class Profile(val userId: String, val tab: String? = null)
```

Under the hood the library still uses route strings and `Bundle` arguments, but generates both from the class's serializer descriptor:

- The destination's route pattern is built from the class's serial name and properties: properties without a default become **path** arguments; properties with a default, and lists or arrays, become **query** arguments. Nullability alone does not make an argument optional: `val tab: String?` without `= null` is a path argument. `Profile` becomes a pattern like `com.example.Profile/{userId}?tab={tab}`.
- `navController.navigate(Profile("42"))` encodes the instance into a concrete route, matches it against the graph, and puts each property in the entry's arguments `Bundle`.
- `entry.toRoute<Profile>()` or `savedStateHandle.toRoute<Profile>()` decodes the arguments back into an instance.

Supported property types are the ones `NavType` supports out of the box (primitives, `String`, enums, their arrays and lists). For a custom type you pass a `typeMap` with a `NavType` that converts to and from a string, but the better answer is usually not to pass complex objects at all: pass an ID and load the object from the single source of truth. Arguments live in a `Bundle` that is saved across process death, so they must stay small. Since 2.9 value classes are supported as routes or arguments, and there are non-reified `KClass` overloads (`composable(Profile::class) { }`) for cases where reified generics are awkward.

### Back stack operations

`navigate(route) { ... }` takes `NavOptions`:

| Option | Effect |
| --- | --- |
| `popUpTo(route) { inclusive = true }` | Pop entries above `route` (and `route` itself if inclusive) before navigating |
| `launchSingleTop = true` | If the destination is already on top, do not add a second copy |
| `popUpTo(...) { saveState = true }` | Save the state of the popped entries (ViewModels, saved state) under the popped route |
| `restoreState = true` | If there is saved state for the destination, restore that back stack instead of creating a new entry |

`saveState` and `restoreState` together implement **multiple back stacks**, the bottom navigation pattern where each tab keeps its own history.

### Nested graphs and ViewModel scoping

`navigation<AuthGraph>(startDestination = Login) { ... }` groups destinations under a graph route. Nested graphs give you three things: encapsulation (a feature exposes one graph), shared back stack operations (`popUpTo<AuthGraph> { inclusive = true }` removes the whole flow), and a **shared ViewModel scope**: the graph itself has a back stack entry for as long as any of its destinations is on the stack, so a ViewModel obtained with that entry as owner is shared across the flow (for example a sign-up wizard).

Default scoping rules:

- `viewModel()` or `hiltViewModel()` inside a destination is scoped to **that destination's entry**. It survives configuration changes and navigating forward, and is cleared when the entry is popped.
- A ViewModel scoped to a **graph entry** is shared by destinations in that graph and cleared when the graph is popped.
- A ViewModel scoped to the activity lives as long as the activity and is shared by everything; use it only for truly app-wide UI state.

### Deep links

A destination declares deep links: `composable<Profile>(deepLinks = listOf(navDeepLink<Profile>(basePath = "https://example.com/profile")))`. The arguments of `Profile` are appended to the base path using the same path and query rules as the route. The activity needs a matching intent filter in the manifest, and verified App Links need the Digital Asset Links file (the intents and deep links topic covers that side).

When the `NavHost` is created with an intent containing a matching URI, the result depends on `FLAG_ACTIVITY_NEW_TASK`. With the flag (browsers normally set it), the controller makes sure the app runs in its own fresh task and builds a **synthetic back stack**: the start destinations of the graphs that lead to the target, then the target. So back from a deep-linked profile goes to the start destination, not out of the app. Without the flag, the activity sits in the calling app's task, only the target is shown, and back returns to the caller. Since Navigation 2.10, `handleDeepLink` handles only deep links the graph recognises and ignores the rest, which is a behaviour change if you relied on it for anything else.

### Navigation 3: you own the back stack

Navigation 3 starts from a different premise. Compose is state-driven, so the back stack should just be **state**: an observable (snapshot) list of keys that your code reads and writes. There is no controller with hidden state and no graph to declare.

| Concept | What it is |
| --- | --- |
| Key (`NavKey`) | Your type that identifies a destination and carries its arguments, usually a `@Serializable` data class or object |
| Back stack | A list of keys you own, for example from `rememberNavBackStack(Home)` |
| `NavEntry` | A key plus its content and metadata, produced by an entry provider |
| `entryProvider { entry<Key> { } }` | A DSL that maps keys to entries |
| `NavDisplay` | Observes the back stack, resolves entries, asks scene strategies how to show them, animates changes, and handles back |
| `NavEntryDecorator` | Wraps every entry to add behaviour: saveable state, a `ViewModelStore`, results |
| `Scene` and `SceneStrategy` | Decide how many entries are shown and how they are arranged: single pane, list-detail, dialog |

Navigation is plain list manipulation: `backStack.add(MailThread(id))` to go forward, `backStack.removeLastOrNull()` to go back, `backStack.removeIf { it is Detail }` to replace a detail pane, or build a whole stack for a deep link. Because it is snapshot state, `NavDisplay` recomposes when it changes.

```mermaid
flowchart LR
  BS["Back stack you own: Inbox, MailThread 7"] --> ND["NavDisplay"]
  EP["entryProvider: key to NavEntry"] --> ND
  DEC["Decorators: saveable state, ViewModelStore, results"] --> ND
  SS["Scene strategies: list-detail, dialog, single pane"] --> ND
  ND --> SC["Current Scene: one or more entries arranged"]
  SC --> UI["Rendered panes with transitions and predictive back"]
```

What survives what:

- `rememberNavBackStack(...)` saves the back stack across configuration changes **and process death**. That is why keys must implement the `NavKey` marker interface and be `@Serializable`.
- `rememberSaveableStateHolderNavEntryDecorator()` gives each entry its own slot in a `SaveableStateHolder`, so `rememberSaveable` state in a screen survives when another screen is pushed on top, and is discarded when the entry is popped.
- `rememberViewModelStoreNavEntryDecorator()` (from `androidx.lifecycle:lifecycle-viewmodel-navigation3`) gives each entry its own `ViewModelStore`, so `viewModel()` inside an entry is created when the key is added and cleared when it is removed.
- If you store the back stack somewhere else (a ViewModel, a navigator class), persisting it across process death is your job, again by serialising the keys.

### Scenes: adaptive layouts as a navigation concern

In Nav2, a list-detail layout on a tablet usually means one destination that internally shows two panes, with its own logic for back. In Nav3 it is a **scene**: a scene strategy looks at the entries on the back stack and their metadata and decides to show, say, the list entry and the detail entry side by side when the window is wide enough. A `Scene` declares its `entries` and its `previousEntries`, which tells `NavDisplay` what back leads to, so predictive back animates to the right state even when the previous state is a different layout.

The Material 3 adaptive library provides `ListDetailSceneStrategy` in `androidx.compose.material3.adaptive:adaptive-navigation3`. You mark entries with `ListDetailSceneStrategy.listPane()`, `detailPane()` or `extraPane()` metadata, and pass `rememberListDetailSceneStrategy()` in `NavDisplay`'s `sceneStrategies`. On a phone the same back stack shows one pane at a time; on a tablet it shows two. If no strategy returns a scene, `NavDisplay` falls back to a single-pane strategy. `DialogSceneStrategy` shows entries marked as dialogs over the previous scene.

### Back handling and predictive back

Since Android 13 the system can show a **predictive back** preview: as the user drags, the app animates towards the destination back would lead to, and commits or cancels when the finger lifts. For apps that target Android 16 (API 36) and run on Android 16 or later, predictive back system animations are on by default, `onBackPressed` is no longer called and `KEYCODE_BACK` is no longer dispatched. Apps that still intercept back the old way must migrate to the back callback APIs or temporarily opt out with `android:enableOnBackInvokedCallback="false"`. Since Google Play requires target API 36 for new apps and updates, this is now a migration every app has done or is doing.

In Compose:

- `BackHandler(enabled) { }` intercepts back without progress.
- `PredictiveBackHandler(enabled) { progress: Flow<BackEventCompat> -> }` receives gesture progress and treats cancellation as an exception in the flow.
- `NavigationBackHandler(state, isBackEnabled, onBackCancelled, onBackCompleted)` from the newer `androidx.navigationevent` library, with `rememberNavigationEventState`, is the multiplatform successor that both navigation libraries build on.
- Navigation Compose's `NavHost` supports predictive back for its pop transition, and 2.10 added dedicated `predictivePopEnterTransition` and `predictivePopExitTransition` parameters.
- Navigation 3's `NavDisplay` handles predictive back itself, using each scene's `previousEntries` to compute the target, with a separate transition spec for predictive pops. Navigation 3 1.2 improved this so that gestures that start during a forward animation also animate correctly.

### Choosing between them

| Question | Navigation Compose (Nav2) | Navigation 3 |
| --- | --- | --- |
| Who owns the back stack | `NavController` | You (a list of keys) |
| Defining destinations | Graph in `NavHost` | Entry provider mapping keys to content |
| Arguments | Route class encoded into a `Bundle` | Properties of the key object |
| Multiple back stacks | `saveState` and `restoreState` options | Model them yourself, one list per tab |
| Deep links | Declared per destination, synthetic back stack built for you | You decide the back stack; since 1.2 `DeepLinkMatcher` helps turn a URI into a key |
| Multi-pane layouts | Inside a destination | Scenes and scene strategies |
| Fragment and View interop | Mature (Fragments, Views, Compose) | Compose only |
| Status in 2026 | 2.10, maintenance mode | 1.2 stable, active development |

For a **new Compose-only app**, Navigation 3 is the default choice: it fits state-driven UI, makes adaptive layouts and testing simple (a back stack is a list), and is where new features land. For an **existing app on Nav2**, there is no emergency: it is stable and supported for critical fixes. Migrate when you need something Nav3 does better, such as scenes for large screens, or when a feature rewrite gives you a natural boundary. Apps that still mix Fragments and Compose keep Nav2 until the Fragments are gone.

## Code examples

### Navigation Compose with type-safe routes

```kotlin
import androidx.compose.runtime.Composable
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.dialog
import androidx.navigation.compose.navigation
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navDeepLink
import androidx.navigation.toRoute
import kotlinx.serialization.Serializable

// Routes: one type per destination, arguments as properties.
@Serializable object Home
@Serializable data class Profile(val userId: String, val tab: String? = null) // userId: path, tab: query
@Serializable object Settings
@Serializable data class ConfirmLogout(val reason: String)

// Graph routes for nested flows.
@Serializable object AuthGraph
@Serializable object Login
@Serializable object Register

@Composable
fun AppNavHost(navController: NavHostController = rememberNavController()) {
    NavHost(navController = navController, startDestination = Home) {

        composable<Home> {
            HomeScreen(
                onOpenProfile = { id -> navController.navigate(Profile(userId = id)) },
                onOpenSettings = { navController.navigate(Settings) { launchSingleTop = true } },
            )
        }

        composable<Profile>(
            // https://example.com/profile/42?tab=posts opens this destination.
            deepLinks = listOf(navDeepLink<Profile>(basePath = "https://example.com/profile")),
        ) { entry ->
            val route: Profile = entry.toRoute()
            ProfileScreen(userId = route.userId, initialTab = route.tab)
        }

        composable<Settings> {
            SettingsScreen(onLogout = { navController.navigate(ConfirmLogout(reason = "user")) })
        }

        // A dialog destination: shown over the previous screen, popped on dismiss.
        dialog<ConfirmLogout> {
            ConfirmLogoutDialog(
                onConfirm = {
                    // Clear everything and start the auth flow.
                    navController.navigate(AuthGraph) {
                        popUpTo(Home) { inclusive = true }
                    }
                },
                onDismiss = { navController.popBackStack() },
            )
        }

        // Nested graph: a self-contained flow with its own start destination.
        navigation<AuthGraph>(startDestination = Login) {
            composable<Login> {
                LoginScreen(
                    onRegister = { navController.navigate(Register) },
                    onLoggedIn = {
                        navController.navigate(Home) {
                            popUpTo(AuthGraph) { inclusive = true } // auth flow leaves no history
                        }
                    },
                )
            }
            composable<Register> { RegisterScreen(onDone = { navController.popBackStack() }) }
        }
    }
}
```

Screens receive lambdas, not the `NavController`. That keeps them previewable and testable, and keeps navigation decisions in one place.

### Reading arguments in the ViewModel

```kotlin
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.toRoute
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn

@HiltViewModel
class ProfileViewModel @Inject constructor(
    savedStateHandle: SavedStateHandle,
    userRepository: UserRepository,
) : ViewModel() {

    // The entry's arguments are in its SavedStateHandle; toRoute decodes them.
    private val route: Profile = savedStateHandle.toRoute()

    val uiState: StateFlow<ProfileUiState> = userRepository
        .observeUser(route.userId) // load by ID from the source of truth
        .map { user -> ProfileUiState.Loaded(user, selectedTab = route.tab ?: "posts") }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ProfileUiState.Loading)
}
```

In unit tests, build the handle with the route: `SavedStateHandle(route = Profile("42"))` from `navigation-testing`, so tests do not depend on argument key names. Encoding and decoding go through a `Bundle`, so local tests need Robolectric.

### Bottom navigation with independent back stacks

```kotlin
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.compose.currentBackStackEntryAsState
import kotlin.reflect.KClass
import kotlinx.serialization.Serializable

@Serializable object FeedGraph
@Serializable object SearchGraph
@Serializable object AccountGraph

enum class TopLevel(val route: Any, val routeClass: KClass<*>, val label: String, val icon: ImageVector) {
    Feed(FeedGraph, FeedGraph::class, "Feed", AppIcons.Feed),
    Search(SearchGraph, SearchGraph::class, "Search", AppIcons.Search),
    Account(AccountGraph, AccountGraph::class, "Account", AppIcons.Account),
}

@Composable
fun AppBottomBar(navController: NavHostController) {
    val backStackEntry by navController.currentBackStackEntryAsState()
    val destination = backStackEntry?.destination

    NavigationBar {
        TopLevel.entries.forEach { tab ->
            // Selected if the current destination is anywhere inside the tab's graph.
            val selected = destination?.hierarchy?.any { it.hasRoute(tab.routeClass) } == true
            NavigationBarItem(
                selected = selected,
                icon = { Icon(tab.icon, contentDescription = null) },
                label = { Text(tab.label) },
                onClick = {
                    navController.navigate(tab.route) {
                        // Pop to the graph's start, saving the popped tab's stack and state.
                        popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                        // Do not stack copies when reselecting the same tab.
                        launchSingleTop = true
                        // Bring back the saved stack of the tab we are switching to.
                        restoreState = true
                    }
                },
            )
        }
    }
}
```

Each tab is a nested graph. Switching tabs saves the current tab's entries, including their ViewModels and saved state, and restores the target tab's entries as the user left them.

### A ViewModel shared across a nested graph

```kotlin
import androidx.compose.runtime.remember
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import androidx.navigation.compose.navigation
import kotlinx.serialization.Serializable

@Serializable object CheckoutGraph
@Serializable object CheckoutAddress
@Serializable object CheckoutPayment
@Serializable object CheckoutReview
@Serializable object OrderConfirmed

fun NavGraphBuilder.checkoutGraph(navController: NavHostController) {
    navigation<CheckoutGraph>(startDestination = CheckoutAddress) {
        composable<CheckoutAddress> { entry ->
            // The graph's entry lives while any checkout step is on the back stack.
            val graphEntry = remember(entry) { navController.getBackStackEntry<CheckoutGraph>() }
            val checkout: CheckoutViewModel = hiltViewModel(graphEntry)
            AddressStep(checkout, onNext = { navController.navigate(CheckoutPayment) })
        }
        composable<CheckoutPayment> { entry ->
            val graphEntry = remember(entry) { navController.getBackStackEntry<CheckoutGraph>() }
            val checkout: CheckoutViewModel = hiltViewModel(graphEntry)
            PaymentStep(checkout, onNext = { navController.navigate(CheckoutReview) })
        }
        composable<CheckoutReview> { entry ->
            val graphEntry = remember(entry) { navController.getBackStackEntry<CheckoutGraph>() }
            val checkout: CheckoutViewModel = hiltViewModel(graphEntry)
            ReviewStep(checkout, onPlaced = {
                navController.navigate(OrderConfirmed) {
                    popUpTo(CheckoutGraph) { inclusive = true } // clears the flow and its ViewModel
                }
            })
        }
    }
}
```

`remember(entry)` avoids calling `getBackStackEntry` on every recomposition and keeps the lookup tied to this destination's entry. Exposing the graph as a `NavGraphBuilder` extension is also how feature modules contribute graphs without the app module knowing their screens.

### Returning a result to the previous screen

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController

private const val PICKED_COLOUR = "picked_colour"

// In the picker destination: write to the previous entry's SavedStateHandle, then pop.
fun NavHostController.returnColour(argb: Long) {
    previousBackStackEntry?.savedStateHandle?.set(PICKED_COLOUR, argb)
    popBackStack()
}

// In the editor destination: observe its own SavedStateHandle.
@Composable
fun EditorResultListener(entry: NavBackStackEntry, onColourPicked: (Long) -> Unit) {
    val handle = entry.savedStateHandle
    val picked by handle.getStateFlow<Long?>(PICKED_COLOUR, null).collectAsStateWithLifecycle()
    LaunchedEffect(picked) {
        picked?.let {
            onColourPicked(it)
            handle[PICKED_COLOUR] = null // consume, so it is not re-delivered after rotation
        }
    }
}
```

Because the result lives in a `SavedStateHandle`, it survives configuration changes and process death. Keep results small and serialisable, like arguments.

### Navigation 3: a back stack you own

```kotlin
import androidx.compose.runtime.Composable
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import kotlinx.serialization.Serializable

// Keys: serializable so the back stack survives process death.
@Serializable data object Inbox : NavKey
@Serializable data class MailThread(val threadId: String) : NavKey
@Serializable data class NewMessage(val replyTo: String? = null) : NavKey

@Composable
fun MailApp() {
    // A NavBackStack<NavKey>: an observable mutable list, saved across process death.
    val backStack = rememberNavBackStack(Inbox)

    NavDisplay(
        backStack = backStack,
        onBack = { backStack.removeLastOrNull() },
        entryDecorators = listOf(
            // Per-entry rememberSaveable state; must come first.
            rememberSaveableStateHolderNavEntryDecorator(),
            // Per-entry ViewModelStore: viewModel() inside an entry is scoped to that key.
            rememberViewModelStoreNavEntryDecorator(),
        ),
        entryProvider = entryProvider {
            entry<Inbox> {
                InboxScreen(
                    onOpenThread = { id -> backStack.add(MailThread(id)) },
                    onCompose = { backStack.add(NewMessage()) },
                )
            }
            entry<MailThread> { key ->
                ThreadScreen(
                    threadId = key.threadId,
                    onReply = { backStack.add(NewMessage(replyTo = key.threadId)) },
                    onBack = { backStack.removeLastOrNull() },
                )
            }
            entry<NewMessage> { key ->
                NewMessageScreen(
                    replyTo = key.replyTo,
                    onSent = {
                        // Pop the composer; any list operation is a navigation.
                        backStack.removeLastOrNull()
                    },
                )
            }
        },
    )
}
```

Everything Nav2 does with options is now list code: "single top" is `if (backStack.lastOrNull() != key) backStack.add(key)`, "pop up to" is removing from the end until a condition holds, and a deep link is building a list.

### Navigation 3 with a list-detail scene

```kotlin
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.navigation3.ListDetailSceneStrategy
import androidx.compose.material3.adaptive.navigation3.rememberListDetailSceneStrategy
import androidx.compose.runtime.Composable
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import kotlinx.serialization.Serializable

@Serializable data object ProductList : NavKey
@Serializable data class ProductDetail(val id: String) : NavKey

@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun CatalogueNav() {
    val backStack = rememberNavBackStack(ProductList)
    val listDetail = rememberListDetailSceneStrategy<NavKey>()

    NavDisplay(
        backStack = backStack,
        onBack = { backStack.removeLastOrNull() },
        // On a wide window, a list entry followed by a detail entry renders as two panes.
        sceneStrategies = listOf(listDetail),
        // Add the two entryDecorators from the previous example here as well. Without the
        // ViewModelStore one, every ProductDetail would share the activity's ViewModel.
        entryProvider = entryProvider {
            entry<ProductList>(
                metadata = ListDetailSceneStrategy.listPane(
                    detailPlaceholder = { SelectAProductPlaceholder() },
                ),
            ) {
                ProductListScreen(onOpen = { id -> backStack.showDetail(ProductDetail(id)) })
            }
            entry<ProductDetail>(metadata = ListDetailSceneStrategy.detailPane()) { key ->
                ProductDetailScreen(productId = key.id)
            }
        },
    )
}

// Selecting another product replaces the detail instead of stacking details.
private fun NavBackStack<NavKey>.showDetail(detail: ProductDetail) {
    removeIf { it is ProductDetail }
    add(detail)
}
```

On a phone, the same back stack shows one pane and back goes from detail to list. On a tablet, both panes show and selecting a product updates the right pane. No screen contains any size-class branching.

### Navigation 3 with one back stack per tab

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import kotlinx.serialization.Serializable

@Serializable data object FeedTab : NavKey
@Serializable data object SearchTab : NavKey
@Serializable data object AccountTab : NavKey

private val tabs = listOf(FeedTab, SearchTab, AccountTab)

@Composable
fun TabbedApp(entryProvider: (NavKey) -> NavEntry<NavKey>) {
    // One saved back stack per tab, each starting at the tab's root key.
    val stacks: Map<NavKey, NavBackStack<NavKey>> = tabs.associateWith { rememberNavBackStack(it) }
    var currentTabIndex by rememberSaveable { mutableStateOf(0) }
    val currentTab = tabs[currentTabIndex]

    // Decorate each stack separately so entries in inactive tabs keep their state.
    val decorated = stacks.mapValues { (_, stack) ->
        rememberDecoratedNavEntries(
            backStack = stack,
            entryDecorators = listOf(
                rememberSaveableStateHolderNavEntryDecorator(),
                rememberViewModelStoreNavEntryDecorator(),
            ),
            entryProvider = entryProvider,
        )
    }

    // Back always exits through the first tab: show Feed's entries, then the current tab's.
    val visible = if (currentTab == FeedTab) decorated.getValue(FeedTab)
    else decorated.getValue(FeedTab) + decorated.getValue(currentTab)

    NavDisplay(
        entries = visible,
        onBack = {
            val stack = stacks.getValue(currentTab)
            if (stack.size > 1) stack.removeLastOrNull() // pop within the tab
            else currentTabIndex = 0                     // at a tab root: return to Feed
        },
    )
    // A NavigationBar elsewhere sets currentTabIndex; pushing within a tab adds to stacks[currentTab].
}
```

This follows the shape of the official multiple back stacks recipe: the library does not impose a tab model, so "back from a tab root goes to the home tab" and "reselecting a tab pops to its root" are decisions you write and can test as plain list logic. In production, the stacks and the selected tab move into a small navigator class so screens do not touch lists directly.

## Pitfalls and interview traps

> [!TRAP]
> **"Pass the whole object as a navigation argument."** Arguments are stored in a `Bundle` that is saved with the back stack across process death, so large or complex objects bloat saved state and can hit the transaction size limit. They also become stale copies of data that lives in the repository. Pass the ID and load from the single source of truth.

> [!TRAP]
> **"Give the `NavController` to the ViewModel so it can navigate."** The controller is tied to the composition and the activity; a ViewModel outlives both and would leak or hold a stale controller. The ViewModel exposes state (or a one-off event) and the UI layer, which owns the controller or back stack, performs the navigation.

> [!WARNING]
> Calling `navigate()` from composition (for example, "if logged out, navigate to login" directly in a composable body) runs on every recomposition, including discarded ones, and can push duplicate destinations. Navigate in response to events: in a callback, or in a `LaunchedEffect` keyed by the state that triggers it.

> [!TRAP]
> **"Double tap opens the screen twice, so debounce clicks."** The more robust fix is lifecycle-aware: ignore navigation requests unless the current entry is `RESUMED` (for example with `dropUnlessResumed { }` from `lifecycle-runtime-compose`), and use `launchSingleTop` or a "last key differs" check in Nav3. During a transition, the outgoing entry is no longer resumed, so a second tap is dropped.

> [!WARNING]
> Bottom navigation without `saveState` and `restoreState` resets each tab when the user switches away and back, and without `launchSingleTop` reselecting a tab stacks copies. Both are among the most common navigation bugs in production apps.

> [!TRAP]
> **"`viewModel()` in a destination is scoped to the activity."** In Navigation Compose it is scoped to the destination's `NavBackStackEntry`, and cleared when that entry is popped. In Navigation 3 it is scoped to the activity unless you add `rememberViewModelStoreNavEntryDecorator()`, in which case it is scoped to the entry. Getting this wrong either leaks state between screens or loses it unexpectedly.

> [!WARNING]
> In Navigation 3, keys that are not `@Serializable` (or do not implement `NavKey` with `rememberNavBackStack`) fail when the back stack is saved. If you hold the back stack in your own class instead of `rememberNavBackStack`, nothing saves it across process death unless you do it.

> [!TRAP]
> **"Back is just `popBackStack()`."** With predictive back, back is a gesture with progress that can be cancelled. Apps targeting API 36 no longer receive `onBackPressed` on Android 16 devices. Custom back handling must use `BackHandler`, `PredictiveBackHandler` or `NavigationBackHandler`, and screens should not run irreversible work until back is committed.

## Interview questions

### Q1. What are the main components of Navigation Compose, and how do they fit together?

`NavController` owns the back stack and performs navigation operations. The graph, declared inside `NavHost`, lists destinations by route and can contain nested graphs. `NavHost` observes the controller and composes the top entry with enter and exit transitions. Each destination instance on the stack is a `NavBackStackEntry`, which is a `LifecycleOwner`, a `ViewModelStoreOwner` and a `SavedStateRegistryOwner`, so a screen gets its own lifecycle, ViewModels and saved state. Navigators know how to show destination types: composable screens, dialogs, and in mixed apps Fragments and activities. `rememberNavController()` saves the controller's state with the rest of the UI, so the back stack and its arguments survive configuration changes and process death.

### Q2. How do type-safe routes work under the hood?

A route is a `@Serializable` class or object. When you register `composable<Profile>`, the library uses the kotlinx.serialization descriptor to build a route pattern from the class name and properties: properties without defaults become path segments, properties with defaults (and lists) become query parameters. Navigating with `navigate(Profile("42"))` encodes the instance into a concrete route string and argument `Bundle`, matches it against the graph and pushes an entry. `toRoute<Profile>()` on the entry or its `SavedStateHandle` decodes the arguments back. So it is still strings and bundles underneath, but the compiler now checks names and types, which removes a whole class of "argument key typo" crashes. Custom argument types need a `NavType` in a `typeMap`, which is usually a sign you should pass an ID instead.

### Q3. What should and should not be passed as navigation arguments?

Pass the minimum needed to identify what to show: IDs, a selected tab, a filter enum, a mode flag. Do not pass full domain objects, lists or anything large. Arguments are saved in a `Bundle` with the back stack, so they cost saved-state space and survive process death as frozen copies that can be out of date. The destination's ViewModel should take the ID from `SavedStateHandle` and observe the repository, which is the single source of truth and may also be updated by sync while the screen is open. This also makes deep links trivial, because a URL can carry an ID but not an object.

### Q4. Explain `popUpTo`, `inclusive`, `launchSingleTop`, `saveState` and `restoreState` with real use cases.

`popUpTo(route)` pops entries above the given route before navigating; with `inclusive = true` it pops that route too. Use case: after login, `navigate(Home) { popUpTo(AuthGraph) { inclusive = true } }` so back does not return to the login screens. `launchSingleTop = true` avoids pushing a copy of the destination if it is already on top, for example repeated taps on a settings icon. `saveState = true` on `popUpTo` saves the popped entries' state (ViewModels and saved state) keyed by the destination, and `restoreState = true` restores a saved stack when navigating to it. Together with `popUpTo(startDestination)` they implement bottom navigation where each tab keeps its own history.

### Q5. How do nested graphs help, and how do you share a ViewModel across a flow?

A nested graph groups destinations under a graph route with its own start destination. It gives encapsulation (a feature module exposes one graph through a `NavGraphBuilder` extension), easy flow-level operations (`popUpTo<CheckoutGraph> { inclusive = true }` exits the whole flow), and a scope: while any destination in the graph is on the stack, the graph has a `NavBackStackEntry`. Obtaining the ViewModel with that entry as owner, `hiltViewModel(navController.getBackStackEntry<CheckoutGraph>())` inside `remember(entry)`, gives every step of the flow the same instance, which is cleared when the flow is popped. That is how you build a multi-step form without an activity-scoped ViewModel that would leak state into the next checkout.

### Q6. When is a destination's ViewModel created and cleared in Navigation Compose?

It is created the first time a composable inside that destination asks for it with the entry as owner, which is the default for `viewModel()` and `hiltViewModel()`. It survives configuration changes, because the entry's `ViewModelStore` is held by the controller's ViewModel, which is retained across recreation. It survives navigating forward to other screens, because the entry is still on the stack in the `CREATED` state. It is cleared when the entry is popped and its exit transition has completed and the entry reaches `DESTROYED`. With `saveState`, popped entries keep their ViewModels until restored or discarded. Knowing this explains a common bug: a ViewModel's `init` runs again after the user goes back and returns, because returning created a new entry.

### Q7. How do you return a result from one destination to the previous one?

In Navigation Compose, the common approach is the previous entry's `SavedStateHandle`: the picker writes `previousBackStackEntry?.savedStateHandle?.set(key, value)` and pops; the caller observes its own handle with `getStateFlow(key, null)`, handles the value and clears it so it is not delivered again after rotation. It survives process death because it is saved state. Alternatives are a shared ViewModel scoped to a graph for flows, or a repository when the "result" is really data (the picked address is saved to the user's profile anyway). In Navigation 3, 1.2 added a `ResultEventBus` provided to entries through a decorator, or you pass a callback when creating the entry, since you construct entries yourself.

### Q8. How do deep links work in Navigation Compose?

You declare them per destination, for example `navDeepLink<Profile>(basePath = "https://example.com/profile")`, and the route's properties are mapped to path and query segments. The manifest needs a matching intent filter on the activity, and verified App Links need the domain's Digital Asset Links file. When the activity starts with a matching intent, `NavController` parses it and decodes the arguments. If the intent has `FLAG_ACTIVITY_NEW_TASK`, which browsers normally set, it also builds a synthetic back stack from the start destinations of enclosing graphs down to the target, in a fresh task, so back behaves as if the user had navigated there. Without the flag only the target is shown and back returns to the calling app. For an already-running activity, `onNewIntent` must forward the intent to `navController.handleDeepLink`, which since 2.10 ignores links the graph does not recognise. Two production checks: protected destinations must enforce auth themselves, because a deep link bypasses the login screen; and deep link handling should be tested with `adb shell am start -a android.intent.action.VIEW -d <uri>`.

### Q9. Should a ViewModel trigger navigation? How do you model it?

The ViewModel should decide **that** navigation should happen, and the UI should perform it. The ViewModel never holds a `NavController` or the Nav3 back stack. Two patterns work. First, state: the ViewModel exposes `isLoggedIn` or `orderPlacedId`, and the UI reacts with a `LaunchedEffect(orderPlacedId)` that navigates and then tells the ViewModel the event was consumed. Second, a one-off event stream (a `Channel` received as a flow) collected in the UI while it is at least `STARTED`. The state approach is more robust, because events can be lost if they are emitted while nobody collects. In both cases screens receive navigation lambdas from the nav host, so screens themselves do not know about routes, which keeps them reusable and testable.

### Q10. How do you prevent duplicate navigation from fast taps or repeated events?

Several layers. Make the navigation call lifecycle-aware: `dropUnlessResumed { navController.navigate(Detail(id)) }` from `lifecycle-runtime-compose` ignores clicks when the current entry is not `RESUMED`, and during a transition the outgoing entry is not resumed, so the second tap is dropped. Use `launchSingleTop` for destinations that should never stack. Trigger navigation from events or keyed effects, never from composition. In Navigation 3, guard with `if (backStack.lastOrNull() != key) backStack.add(key)`, since you own the list. For events from a ViewModel, consume them exactly once. Debouncing clicks with a timer is a fallback, not a fix: it hides the race instead of removing it.

### Q11. What is Navigation 3, and how is it different from Navigation Compose?

Navigation 3 is a separate library, stable since November 2025, built for Compose from the start. The key difference is ownership: the back stack is a list of keys that **you** own as snapshot state, instead of hidden state inside a `NavController`. `NavDisplay` observes that list, turns keys into `NavEntry`s with an entry provider, applies decorators (saveable state, ViewModel store, results) and uses scene strategies to decide how many entries to show and how. There is no graph to declare, arguments are just properties of keys, and navigation is list manipulation. That makes complex behaviour such as custom tab stacks, conditional flows and deep link stacks ordinary code you can unit test, and makes adaptive multi-pane layouts a navigation concept through scenes. The trade-off is that things Nav2 gave you, such as the synthetic back stack for a deep link and the tab back stack model, become your responsibility (1.2 added deep link matching helpers, but you still decide what goes on the stack).

### Q12. What are entries, entry providers and decorators in Navigation 3?

An entry is a `NavEntry`: a key, a `contentKey` used for state and animation identity, metadata, and the composable content. The entry provider, usually written with the `entryProvider { entry<Key> { key -> ... } }` DSL, maps each key on the back stack to its entry. Decorators wrap every entry with shared behaviour. `rememberSaveableStateHolderNavEntryDecorator()` gives each entry its own saveable state scope, cleared when the entry is popped, and should be first in the list. `rememberViewModelStoreNavEntryDecorator()` gives each entry a `ViewModelStore`, so ViewModels are scoped to keys. Custom decorators implement `NavEntryDecorator` with a `decorate` function and an `onPop` callback, for example to log screen views or provide a per-entry dependency. Decorators are for behaviour that applies to every entry; a dependency for one screen is passed directly when creating its entry.

### Q13. How do scenes make adaptive layouts easier in Navigation 3?

A `Scene` is a layout of one or more entries, with a `previousEntries` list that says what back leads to. A `SceneStrategy` inspects the entries on the back stack and their metadata and returns a scene if it can build one, or `null` to let the next strategy try; `NavDisplay` falls back to single pane. Material 3 adaptive's `ListDetailSceneStrategy` shows list and detail entries side by side when the window is wide enough and one at a time otherwise, driven by `listPane()`, `detailPane()` and `extraPane()` metadata. The screens contain no size-class logic, back on a tablet behaves correctly because the scene declares its previous entries, and predictive back can animate between different layouts. In Nav2 you would build the same thing inside a single destination with your own back handling.

> [!SENIOR]
> Point out the product consequence: with scenes, "tablet support" stops being a fork of each feature's screens and becomes a navigation configuration. That matters more since Android 17 stopped honouring orientation and resizability restrictions on large screens for apps targeting API 37, so every app now has to look right at tablet widths.

### Q14. How does predictive back work in Compose, and what changed with Android 16?

Predictive back lets the user see where back leads while dragging, then commit or cancel. For apps that target API 36 running on Android 16 or later, the system animations (back to home, cross-activity, cross-task) are on by default, `onBackPressed` is not called and `KEYCODE_BACK` is not dispatched, so old back interception silently stops working; `android:enableOnBackInvokedCallback="false"` is a temporary opt-out. In Compose, `BackHandler` intercepts back without progress, `PredictiveBackHandler` exposes a flow of gesture progress where cancellation arrives as an exception, and the newer `NavigationBackHandler` from `androidx.navigationevent` has explicit `onBackCompleted` and `onBackCancelled` callbacks. Navigation Compose animates its pop transition with the gesture, with dedicated predictive pop transition parameters since 2.10. Navigation 3's `NavDisplay` handles predictive back itself, using scenes' previous entries to compute the target. The rule for screens: do not commit irreversible work on back until the gesture completes.

### Q15. How do you structure navigation in a multi-module app?

Feature modules must not depend on each other, so navigation goes through contracts. Each feature has an API module with its route or key types (small `@Serializable` classes) and an implementation module that provides the screens. With Navigation Compose, each implementation exposes a `NavGraphBuilder.featureGraph(...)` extension taking navigation callbacks, and the app module assembles the `NavHost` and wires callbacks such as `onOpenProfile = { navController.navigate(Profile(it)) }`, so feature A never imports feature B's screens, only B's route type from its API module, or not at all if the app wires it. With Navigation 3 the same idea maps to entry provider contributions: each feature contributes an installer function that registers its `entry<...>` blocks in the entry provider DSL, the installers are collected with a DI multibinding, and the app's `entryProvider` applies them all. Either way, a dependency graph check in CI keeps features from importing each other's implementation modules.

### Q16. How do you test navigation?

In Navigation Compose, `TestNavHostController` from `navigation-testing` with a `ComposeNavigator` lets a Compose UI test set up the real `NavHost`, perform clicks and assert `navController.currentBackStackEntry?.destination?.hasRoute<Profile>()`. ViewModel tests construct `SavedStateHandle(route = Profile("42"))` so they never use argument key strings (locally that needs Robolectric, because a `Bundle` is involved). Because screens receive navigation lambdas, most screen tests just verify that the right lambda was called with the right ID. In Navigation 3, navigation logic is list manipulation, so a navigator class that owns the stacks can be unit tested with plain JUnit: given this back stack, after this action, the list equals that. Deep links deserve an instrumented test per pattern, or at least a unit test of the URI to key parser in Nav3.

### Q17. You are starting a new Compose-only app in 2026. Which navigation library do you choose and why? What about an existing large app on Nav2?

For a new Compose-only app I choose Navigation 3. It matches state-driven UI, it is where Jetpack is adding features, scenes handle tablets and foldables without per-screen branching, and owning the back stack makes flows such as auth gating, onboarding and multi-tab history ordinary, testable code. The cost is writing some things Nav2 gave for free, mainly the back stack behind a deep link and a tab model, which a small navigator class covers. For an existing large app on Nav2 I do not migrate for its own sake: Nav2 is stable and still receives critical fixes. I migrate when there is a concrete benefit, such as an adaptive layout initiative or removing the last Fragments, and I do it per top-level flow behind feature flags rather than in one big switch.

> [!SENIOR]
> The senior part is the migration plan: keep route and key types in feature API modules so they can be shared, put navigation calls behind a small navigator interface in each feature so screens do not change, measure crash-free sessions and back navigation analytics during rollout, and accept a period where both libraries exist in the app.

### Q18. What navigation state survives process death, and how do you verify it?

In Navigation Compose, the controller's saved state includes the back stack, each entry's arguments and saved state, and saved tab stacks, so after process death the user returns to the same screen with the same arguments. ViewModels do not survive, but their `SavedStateHandle` does, so anything the ViewModel needs to rebuild must be in it or in persistent storage. In Navigation 3, `rememberNavBackStack` saves serialisable keys, and the saveable state decorator restores each entry's `rememberSaveable` state; a back stack held elsewhere must be saved by you. I verify it by backgrounding the app, running `adb shell am kill <package>` and returning from recents. "Don't keep activities" is not a substitute: it destroys the activity but keeps the process, so singletons and other in-memory state survive and hide these bugs. Bugs found this way are usually lazy-initialised singletons assumed to be set by an earlier screen, or arguments assumed to be in memory.

### Q19. Design navigation for an app with an auth flow, three bottom tabs, deep links into protected content and a list-detail layout on tablets.

I would use Navigation 3. Keys live in feature API modules. A navigator class holds one back stack per tab and the selected tab, saved with serialisable keys, plus an auth state input. When logged out, the visible back stack is the auth flow; on login, it switches to the tabbed stacks, and a pending deep link target, if any, is pushed onto the relevant tab's stack. Deep links are parsed in one place into a target key and tab, never trusted for authorisation: protected destinations still check the session through their ViewModel. On tablets, the catalogue tab uses `ListDetailSceneStrategy`, so the same back stack renders as two panes. Predictive back is handled by `NavDisplay`, and the navigator's back logic (pop within tab, then return to the home tab, then exit) is unit tested as list operations. If the app were on Nav2 already, I would implement the same rules with nested graphs per tab, `saveState` and `restoreState`, deep links on destinations and an auth check before rendering protected graphs.

## Problem solving

### Problem 1: Tabs that reset

Users report that in an app using Navigation Compose with a bottom bar, switching from Search to Feed and back to Search loses the search results and scroll position, and tapping the Feed tab repeatedly requires several presses of back to leave the app. The bottom bar calls:

```kotlin
onClick = { navController.navigate(tab.route) }
```

Explain both bugs and fix them.

#### Solution

Each click pushes a new entry for the tab on top of the current stack. Navigating to Search again creates a **new** Search entry with a new ViewModel and fresh saved state, so results and scroll position are gone. Repeated taps on Feed stack several Feed entries, so back has to pop each one.

```kotlin
onClick = {
    navController.navigate(tab.route) {
        // Pop back to the graph's start destination, so tabs do not pile up,
        // and save the state of everything popped (ViewModels, rememberSaveable state).
        popUpTo(navController.graph.findStartDestination().id) {
            saveState = true
        }
        // Reselecting the current tab does not push another copy.
        launchSingleTop = true
        // Switching back to a tab restores its saved stack instead of creating a new one.
        restoreState = true
    }
}
```

Two more conditions make it work: each tab should be a nested graph (`navigation<SearchGraph>(startDestination = SearchHome) { ... }`) so the saved state covers the tab's whole sub-stack, and the search results must be in the destination's ViewModel or `rememberSaveable` state, not in plain `remember` above the `NavHost`. Scroll position in a `LazyColumn` with `rememberLazyListState()` is saveable, so it is restored too. Complexity is not the point here; correctness is. A UI test that switches tabs and asserts the query text and first visible item catches regressions.

### Problem 2: Deep link into protected content (Navigation 3)

An app on Navigation 3 receives `https://example.com/orders/123`. If the user is logged in, show the order on top of the Orders tab root. If not, show login first, then continue to the order after login. Back from the order should go to the Orders list. Write the navigator logic.

#### Solution

```kotlin
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.mutableStateListOf
import androidx.navigation3.runtime.NavKey
import kotlinx.serialization.Serializable

@Serializable data object Login : NavKey
@Serializable data object OrdersList : NavKey
@Serializable data class OrderDetail(val orderId: String) : NavKey

/** Parses supported URIs into the back stack they should produce. Pure, unit-testable. */
object DeepLinks {
    private val orderPath = Regex("^/orders/([A-Za-z0-9_-]{1,64})$")

    fun parse(host: String?, path: String?): List<NavKey>? {
        if (host != "example.com" || path == null) return null
        val match = orderPath.matchEntire(path) ?: return null
        // Synthetic back stack: the list first, so back from detail goes to the list.
        return listOf(OrdersList, OrderDetail(match.groupValues[1]))
    }
}

class AppNavigator(isLoggedIn: Boolean) {
    val backStack: SnapshotStateList<NavKey> =
        mutableStateListOf(if (isLoggedIn) OrdersList else Login)

    // Where to go after login, if a deep link arrived while logged out.
    private var pendingTarget: List<NavKey>? by mutableStateOf(null)

    fun onDeepLink(target: List<NavKey>, isLoggedIn: Boolean) {
        if (isLoggedIn) {
            backStack.replaceWith(target)
        } else {
            pendingTarget = target
            backStack.replaceWith(listOf(Login))
        }
    }

    fun onLoggedIn() {
        // Login leaves no history; continue to the pending target or the default root.
        backStack.replaceWith(pendingTarget ?: listOf(OrdersList))
        pendingTarget = null
    }

    fun onBack(): Boolean {
        if (backStack.size <= 1) return false // let the system finish the activity
        backStack.removeAt(backStack.lastIndex)
        return true
    }

    private fun SnapshotStateList<NavKey>.replaceWith(keys: List<NavKey>) {
        // One snapshot: NavDisplay, which rejects an empty stack, never sees the cleared list.
        Snapshot.withMutableSnapshot {
            clear()
            addAll(keys)
        }
    }
}
```

The activity passes `intent.data?.host` and `intent.data?.path` to `DeepLinks.parse`, and calls `onDeepLink` from `onNewIntent` and from `onCreate`, there only when `savedInstanceState` is null so that a rotation does not replay the link. Notes for the interview:

- **Validation**: the parser accepts only known hosts and a constrained ID pattern. Deep links are untrusted input.
- **Authorisation** still happens in the order screen's ViewModel; the navigator only decides what to show.
- **Process death**: in the real app the back stack and `pendingTarget` are saved (serialisable keys, `rememberSerializable` or `SavedStateHandle`), otherwise a user who is killed on the login screen loses the deep link.
- **Testing**: `DeepLinks.parse` and `AppNavigator` are plain Kotlin, so every case (logged in, logged out, malformed URI, back at root) is a fast JVM unit test.

In Navigation Compose the equivalent is a deep link on the order destination, with the synthetic back stack built from the graph, plus an auth check that redirects to the login graph and stores the pending deep link to replay with `handleDeepLink` after login.

### Problem 3: Navigate exactly once after a save

A screen saves a form and should navigate back to the list when the save succeeds. The current code sometimes navigates twice (two pops, landing on the wrong screen), and sometimes not at all after rotation:

```kotlin
@Composable
fun EditScreen(viewModel: EditViewModel, onSaved: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    if (state.saved) onSaved()
    // ...
}
```

#### Solution

`onSaved()` is called from composition. Every recomposition while `saved` is true calls it again, so a recomposition during the exit transition pops a second time. And if the save result is a transient flag or a one-off event that is reset or missed while the activity is recreated, the navigation is lost after rotation.

Treat the save result as state, react to it in an effect keyed by that state, and acknowledge it:

```kotlin
@Composable
fun EditScreen(viewModel: EditViewModel, onSaved: () -> Unit) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val currentOnSaved by rememberUpdatedState(onSaved)

    // Runs once per transition of `saved` to true, never from composition itself.
    LaunchedEffect(state.saved) {
        if (state.saved) {
            viewModel.onSavedHandled() // sets saved = false in the ViewModel state
            currentOnSaved()
        }
    }
    // ...
}
```

and, in the nav host, make the pop itself safe against repeats:

```kotlin
composable<EditItem> {
    EditScreen(
        viewModel = hiltViewModel(),
        // Pops only if EditItem is still on the stack, so a second call does nothing.
        onSaved = { navController.popBackStack<EditItem>(inclusive = true) },
    )
}
```

`LaunchedEffect(state.saved)` runs on the change, not on every recomposition. Acknowledging in the ViewModel means a configuration change does not replay it. Popping **to a named destination** makes the call idempotent, so even a duplicate signal cannot pop the list as well. `dropUnlessResumed` would be wrong here: it suits taps, but a save that finishes while the entry is not resumed (during a transition, or while another activity partly covers it) would be dropped after it was already acknowledged, and the screen would never close. Because the `saved` flag lives in ViewModel state, a rotation between saving and navigating still navigates, since the effect runs again with `saved == true` in the new composition. In Navigation 3, the same structure applies with `onSaved = { if (backStack.lastOrNull() is EditItem) backStack.removeLastOrNull() }`.

## Recap

- Navigation Compose: `NavController` owns the back stack, `NavHost` declares the graph, each `NavBackStackEntry` has its own lifecycle, `ViewModelStore` and saved state; 2.10 is stable and the library is in maintenance mode.
- Type-safe routes are `@Serializable` classes encoded to route strings and `Bundle` arguments; pass IDs, not objects, and read them with `toRoute()`.
- `popUpTo`, `launchSingleTop`, `saveState` and `restoreState` cover login flows, single top and bottom navigation with independent stacks.
- Nested graphs give encapsulation, flow-level popping and a shared ViewModel scope through the graph's entry.
- Deep links opened in a new task get a synthetic back stack; protected screens must still check auth; since 2.10 `handleDeepLink` ignores unrecognised links.
- Navigation 3 (stable since November 2025, 1.2 current): you own a list of `@Serializable` `NavKey`s, `NavDisplay` renders it with an entry provider, decorators and scene strategies.
- Add `rememberSaveableStateHolderNavEntryDecorator()` and `rememberViewModelStoreNavEntryDecorator()` for per-entry saved state and ViewModels in Nav3.
- Scenes such as `ListDetailSceneStrategy` make multi-pane tablet layouts a navigation configuration rather than per-screen logic.
- Apps targeting API 36 get predictive back by default on Android 16 and no `onBackPressed`; use `BackHandler`, `PredictiveBackHandler` or `NavigationBackHandler`, and let the navigation library animate pops.
- Navigate from events or keyed effects, never from composition; guard against duplicates with `dropUnlessResumed`, single top or a last-key check.
