---
title: "Fragments: Lifecycle & Transactions"
summary: The fragment and view lifecycles, FragmentManager and transactions, back stacks, results, factories, the classic crashes, and where fragments fit now that Android UI is Compose-first.
level: core
tags: [android, kotlin, fragments, fragmentmanager, lifecycle, back-stack, compose-interop]
checked: 2026-12-23
---

## Overview

A `Fragment` is a reusable piece of UI with its own lifecycle, hosted by an activity or another fragment and managed by a `FragmentManager`. For a decade it was the standard way to build screens in a single-activity app, and most large Android code bases still contain hundreds of them.

The Fragment library is now in **maintenance mode**: Google's Compose-first direction (announced at Google I/O 2026) puts the Views toolkit, Fragments and RecyclerView on critical fixes only, and new UI is expected in Compose. The latest stable line, 1.9.x, mostly adds interop such as `AndroidFragment` with a `maxLifecycle` cap. That does not make the topic optional. Interviewers still ask it because:

- It is the best test of whether you understand **two lifecycles on one object**: the fragment and its view. Most fragment leaks and crashes come from mixing them.
- **Transactions** are asynchronous and interact with saved state, which produces the most famous Android crash message: "Can not perform this action after onSaveInstanceState".
- Senior and lead roles inherit Fragment code and have to **migrate** it to Compose screen by screen, which needs a precise picture of what fragments do today.

## How it works under the hood

### The pieces

| Piece | Role |
| --- | --- |
| `FragmentActivity` / `AppCompatActivity` | Hosts the root `FragmentManager` (`supportFragmentManager`) and drives it from its own lifecycle |
| `FragmentManager` | Owns the fragments added to one host, their states, the back stack and pending transactions |
| `FragmentTransaction` | A batch of operations (add, remove, replace, show, hide, attach, detach, setMaxLifecycle) applied together |
| `FragmentContainerView` | The `ViewGroup` fragments' views go into. Fixes exit animation z-ordering and window insets dispatch compared with `FrameLayout` |
| `FragmentFactory` | Creates fragment instances, including when the system restores them |
| `Fragment.childFragmentManager` | A nested manager for fragments that live inside this fragment's view |

A fragment's state is **capped by its host**: a fragment can never be more advanced than the activity (or parent fragment) that hosts it, nor more advanced than the `maxLifecycle` set on it. When the host moves to STARTED, the `FragmentManager` moves its fragments up to at most STARTED; when the host stops, they come down first.

### Two lifecycles

A fragment instance can outlive its view. When fragment A is replaced by B and the transaction is on the back stack, A's **view is destroyed** but A itself stays in the CREATED state, ready to create a new view when the user goes back. So each fragment has two `LifecycleOwner`s:

- The fragment itself (`this`): from `onCreate` to `onDestroy`.
- The view (`viewLifecycleOwner`): from just after `onCreateView` returns a view to just before `onDestroyView`.

```mermaid
stateDiagram-v2
  [*] --> Attached: onAttach
  Attached --> Created: onCreate
  Created --> ViewCreated: onCreateView then onViewCreated
  ViewCreated --> Started: onViewStateRestored then onStart
  Started --> Resumed: onResume
  Resumed --> Started: onPause
  Started --> ViewCreated: onStop
  ViewCreated --> Created: onDestroyView
  Created --> ViewCreated: back from back stack
  Created --> Detached: onDestroy
  Detached --> [*]: onDetach
```

| Callback | Fragment lifecycle | View lifecycle | Use it for |
| --- | --- | --- | --- |
| `onAttach(context)` | | | Rarely needed. Do not cast the context to a listener interface any more |
| `onCreate(savedInstanceState)` | CREATED | | Read arguments, register `ActivityResult` launchers, get `ViewModel`s, non-view state |
| `onCreateView` | CREATED | INITIALIZED | Inflate (or pass the layout ID to the `Fragment(R.layout.x)` constructor) |
| `onViewCreated(view, savedInstanceState)` | CREATED | INITIALIZED, then CREATED after `onViewStateRestored` | Bind views, set listeners, start collecting with `viewLifecycleOwner` |
| `onStart` / `onResume` | STARTED / RESUMED | STARTED / RESUMED | Same meaning as in an activity |
| `onPause` / `onStop` | STARTED / CREATED | STARTED / CREATED | Same meaning as in an activity |
| `onSaveInstanceState` | | | Small UI state. May run any time before `onDestroy`, not tied to `onDestroyView` |
| `onDestroyView` | CREATED | DESTROYED (dispatched just before this call) | Drop every reference to views, bindings and adapters holding views |
| `onDestroy` / `onDetach` | DESTROYED | | Final cleanup |

Deprecated callbacks interviewers still mention: `onActivityCreated` (deprecated in Fragment 1.3.0; use `onViewCreated` for view work, or observe the activity's lifecycle from `onAttach`), `setRetainInstance`, `setTargetFragment`, `setUserVisibleHint` and `onAttachFragment` (use `FragmentOnAttachListener`).

### Transactions are queued, not executed

A transaction is a list of operations. `commit()` does not apply it; it **schedules** it to run on the main thread at the next opportunity. All pending transactions are then executed together, which allows the manager to optimise them.

```mermaid
sequenceDiagram
  participant Code as YourCode
  participant FM as FragmentManager
  participant Main as MainLooper
  Code->>FM: beginTransaction, replace, addToBackStack, commit
  FM->>FM: check isStateSaved, throw if true
  FM->>Main: post execPendingActions
  Code->>Code: continues, new fragment not attached yet
  Main->>FM: execPendingActions
  FM->>FM: run operations, move fragments to target states
  FM->>FM: record BackStackRecord, notify listeners
```

The commit variants:

| Method | When it runs | After state saved | Back stack allowed |
| --- | --- | --- | --- |
| `commit()` | Asynchronously, next main loop iteration | Throws `IllegalStateException` | Yes |
| `commitAllowingStateLoss()` | Asynchronously | Allowed; the change may be lost if the activity is recreated | Yes |
| `commitNow()` | Synchronously, before returning | Throws | No: throws if `addToBackStack` was called |
| `commitNowAllowingStateLoss()` | Synchronously | Allowed | No |

`executePendingTransactions()` flushes everything queued, which is a heavy hammer. `commitNow()` runs only that one transaction and is the better choice when you need the fragment attached immediately (for example to call a method on it), but it cannot go on the back stack because it would jump ahead of transactions already queued that are on the back stack, breaking ordering.

### Operations: add, replace, remove, show, hide, attach, detach

| Operation | Fragment instance | View | Typical use |
| --- | --- | --- | --- |
| `add` | Created and attached | Created in the container | Overlays, multiple fragments in one container |
| `remove` | Destroyed (unless on back stack: then CREATED) | Destroyed | Closing a piece of UI |
| `replace` | Removes every fragment in that container, then adds the new one | Old views destroyed | Screen navigation |
| `hide` / `show` | Unchanged, stays RESUMED | Kept, visibility toggled | Cheap tab switching, at the cost of memory and lifecycle confusion |
| `detach` / `attach` | Kept in CREATED | Destroyed / recreated | Tab switching that frees views |
| `setMaxLifecycle` | Capped at a state | Depends on the cap | Pagers: only the current page is RESUMED |

`replace` with `addToBackStack` is the important case: the replaced fragment goes to CREATED with its view destroyed (`onDestroyView` but not `onDestroy`). Pressing back reverses the record: the new fragment is removed and destroyed, and the old one gets `onCreateView` again.

### `setReorderingAllowed(true)`

Without it, the manager executes each operation in order, so a sequence such as "replace A with B, then replace B with C" really creates B, starts it and destroys it. With reordering allowed, the manager may collapse redundant operations across a batch of transactions so only the net effect runs. It is also required for postponed enter transitions (`postponeEnterTransition`) and for saving and restoring **multiple back stacks**. The official guidance is to always set it; Navigation does so.

### The back stack

The `FragmentManager` back stack is a list of `BackStackRecord`s, one per committed transaction that called `addToBackStack(name)`. Pop reverses the last record. It is separate from the activity task back stack: the activity stays the same, only fragments change.

- `popBackStack()` is asynchronous; `popBackStackImmediate()` runs now.
- `popBackStack(name, POP_BACK_STACK_INCLUSIVE)` pops up to and including the named record.
- `FragmentManager` registers its own `OnBackPressedCallback` with the activity's `OnBackPressedDispatcher`, **enabled only when there is something to pop** (in this manager or in the primary navigation fragment's child manager). That is what makes system back pop fragments, and why predictive back can preview it.
- Since Fragment 1.7.0, fragment transitions support **predictive back** when you use `Animator`s or AndroidX Transition 1.5.0+. Classic `R.anim` animations and framework transitions do not seek with the gesture. You can turn it off with `FragmentManager.enablePredictiveBack(false)` before creating the manager.
- Since Fragment 1.4.0, `saveBackStack(name)` and `restoreBackStack(name)` save a whole back stack (fragments, their state, their `ViewModel`s) and bring it back later. Navigation uses it to give each bottom navigation tab its own stack.

### Child fragment managers and the primary navigation fragment

A fragment that hosts other fragments inside its own view uses `childFragmentManager`. A fragment talks to the manager that holds it through `parentFragmentManager`. Child fragments' states are capped by the parent fragment.

For back to reach nested stacks, the parent must be the **primary navigation fragment** of its manager (`setPrimaryNavigationFragment(fragment)`); the dispatcher then asks the primary fragment's child manager first. `NavHostFragment` with `app:defaultNavHost="true"` sets this for you.

### Saved state and recreation

When the activity saves its state, the `FragmentManager` saves every added fragment: its class name, tag, container ID, arguments Bundle, its own `onSaveInstanceState` Bundle, its view hierarchy state, its child manager, and the back stack records. On recreation, in the activity's `super.onCreate(savedInstanceState)`, the manager **re-instantiates every fragment by class name** through the `FragmentFactory` and restores them into their containers.

That one mechanism explains several rules:

- A fragment must be instantiable without your help: a public class with a no-argument constructor, or a `FragmentFactory` that knows how to build it. Anonymous, private and inner fragment classes are rejected with an `IllegalStateException` as soon as you add them; a fragment with constructor arguments crashes with `Fragment.InstantiationException` on restore.
- Data goes in `arguments` (a Bundle, restored for you), not in constructor parameters or setters.
- Adding the initial fragment in `onCreate` must be guarded by `savedInstanceState == null`, or you add a second copy on every rotation.
- A custom `FragmentFactory` must be set **before** `super.onCreate`, because that is where restoration happens.

### Results between fragments

The Fragment Result API (1.3.0) replaced target fragments and listener casts. A fragment sets a result on a `FragmentManager` under a request key; a listener registered on the same manager with the same key receives it, but **only when the listener's lifecycle is at least STARTED**. Until then the manager stores the latest result for that key. One listener per key; a new result replaces an undelivered one.

```mermaid
flowchart LR
  P["ProfileFragment registers listener on parentFragmentManager"] --> FM["FragmentManager stores result for key"]
  D["DatePickerFragment calls setFragmentResult"] --> FM
  FM -->|"delivers when listener is STARTED"| P
```

For a parent receiving from its child, the parent registers on its `childFragmentManager` and the child sets the result on its `parentFragmentManager` (which is the same object).

### Retained fragments, and what replaced them

`setRetainInstance(true)` kept a fragment instance across configuration changes: the fragment was detached from the old activity and attached to the new one without `onDestroy`/`onCreate`. Early Architecture Components even implemented `ViewModel` storage with an invisible retained "holder" fragment. Retained fragments are deprecated (Fragment 1.3.0) because they mixed a UI object with long-lived state, leaked views and activities easily, and did not survive process death anyway. Today the same need is met by `ViewModel` (stored in the `ViewModelStore`, kept through `onRetainNonConfigurationInstance`) and `SavedStateHandle` for process death.

### `setMaxLifecycle` and pagers

`setMaxLifecycle(fragment, Lifecycle.State.STARTED)` caps a fragment. `ViewPager2`'s `FragmentStateAdapter` keeps off-screen pages at STARTED and only the current page at RESUMED, so "page became visible" is simply `onResume`. This replaced `setUserVisibleHint`, which was a separate flag beside the lifecycle and a source of bugs. Fragment 1.9's `AndroidFragment` composable exposes the same idea as a `maxLifecycle` parameter.

### Fragment strict mode and debugging

`FragmentStrictMode` (Fragment 1.4.0) can detect deprecated or risky usage at runtime: fragment reuse after removal, `setRetainInstance`, `setUserVisibleHint`, target fragments, `<fragment>` tag usage and adding fragments to a container that is not a `FragmentContainerView`. For logs, enable the tag:

```bash
adb shell setprop log.tag.FragmentManager VERBOSE
adb logcat -s FragmentManager
# Dump fragments, states and back stack of the foreground activity
adb shell dumpsys activity top | sed -n '/Active Fragments/,/Back Stack/p'
```

### Fragments in a Compose-first world

The realistic 2026 picture is mixed code bases:

- **Compose inside a fragment**: return a `ComposeView` from `onCreateView`, or use the `fragment-compose` extension `Fragment.content { }` (1.7.0), which creates the `ComposeView` with the right `ViewCompositionStrategy` so the composition is disposed with the fragment's view lifecycle.
- **A fragment inside Compose**: `AndroidFragment<MyFragment>()` (1.8.0) adds the fragment to the right manager, sizes it like any composable, saves and restores its state, and since 1.9.0 accepts `maxLifecycle`. It replaces hosting fragments through `AndroidViewBinding`.
- **Navigation**: new screens go into Navigation Compose or Navigation 3 destinations; legacy fragment destinations are wrapped or migrated feature by feature.

## Code examples

### A fragment done right in 2026 (Views)

```kotlin
class OrdersFragment : Fragment(R.layout.fragment_orders) { // layout ID constructor, no onCreateView

    private val viewModel: OrdersViewModel by viewModels()

    // View-scoped: must be null outside onViewCreated..onDestroyView.
    private var _binding: FragmentOrdersBinding? = null
    private val binding get() = checkNotNull(_binding) { "Binding used outside the view lifecycle" }

    private val adapter = OrdersAdapter(onClick = { id -> viewModel.onOrderClicked(id) })

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        _binding = FragmentOrdersBinding.bind(view)
        binding.list.adapter = adapter

        // Tie collection to the VIEW lifecycle, not the fragment's.
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.uiState.collect { state ->
                    adapter.submitList(state.orders)
                    binding.empty.isVisible = state.orders.isEmpty()
                }
            }
        }
    }

    override fun onDestroyView() {
        binding.list.adapter = null // unregisters the RecyclerView, which the adapter would keep alive
        _binding = null
        super.onDestroyView()
    }
}
```

The adapter is a fragment field, so it outlives views while on the back stack; clearing `list.adapter` stops the old `RecyclerView` (and its views) from being retained through the adapter's observer registration.

### Adding the first fragment without duplicating it

```kotlin
class HostActivity : AppCompatActivity(R.layout.activity_host) {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState) // restored fragments come back HERE
        if (savedInstanceState == null) {
            supportFragmentManager.commit {
                setReorderingAllowed(true)
                add<OrdersFragment>(R.id.container, args = bundleOf("filter" to "open"))
            }
        }
    }
}
```

The `commit { }`, `add<T>()` and `replace<T>()` helpers come from `fragment-ktx`. Passing the class and arguments (instead of an instance) lets the `FragmentFactory` create it, the same path the system uses during restoration.

### Navigating with the back stack

```kotlin
fun FragmentManager.openOrderDetail(orderId: String) {
    commit {
        setReorderingAllowed(true)
        setCustomAnimations(
            R.animator.slide_in, R.animator.fade_out,  // enter, exit (Animators support predictive back)
            R.animator.fade_in, R.animator.slide_out,  // popEnter, popExit
        )
        replace<OrderDetailFragment>(R.id.container, args = bundleOf("orderId" to orderId))
        addToBackStack("order_detail")
    }
}

// Later, return to the list in one step, removing every detail screen stacked on top.
fun FragmentManager.backToOrders() {
    popBackStack("order_detail", FragmentManager.POP_BACK_STACK_INCLUSIVE)
}
```

### Fragment Result API

```kotlin
class DatePickerSheet : BottomSheetDialogFragment(R.layout.sheet_date_picker) {

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        view.findViewById<Button>(R.id.confirm).setOnClickListener {
            val picker = view.findViewById<DatePicker>(R.id.picker)
            // DatePicker months are 0-based.
            val epochDay = LocalDate.of(picker.year, picker.month + 1, picker.dayOfMonth).toEpochDay()
            // Sets the result on parentFragmentManager.
            setFragmentResult(REQUEST_KEY, bundleOf(KEY_EPOCH_DAY to epochDay))
            dismiss()
        }
    }

    companion object {
        const val REQUEST_KEY = "date_picker"
        const val KEY_EPOCH_DAY = "epoch_day"
    }
}

class BookingFragment : Fragment(R.layout.fragment_booking) {
    private val viewModel: BookingViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Registered on parentFragmentManager with this fragment as the lifecycle owner.
        // Delivered once we are STARTED, also after process death and recreation.
        setFragmentResultListener(DatePickerSheet.REQUEST_KEY) { _, bundle ->
            viewModel.onDateChosen(LocalDate.ofEpochDay(bundle.getLong(DatePickerSheet.KEY_EPOCH_DAY)))
        }
    }

    private fun openPicker() {
        DatePickerSheet().show(parentFragmentManager, "date_picker")
    }
}
```

The sheet is shown on `parentFragmentManager`, the same manager the listener is registered on. Registering in `onCreate` (not on every `onViewCreated`) avoids replacing the listener each time the view is recreated.

### A `FragmentFactory` for constructor injection

```kotlin
class AppFragmentFactory(
    private val analytics: Analytics,
    private val featureFlags: FeatureFlags,
) : FragmentFactory() {

    override fun instantiate(classLoader: ClassLoader, className: String): Fragment =
        when (loadFragmentClass(classLoader, className)) {
            CheckoutFragment::class.java -> CheckoutFragment(analytics, featureFlags)
            else -> super.instantiate(classLoader, className) // no-arg constructor via reflection
        }
}

class MainActivity : AppCompatActivity(R.layout.activity_main) {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Must be set BEFORE super.onCreate: that is where fragments are re-instantiated.
        supportFragmentManager.fragmentFactory = AppFragmentFactory(appGraph.analytics, appGraph.flags)
        super.onCreate(savedInstanceState)
    }
}
```

With Hilt you usually use `@AndroidEntryPoint` field injection instead, which works with the default factory. A factory is still useful in tests: `launchFragmentInContainer(factory = ...)` from `fragment-testing` lets you inject fakes.

### Multiple back stacks for bottom navigation

```kotlin
fun FragmentManager.switchTab(from: String, to: String, root: () -> Fragment) {
    saveBackStack(from) // saves fragments, their state and ViewModels of the current tab
    executePendingTransactions() // run the queued save now, or the checks below see the old stack
    if (findFragmentByTag(to) == null && !restoreBackStackIfSaved(to)) {
        commit {
            setReorderingAllowed(true) // required for the stack to be saveable
            replace(R.id.container, root(), to)
            addToBackStack(to)
        }
    }
}

private fun FragmentManager.restoreBackStackIfSaved(name: String): Boolean {
    // restoreBackStack is a no-op if nothing was saved under that name.
    val before = backStackEntryCount
    restoreBackStack(name)
    executePendingTransactions()
    return backStackEntryCount != before
}
```

In real code Navigation does this for you (`NavigationUI` with multiple back stacks, `saveState` and `restoreState` in `NavOptions`); the example shows what happens underneath.

### Hosting a legacy fragment in Compose, and Compose in a fragment

```kotlin
@Composable
fun SettingsRoute(onBack: () -> Unit) {
    Scaffold(topBar = { SettingsTopBar(onBack) }) { padding ->
        // Legacy PreferenceFragmentCompat embedded as a composable.
        AndroidFragment<LegacyPreferencesFragment>(
            modifier = Modifier.padding(padding).fillMaxSize(),
            arguments = bundleOf("section" to "privacy"),
        )
    }
}

class ReceiptFragment : Fragment() {
    private val viewModel: ReceiptViewModel by viewModels()

    override fun onCreateView(
        inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?,
    ): View = content { // fragment-compose: ComposeView disposed with the view lifecycle
        val state by viewModel.uiState.collectAsStateWithLifecycle()
        ReceiptScreen(state)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"Observe with `this` in a fragment."** Using the fragment as the `LifecycleOwner` for UI observation means that when the fragment goes to the back stack and comes back, a second observer is added while the first is still alive (the fragment never reached DESTROYED). You get duplicate updates and updates to destroyed views. Use `viewLifecycleOwner` for anything that touches views.

> [!TRAP]
> **"`replace` destroys the old fragment."** With `addToBackStack`, the old fragment only loses its view (`onDestroyView`); the instance, its fields and its `ViewModel` stay in memory. Without `addToBackStack`, it is destroyed.

> [!TRAP]
> **"`commitAllowingStateLoss` fixes the crash."** It hides it. The change may be lost when the activity is recreated, so the UI and your `ViewModel` disagree. Fix the timing instead: drive UI from state and apply it when the lifecycle is at least STARTED.

> [!TRAP]
> **"`commitNow` is just a faster `commit`."** It cannot be combined with `addToBackStack` (it throws), and it does not flush other pending transactions, so ordering with earlier `commit()` calls is not what you might expect.

> [!WARNING]
> Holding a `ViewBinding`, a view, or an adapter that holds views beyond `onDestroyView` leaks the whole view hierarchy for as long as the fragment sits on the back stack. LeakCanary reports these as `Fragment.mView` or binding leaks. Null them in `onDestroyView`.

> [!WARNING]
> Adding a fragment in the activity's `onCreate` without checking `savedInstanceState == null` produces overlapping duplicate fragments after rotation or process death, because the manager has already restored the previous one.

> [!TRAP]
> **"Calling `requireActivity()` in a network callback is safe because the fragment exists."** The fragment may be detached by the time the callback arrives (`IllegalStateException: Fragment not attached to a context`). Collect results in lifecycle-aware coroutines so they are cancelled with the view.

> [!TRAP]
> **"`findNavController()` in the activity's `onCreate` works with `FragmentContainerView`."** `Activity.findNavController(R.id.nav_host)` looks up the view, which the fragment has not created yet. Get the controller from the fragment: `(supportFragmentManager.findFragmentById(R.id.nav_host) as NavHostFragment).navController`.

## Interview questions

### Q1. Walk through the fragment lifecycle callbacks.

`onAttach` when the fragment is associated with a host, `onCreate` for non-view setup (arguments, `ViewModel`s, result launchers), `onCreateView` to create the view, `onViewCreated` to bind it, `onViewStateRestored` after the view hierarchy state is restored, then `onStart` and `onResume`. Going down: `onPause`, `onStop`, `onDestroyView` when the view is removed, `onDestroy` when the instance is done, `onDetach`. The fragment's state never exceeds its host's, so the activity drives it. The key difference from an activity is that `onDestroyView` and `onCreateView` can happen many times for one instance: every time it goes to the back stack and comes back.

### Q2. Why does a fragment have a `viewLifecycleOwner`, and when do you use it?

Because the fragment instance and its view have different lifetimes. On the back stack, the instance stays CREATED while its view is destroyed and later recreated. Anything that touches views must be scoped to the view: `LiveData.observe`, `repeatOnLifecycle`, `addMenuProvider`, `collectAsStateWithLifecycle` inside a `ComposeView`. If you scope it to the fragment, each return from the back stack adds a new observer while the old one, bound to the never-destroyed fragment, is still active, so you get duplicate callbacks writing to stale views. The view lifecycle reaches DESTROYED just before `onDestroyView` runs, so observers are already removed when you null the binding. Rule of thumb: `this` for non-view work registered in `onCreate`, `viewLifecycleOwner` for everything in `onViewCreated`.

### Q3. What happens to fragment A when you replace it with B and add the transaction to the back stack? And without the back stack?

With `addToBackStack`: A goes through `onPause`, `onStop` and `onDestroyView`, but not `onDestroy`. Its instance, fields, arguments and `ViewModel` remain; its view is gone. B is created and resumed. On back, the record is reversed: B is fully destroyed, A gets `onCreateView`, `onViewCreated`, `onStart` and `onResume` again, and its view state (scroll position, text) is restored from what the manager saved in `onDestroyView`. Without `addToBackStack`: A is removed for good, including `onDestroy`, its `ViewModel` is cleared, and back leaves the screen (or the activity).

### Q4. What is the difference between `add` and `replace`?

`add` puts a fragment into a container without touching others already there, so several fragments can overlap in one container and all stay resumed. `replace` removes every fragment currently in that container, then adds the new one. For screen navigation you use `replace` with `addToBackStack`; `add` is for overlays or when you deliberately keep the previous fragment alive and visible underneath. A common bug is using `add` for navigation: the old screen stays resumed, keeps collecting, handles clicks through transparent backgrounds, and both screens react to the same events.

### Q5. Compare `commit`, `commitAllowingStateLoss`, `commitNow` and `commitNowAllowingStateLoss`.

`commit` schedules the transaction on the main thread and throws if the manager's state is already saved. `commitAllowingStateLoss` schedules it and tolerates saved state, accepting that the change may be lost on recreation. `commitNow` executes this transaction synchronously before returning, but cannot be added to the back stack. `commitNowAllowingStateLoss` is the synchronous version that tolerates saved state. I default to `commit` inside `fragment-ktx`'s `commit { }` with `setReorderingAllowed(true)`. I use `commitNow` when I need the fragment attached immediately and it is not a navigation step, for example a headless or embedded fragment. I treat `AllowingStateLoss` as a deliberate decision for idempotent UI that can be rebuilt from state, never as a crash fix.

### Q6. What does `setReorderingAllowed(true)` do, and why should you always use it?

It lets the `FragmentManager` optimise across the operations of transactions executed together: if a batch would create B and immediately replace it with C, B is never created or started. It also makes the manager run all operations in a transaction before moving fragments through their lifecycle, which gives consistent enter and exit animation behaviour. It is required for postponed enter transitions and for `saveBackStack` and `restoreBackStack`. The cost is that intermediate fragments may never see their callbacks, which only matters if you depended on side effects from a fragment the user never actually sees. Google's guidance and Navigation both set it on every transaction.

### Q7. Explain "IllegalStateException: Can not perform this action after onSaveInstanceState". Why does it exist, and how do you fix it properly?

Once the activity has saved its state, any further change to fragments would not be in that saved Bundle. If the process then dies and the activity is restored, the user would see the old fragment state. Rather than lose the change silently, `commit` throws. AndroidX `FragmentManager` considers its state saved as soon as the host is stopped as well, so in practice any commit after `onStop` throws.

The cause is almost always asynchronous work finishing while the app is in the background: a network response that navigates, a timer that shows a `DialogFragment`, a result callback. The proper fix is to separate the event from the UI change: the `ViewModel` updates state (or a navigation event in state), and the fragment applies it while it is at least STARTED, using `repeatOnLifecycle(STARTED)`. Navigation needs the same gate: after state is saved, its fragment navigator does not crash, it logs and ignores the `navigate()` call. With the gate, the change happens when the user comes back. `commitAllowingStateLoss` is only acceptable when losing the change on recreation is fine.

> [!SENIOR]
> Explain why `launchWhenStarted` was deprecated: it suspended the coroutine instead of cancelling it, so upstream work kept running while stopped. `repeatOnLifecycle` cancels and restarts, which is both correct for commits and cheaper in the background.

### Q8. How do fragments communicate? Compare the options.

There are four main ways. A **shared `ViewModel`** scoped to the activity or a navigation graph (`activityViewModels()`, `navGraphViewModels()`) suits ongoing shared state, such as a multi-step checkout. The **Fragment Result API** suits one-shot results, such as a picker returning a date: it is lifecycle-safe (delivered when the listener is STARTED), survives configuration changes and process death because results are stored in the manager, and needs no reference between fragments. **Navigation arguments and `SavedStateHandle` on the previous back stack entry** do the same job in Navigation. The old ways (`setTargetFragment`, casting `context` to a listener interface in `onAttach`) are deprecated or fragile: the target could be a destroyed instance after recreation. I pick based on lifetime: result API or navigation results for one value, shared `ViewModel` for shared state.

### Q9. Why must fragments have a no-argument constructor, and what is `FragmentFactory`?

Because the system recreates fragments by class name after configuration changes and process death, inside the activity's `super.onCreate`. The default factory uses reflection to call the empty constructor, then restores arguments and state. A fragment with constructor parameters cannot be recreated this way and crashes with `Fragment.InstantiationException`. `FragmentFactory` lets you control creation, so you can use constructor injection. It must be set on the `FragmentManager` before `super.onCreate`, and it is also used for child managers. Data that defines the fragment (an ID, a mode) still belongs in `arguments`, because the factory receives only the class name.

### Q10. What is the difference between `parentFragmentManager` and `childFragmentManager`, and how does back reach nested fragments?

`parentFragmentManager` is the manager that holds this fragment: the activity's manager for a top-level fragment, or the parent's child manager for a nested one. `childFragmentManager` is the manager for fragments placed inside this fragment's own view. A nested tab inside a screen uses the child manager; showing a dialog over the same screen uses the parent manager.

Back reaches nested stacks through the primary navigation fragment: each manager can designate one, and the `FragmentManager`'s back callback considers the primary fragment's child manager first. `NavHostFragment` becomes the primary navigation fragment when `defaultNavHost` is true. Without that, system back pops the outer stack and skips the inner one.

### Q11. What were retained fragments, and why were they deprecated?

`setRetainInstance(true)` kept a fragment instance across configuration changes: the old activity was destroyed, but the fragment was detached and reattached to the new activity without `onDestroy` and `onCreate`. People used headless retained fragments to keep network tasks and caches alive across rotation, and early Architecture Components used one to store `ViewModel`s. It was deprecated in Fragment 1.3.0 because it was easy to leak the old activity or views through fields, it made the lifecycle irregular, and it did nothing for process death. `ViewModel` does the same job with a clean contract (survives configuration changes, cleared when the owner finishes, no view references), and `SavedStateHandle` covers process death.

### Q12. What is `setMaxLifecycle`, and how does `ViewPager2` use it?

It caps the lifecycle state a fragment may reach, independently of its host. `FragmentStateAdapter` in `ViewPager2` adds neighbouring pages capped at STARTED and only lets the current page reach RESUMED. As a result "this page is now visible to the user" is simply `onResume`, and analytics or video playback can rely on the normal lifecycle. It replaced `setUserVisibleHint`, a separate boolean that callers had to check alongside the lifecycle and that often disagreed with it. The same concept appears in Compose interop as the `maxLifecycle` parameter of `AndroidFragment` in Fragment 1.9.

### Q13. Why do people set the binding to null in `onDestroyView`? Is it still necessary?

Because the fragment instance outlives its view when it is on the back stack. A `binding` field holds the root view, which holds the whole hierarchy and the old `Context`. While the user is on the next screen, that old hierarchy cannot be collected. LeakCanary flags it. Nulling the binding in `onDestroyView` (and clearing adapters on `RecyclerView`s, since an adapter field also keeps views alive through observers and view holders) fixes it. It is still necessary in any View-based fragment. A delegate such as `viewBinding { }` that clears itself on the view lifecycle's ON_DESTROY is a common team-wide solution. In a fragment that only hosts Compose via `content { }`, there is no binding to leak.

### Q14. What lifecycle traps are specific to `DialogFragment`?

A `DialogFragment` owns a `Dialog` window but is still a fragment, so it is recreated after rotation and process death; never create an `AlertDialog` with `AlertDialog.Builder` directly from a fragment if it needs to survive recreation, wrap it in `onCreateDialog`. `show()` is a transaction, so calling it after `onStop` throws the state loss exception; `showNow()` commits synchronously and has the same restriction. Listeners passed by setter or constructor are lost on recreation, so results must go through the Fragment Result API or a shared `ViewModel`. Dismissal by back or outside touch goes through `onCancel` and `onDismiss`, not your button handler, so send a "cancelled" result there if the caller waits for one. Finally, a dialog's `viewLifecycleOwner` only exists if you use `onCreateView`; with `onCreateDialog` there is no fragment view, so observe with the fragment's lifecycle and keep it simple.

### Q15. How do multiple back stacks work for bottom navigation?

Each tab keeps its own stack of fragments, and switching tabs preserves where the user was in each. Since Fragment 1.4.0, `saveBackStack(name)` saves every fragment in the transactions added under that name, with their saved state and their `ViewModel`s, and removes them; `restoreBackStack(name)` brings them back exactly. The transactions must use `setReorderingAllowed(true)`. Navigation builds on this: `setupWithNavController` with a bottom navigation view saves and restores each tab's graph state by default, and in Navigation Compose you pass `saveState = true` and `restoreState = true` with `popUpTo` the start destination. In Navigation 3 you own the back stack lists, so you keep one list per tab yourself.

### Q16. Fragments are in maintenance mode. How should a team treat them in 2026?

Maintenance mode means critical fixes only and no new features; existing fragments keep working and are fully supported on current Android versions, including predictive back with Animators or AndroidX Transitions. I would not rewrite working fragment screens just because of the announcement. I would stop adding new fragments: new screens are composables in Navigation Compose or Navigation 3. Existing fragments become thin hosts that render Compose with `Fragment.content { }`, then, once a feature's screens are all Compose, the fragment layer is removed and the feature's destinations move to the Compose navigation graph. Where a Compose screen needs a legacy fragment (a third-party SDK fragment, `PreferenceFragmentCompat`), `AndroidFragment` embeds it. The order is driven by value: screens under active development first, stable screens last.

### Q17. After rotation, two copies of a fragment overlap, and both respond to events. What happened?

The activity adds the fragment in `onCreate` unconditionally. On rotation, the `FragmentManager` already restored the previous fragment during `super.onCreate`, and then the code adds a second one into the same container. Both are resumed, both collect from the shared `ViewModel` and both draw. The fix is to add the initial fragment only when `savedInstanceState == null`, or to declare it statically with `android:name` on the `FragmentContainerView`, which handles restoration. When reviewing, I also check `add` versus `replace` misuse and lookups by tag, which can mask the duplicate by returning only one of them.

### Q18. How do you test fragments?

With `fragment-testing`: `launchFragmentInContainer<MyFragment>(fragmentArgs, themeResId, initialState, factory)` hosts the fragment in an empty activity, lets me set its starting `Lifecycle.State`, inject fakes through a `FragmentFactory`, and use `scenario.moveToState(...)` and `scenario.recreate()` to exercise lifecycle and recreation. Espresso or the Compose test APIs then assert on the UI. For navigation, I set a `TestNavHostController` on the fragment's view and assert the destination after a click. To cover process death specifically, `recreate()` is not enough (it keeps the `ViewModel`); I combine `SavedStateHandle` unit tests with an instrumented test that kills the process with `am kill`. "Don't keep activities" drops the `ViewModel` too, but singletons survive, so it is only a partial check.

### Q19. A 200-fragment app must move to Compose and Navigation 3 over a year. What is your plan?

Phase zero is guard rails: lint and `FragmentStrictMode` checks that ban new fragments in new code, `viewLifecycleOwner` everywhere, and one approved state collection pattern. Phase one, interop at the leaves: each fragment renders a composable via `Fragment.content { }`, while fragment navigation stays. That makes UI work Compose-only without touching navigation. Phase two, per feature, move navigation: once all screens of a feature are composables, the feature exposes Compose destinations and its fragment graph is removed; temporarily, the fragment-based host embeds Compose navigation, or the Compose host embeds remaining fragments with `AndroidFragment`. Phase three, the shell: the activity hosts a single `NavDisplay` with the back stack in a `ViewModel` and `SavedStateHandle`, and deep links map to keys. Throughout, I keep each step shippable, measure startup and scroll performance per step, and keep `ViewModel`s unchanged so business logic is untouched.

> [!SENIOR]
> The lead-level point is sequencing and risk: separate "UI technology" from "navigation ownership", migrate the first per screen and the second per feature, and keep every intermediate state releasable. Name the owner for the shared design system and insets handling early, because they block every team.

## Problem solving

### Problem 1: Navigation after a network call crashes in the background

```kotlin
class PaymentFragment : Fragment(R.layout.fragment_payment) {
    private val viewModel: PaymentViewModel by viewModels()

    private fun pay() {
        viewModel.pay { success ->               // callback on the main thread after a few seconds
            if (success) {
                parentFragmentManager.commit {
                    replace<ReceiptFragment>(R.id.container)
                    addToBackStack(null)
                }
            }
        }
    }
}
```

Users who switch apps while paying crash with "Can not perform this action after onSaveInstanceState". Some also lose the receipt after rotation. Fix it.

#### Solution

The callback runs whenever the payment finishes, possibly after the activity is stopped, and the commit throws. The callback also captures the fragment, so after rotation the result goes to a destroyed instance and the new fragment never navigates. Make the outcome **state** in the `ViewModel` (which survives rotation, and with `SavedStateHandle` survives process death), and apply it only while the view is STARTED:

```kotlin
class PaymentViewModel(
    private val repo: PaymentRepository,
    private val handle: SavedStateHandle,
) : ViewModel() {

    val paymentId: StateFlow<String?> = handle.getStateFlow("paymentId", null)
    private val _problem = MutableStateFlow<PayResult?>(null) // declined, or "pending, check status"
    val problem = _problem.asStateFlow()

    fun pay(cart: Cart) {
        viewModelScope.launch {
            // Survives rotation because it runs in viewModelScope. The repository stores an idempotency
            // key for this cart before sending, so a retry after a timeout cannot charge twice.
            when (val result = repo.pay(cart)) {
                is PayResult.Success -> handle["paymentId"] = result.id // saved: process death still navigates
                else -> _problem.value = result
            }
        }
    }

    fun onReceiptShown() { handle["paymentId"] = null }
}

class PaymentFragment : Fragment(R.layout.fragment_payment) {
    private val viewModel: PaymentViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.paymentId.filterNotNull().collect { id ->
                    parentFragmentManager.commit {     // safe: we are at least STARTED
                        setReorderingAllowed(true)
                        replace<ReceiptFragment>(R.id.container, args = bundleOf("paymentId" to id))
                        addToBackStack(null)
                    }
                    viewModel.onReceiptShown()         // consume, so returning does not re-navigate
                }
            }
        }
    }
}
```

If the app is in the background when payment completes, the navigation happens on the next `onStart`. The trade-off is a tiny delay in a case the user cannot see anyway. With Navigation, `findNavController().navigate(...)` inside the same collector is equivalent.

### Problem 2: A result that must survive process death

A filter bottom sheet returns selected filters to a search fragment. QA tests with "Don't keep activities" and a process kill while the sheet is open: after returning and pressing "Apply", the search screen ignores the filters. The current code sets a lambda property on the sheet (`sheet.onApply = { ... }`). Redesign it.

#### Solution

The lambda dies with the process, and the sheet is recreated by class name with no lambda, so the result has nowhere to go. Use the Fragment Result API: the result is stored by key in the `FragmentManager` until a STARTED listener exists, and both fragments are recreated with their state.

```kotlin
@Parcelize
data class SearchFilters(val minPrice: Int?, val maxPrice: Int?, val inStockOnly: Boolean) : Parcelable

class FilterSheet : BottomSheetDialogFragment(R.layout.sheet_filters) {
    private val initial: SearchFilters by lazy {
        BundleCompat.getParcelable(requireArguments(), ARG_INITIAL, SearchFilters::class.java)!!
    }

    private fun apply(filters: SearchFilters) {
        setFragmentResult(REQUEST_KEY, bundleOf(RESULT_FILTERS to filters))
        dismiss()
    }

    companion object {
        const val REQUEST_KEY = "filters"
        const val RESULT_FILTERS = "filters"
        private const val ARG_INITIAL = "initial"
        fun newInstance(initial: SearchFilters) = FilterSheet().apply {
            arguments = bundleOf(ARG_INITIAL to initial) // arguments survive recreation
        }
    }
}

class SearchFragment : Fragment(R.layout.fragment_search) {
    private val viewModel: SearchViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setFragmentResultListener(FilterSheet.REQUEST_KEY) { _, bundle ->
            val filters = BundleCompat.getParcelable(bundle, FilterSheet.RESULT_FILTERS, SearchFilters::class.java)
            filters?.let(viewModel::applyFilters) // ViewModel persists them in SavedStateHandle
        }
    }

    private fun openFilters() {
        FilterSheet.newInstance(viewModel.currentFilters).show(parentFragmentManager, "filters")
    }
}
```

Both fragments live in the same manager, which is restored with the activity, and the listener is re-registered in `onCreate` of the recreated search fragment. The result data is small (a few fields), which suits a Bundle; a large result (say a list of selected items) should be persisted and passed by ID.

### Problem 3: Two copies after rotation, plus a leak

```kotlin
class MainActivity : AppCompatActivity(R.layout.activity_main) {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        supportFragmentManager.beginTransaction()
            .add(R.id.container, FeedFragment(repository)) // constructor argument
            .commit()
    }
}

class FeedFragment(private val repository: FeedRepository) : Fragment(R.layout.fragment_feed) {
    private lateinit var binding: FragmentFeedBinding
    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        binding = FragmentFeedBinding.bind(view)
        repository.feed().observe(this) { binding.list.adapter = FeedAdapter(it) }
    }
}
```

List every bug and fix the code.

#### Solution

1. The fragment is added on every `onCreate`, so after rotation the restored one and the new one overlap (once bug 2 is fixed).
2. On any recreation, rotation included, the manager recreates `FeedFragment` by reflection with no constructor arguments and crashes with `InstantiationException`.
3. `observe(this)` uses the fragment lifecycle; returning from the back stack adds a second observer.
4. `binding` is never cleared, leaking the view hierarchy while on the back stack.
5. A new adapter is created on every emission, losing scroll position and recycling.
6. `super.onViewCreated` is not called (harmless today, but a habit that breaks subclasses).

```kotlin
@AndroidEntryPoint // required: a Hilt fragment needs a Hilt activity
class MainActivity : AppCompatActivity(R.layout.activity_main) {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            supportFragmentManager.commit {
                setReorderingAllowed(true)
                add<FeedFragment>(R.id.container)
            }
        }
    }
}

@AndroidEntryPoint
class FeedFragment : Fragment(R.layout.fragment_feed) {
    private val viewModel: FeedViewModel by viewModels() // repository injected into the ViewModel
    private var _binding: FragmentFeedBinding? = null
    private val adapter = FeedAdapter()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        val binding = FragmentFeedBinding.bind(view).also { _binding = it }
        binding.list.adapter = adapter
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.items.collect(adapter::submitList) // ListAdapter diffs, keeps scroll
            }
        }
    }

    override fun onDestroyView() {
        _binding?.list?.adapter = null
        _binding = null
        super.onDestroyView()
    }
}
```

Dependencies move to the `ViewModel` (injected by Hilt), so the fragment is instantiable by the default factory, and UI work is tied to the view lifecycle.

## Recap

- A fragment has two lifecycles: the instance (`this`) and the view (`viewLifecycleOwner`). On the back stack the instance stays CREATED while the view is destroyed.
- Scope every view-related observer to `viewLifecycleOwner`, and null bindings and adapters in `onDestroyView`.
- Transactions are queued. `commit` is async and throws after state is saved (in practice after `onStop`); `commitNow` is sync and cannot use the back stack; `AllowingStateLoss` accepts losing the change.
- Always `setReorderingAllowed(true)`. It is required for postponed transitions and multiple back stacks (`saveBackStack`/`restoreBackStack`).
- `replace` + `addToBackStack` keeps the old instance; without the back stack it is destroyed.
- Fragments are recreated by class name: no constructor arguments without a `FragmentFactory` set before `super.onCreate`, data in `arguments`, and guard the initial add with `savedInstanceState == null`.
- One-shot results go through the Fragment Result API (lifecycle-safe, survives recreation); shared state through a scoped `ViewModel`. Target fragments and retained fragments are deprecated.
- `setMaxLifecycle` makes RESUMED mean "visible page" in `ViewPager2`; predictive back works with Animators and AndroidX Transitions since 1.7.
- Fragments are in maintenance mode: no new fragments, `Fragment.content { }` to render Compose, `AndroidFragment` to embed legacy fragments, then migrate navigation per feature.
