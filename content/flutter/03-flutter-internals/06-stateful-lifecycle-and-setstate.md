---
title: StatefulWidget Lifecycle and setState
summary: Every State lifecycle method in order, what setState really does, deactivate vs dispose, app lifecycle, state restoration and keep-alive.
level: core
tags: [flutter, stateful-widget, lifecycle, setstate, app-lifecycle, restoration]
checked: 2026-12-23
---

## Overview

Tapping the search field on a product screen sends 24 identical requests before anyone has typed a letter. The server log shows them all within half a second, while the keyboard slides up.

```dart
@override
void didChangeDependencies() {
  super.didChangeDependencies();
  final width = MediaQuery.of(context).size.width;
  _loadProducts(columns: width > 600 ? 3 : 2);
}
```

The request had been moved here from `initState`, because `MediaQuery.of(context)` throws there in debug mode. But `initState` runs once, and `didChangeDependencies` runs again whenever an inherited value that the screen uses changes. `MediaQuery.of` listens to everything, including the space that the keyboard takes. This `State` sits above the `Scaffold` that it builds, so it is told about that space on every frame of the animation.

At senior level, listing the methods is the easy part. The question is what is safe to do in each and how often it runs, why a controller leaks, and why a callback fires after the screen closed.

Three lifecycles are often confused:

1. The **widget `State` lifecycle**: one `State` object attached to one element.
2. The **app lifecycle**: the whole app moving between foreground, background and hidden, via `AppLifecycleListener` or `WidgetsBindingObserver`.
3. **Process death and restoration**: the OS killing the app in the background and `RestorationMixin` bringing UI state back.

## How it works under the hood

### Why State is separate from the widget

A `StatefulWidget` is immutable like any widget and is recreated on every parent rebuild. The mutable data lives in a `State` object, which is created **once** by `createState` when the `StatefulElement` is created and held by that element for its whole life. The element keeps the same `State` as long as `Widget.canUpdate` keeps matching. `state.widget` is updated to point to the newest configuration each time.

### The lifecycle in order

```mermaid
flowchart TD
  A["createState: element created"] --> B["initState: once"]
  B --> C["didChangeDependencies: right after initState"]
  C --> D["build"]
  D --> E{"what happens next"}
  E -->|"parent rebuilds with new config"| F["didUpdateWidget, then build"]
  E -->|"setState"| D
  E -->|"inherited dependency changed"| G["didChangeDependencies, then build"]
  E -->|"hot reload in debug"| H["reassemble, then build"]
  E -->|"removed from tree"| I["deactivate"]
  F --> E
  G --> E
  H --> E
  I -->|"reinserted same frame via GlobalKey"| J["activate, then build"]
  J --> E
  I -->|"still inactive at end of frame"| K["dispose: once"]
```

| Method | When it runs | Runs how often | Safe to do | Not safe |
|---|---|---|---|---|
| `createState` | When the `StatefulElement` is created (on inflate) | Once per element | Return a new `State` | Anything else; keep it a one-liner |
| `initState` | First build of the element, before the first `build` | Once | Create controllers, `AnimationController(vsync: this)`, start subscriptions, read `widget` | Subscribing inherited lookups such as `Theme.of(context)`; `setState` (unnecessary) |
| `didChangeDependencies` | Right after `initState`, and whenever a subscribed inherited widget notifies; also after `activate` if the state had any inherited dependency | Once plus every dependency change | Read inherited values and start work that depends on them (for example a locale-dependent fetch), guarded against repeats | Heavy work without a guard, since it can run many times |
| `build` | After any of the above, whenever the element is dirty | Many times per second possibly | Pure description of UI from `widget` and state | Side effects, starting requests, `setState`, creating controllers |
| `didUpdateWidget(oldWidget)` | Parent rebuilt with a new widget that `canUpdate` | Every parent rebuild that passes a new instance (an identical `const` widget is skipped) | Compare `oldWidget` with `widget`; update or replace controllers or subscriptions tied to config | Forgetting that `build` will run right after anyway, so no `setState` is needed |
| `setState(fn)` | Called by you | Any time while mounted | Synchronous mutation of fields inside `fn` | After `dispose`, during `build`, with an async `fn` |
| `deactivate` | Element removed from the tree (may come back) | Each removal | Release things tied to tree position | Disposing resources (it may be reinserted) |
| `activate` | Reinserted in the same frame after `deactivate` (GlobalKey reparenting) | Rare | Re-acquire what `deactivate` released | |
| `dispose` | End of the frame in which it was removed and not reinserted | Once | Dispose controllers, cancel subscriptions and timers, remove listeners | `setState`, using `context` for lookups |
| `reassemble` | Hot reload, debug only | Each hot reload | Reset debug-only caches | Production logic |

### initState and didChangeDependencies in more detail

`StatefulElement._firstBuild` does, in order: `state.initState()`, `state.didChangeDependencies()`, then the first `rebuild`. In `initState`:

- `widget` is available.
- `context` exists (the element is mounted) but subscribing to inherited widgets asserts, because `didChangeDependencies` must be the place where dependency-driven work happens.
- The `State` is also a `TickerProvider` if you mix in `SingleTickerProviderStateMixin` or `TickerProviderStateMixin`, so `AnimationController(vsync: this)` is created here.

`didChangeDependencies` is the place for work that depends on inherited values. Guard it, because it runs again on every dependency change:

```dart
@override
void didChangeDependencies() {
  super.didChangeDependencies();
  final locale = Localizations.localeOf(context);
  if (locale != _lastLocale) {
    _lastLocale = locale;
    _loadLocalizedContent(locale); // Only when the locale really changed.
  }
}
```

### didUpdateWidget

When the parent rebuilds and passes a new `StatefulWidget` instance to the same element, `StatefulElement.update` calls `state.didUpdateWidget(oldWidget)` and then rebuilds. This is where you react to **configuration** changes that state derived from:

```dart
@override
void didUpdateWidget(covariant PulsingRideBadge oldWidget) {
  super.didUpdateWidget(oldWidget);
  if (oldWidget.rideId != widget.rideId) {
    _subscription?.cancel(); // Stream belonged to the old ride.
    _subscription = widget.repository.watchRide(widget.rideId).listen(_onUpdate);
  }
  if (oldWidget.duration != widget.duration) {
    _controller.duration = widget.duration; // Keep the same controller, update config.
  }
}
```

A very common bug is forgetting `didUpdateWidget`: the screen keeps listening to the old id because the subscription was created only in `initState`.

### What setState does internally

```dart
// Simplified from State.setState.
@protected
void setState(VoidCallback fn) {
  assert(() {
    if (_debugLifecycleState == _StateLifecycle.defunct) {
      throw FlutterError('setState() called after dispose(): $this');
    }
    return true;
  }());
  final Object? result = fn() as dynamic;
  assert(() {
    if (result is Future) {
      throw FlutterError('setState() callback argument returned a Future.');
    }
    return true;
  }());
  _element!.markNeedsBuild();
}
```

So `setState`:

1. **Runs your callback synchronously.** The mutation happens immediately; there is no batching of the mutation itself.
2. **Asserts** that the state is not disposed and the callback did not return a `Future`.
3. **Calls `markNeedsBuild()`** on the element. If the element is already dirty this does nothing more, so ten `setState` calls in one event cause **one** rebuild.
4. `markNeedsBuild` sets `dirty = true` and calls `owner.scheduleBuildFor(element)`, which adds the element to the `BuildOwner`'s dirty list and, if this is the first dirty element, triggers `onBuildScheduled`, which ends in `SchedulerBinding.scheduleFrame()`.
5. On the next vsync, `buildScope` rebuilds dirty elements in depth order. Rebuild is **asynchronous relative to `setState`**: the new UI appears on the next frame, not when `setState` returns.

```mermaid
sequenceDiagram
  participant U as Your code
  participant S as State
  participant E as StatefulElement
  participant BO as BuildOwner
  participant SB as SchedulerBinding
  U->>S: setState with callback
  S->>S: run callback, mutate fields
  S->>E: markNeedsBuild
  E->>BO: scheduleBuildFor, add to dirty list
  BO->>SB: scheduleFrame if not already scheduled
  SB-->>BO: next vsync, drawFrame
  BO->>E: rebuild, calls State.build
```

**After dispose.** In debug builds you get "setState() called after dispose()". In release the assert is gone, so your callback runs and then `_element!` throws a null-check error. The usual cause is an async callback (a future, timer or stream) that completes after the screen closed. Fix the cause (cancel subscriptions and timers in `dispose`) and guard async continuations with `if (!mounted) return;`.

**During build.** `markNeedsBuild` asserts "setState() or markNeedsBuild() called during build" when you mark an element dirty while the framework is building and that element is not one that will still be built in this pass. Typical causes are calling `showDialog` or a parent's `setState` inside `build`, or a listener that synchronously fires during a child's `build`. Move the work into an event handler, or defer it with `addPostFrameCallback`.

> [!TRAP]
> "`setState` is async, so the value is not updated right after." The mutation in the callback is synchronous; only the rebuild is deferred to the next frame. Reading the field right after `setState` returns the new value. What you cannot do immediately is read the *rendered* result.

> [!TRAP]
> "`setState(() {})` with the mutation outside is wrong." Functionally it works: what matters is that `markNeedsBuild` is called. Putting the mutation inside the callback is a convention that makes the relationship between the change and the rebuild obvious and keeps the "callback must not be async" assert meaningful.

### deactivate vs dispose, and mounted

`deactivate` means "removed from the tree for now". The element moves to the inactive list. If a `GlobalKey` reinserts it elsewhere in the same frame, `activate` runs and the state continues. At the end of the frame, `finalizeTree` unmounts whatever is still inactive and `dispose` runs.

| | `deactivate` | `dispose` |
|---|---|---|
| Meaning | Removed, may come back this frame | Gone forever |
| Called | Every removal | Once, at end of the frame |
| Release here | Things tied to *position*: for example registrations with an ancestor found through context | Everything: controllers, focus nodes, streams, timers, listeners |
| Context | Still usable for ancestor reads in most cases | Do not use for lookups |

`mounted` is `true` from just before `initState` until `dispose`. It is the correct guard for async continuations inside a `State`. `context.mounted` is the equivalent when you only have a context.

> [!WARNING]
> Every `AnimationController`, `TextEditingController`, `ScrollController`, `FocusNode`, `StreamSubscription`, `Timer` and manually added listener created in a `State` must be disposed or cancelled in `dispose`. An `AnimationController` that is still running and was not disposed keeps its ticker firing, and debug builds report "was disposed with an active Ticker".

### App lifecycle

The `State` lifecycle is per widget. The **app** lifecycle comes from the embedder (Activity and window focus on Android, `UIApplication` and scene state on iOS) and is exposed through `AppLifecycleState`:

| State | Meaning |
|---|---|
| `resumed` | Visible and has input focus |
| `inactive` | Visible but not receiving input: an incoming call overlay, the app switcher, a system dialog, or iOS transitioning to background |
| `hidden` | Not visible (added in Flutter 3.13). On mobile it is reported on the way to `paused` and back; on desktop and web it means minimized or a hidden tab |
| `paused` | Not visible, not responding to input, running in the background. Stop expensive work |
| `detached` | The engine is running without any view attached, for example before the first view or after the view is destroyed |

Transitions are ordered: going to background is `resumed` → `inactive` → `hidden` → `paused`, and returning is `paused` → `hidden` → `inactive` → `resumed`. `AppLifecycleListener` (Flutter 3.13) wraps this and delivers named callbacks for each transition: `onShow`, `onResume`, `onHide`, `onInactive`, `onPause`, `onDetach`, `onRestart`, `onStateChange`, plus `onExitRequested` for desktop quit requests.

The older API is `WidgetsBindingObserver` with `didChangeAppLifecycleState`, registered with `WidgetsBinding.instance.addObserver(this)`. It also delivers metrics changes, locale changes, memory pressure (`didHaveMemoryPressure`) and text scale changes.

```mermaid
flowchart LR
  R["resumed"] --> I["inactive"]
  I --> H["hidden"]
  H --> P["paused"]
  P --> H
  H --> I
  I --> R
  P --> D["detached"]
```

> [!TIP]
> Pause camera previews, location streams, video players and polling in `onHide` or `onPause`, and resume in `onShow` or `onResume`. Persist drafts in `onInactive` or `onHide`, because on iOS a backgrounded app may be suspended or killed without another chance.

### State restoration

Android can kill a backgrounded process to reclaim memory, and iOS can terminate suspended apps. When the user returns, the OS recreates the app and expects it to look as it was. **State restoration** handles this:

- Enable it with `restorationScopeId` on `MaterialApp` or `WidgetsApp` (or a `RootRestorationScope`). iOS also needs a restoration ID on the `FlutterViewController`, set in Xcode in `Main.storyboard`; without it nothing is restored there.
- In a `State`, mix in `RestorationMixin`, give it a `restorationId`, and register `RestorableProperty`s in `restoreState`.
- Built-in properties include `RestorableInt`, `RestorableString`, `RestorableBool`, `RestorableDouble`, `RestorableDateTime`, `RestorableTextEditingController`, and nullable variants. Custom data uses `RestorableValue` or `RestorableProperty` subclasses that convert to and from primitives.
- The data is serialized into the platform's saved instance state (a size-limited bundle), so store **small UI state** such as selected tab, scroll position, form text and ids, not whole data models.
- `Navigator` can restore its route stack when routes are pushed with `restorablePush` and friends; `go_router` supports restoration with a `restorationScopeId` too.

Test it on Android with "Don't keep activities" in developer options, or by killing the backgrounded process with `adb shell am kill <package>`. Swiping the app away from recents is not a test: that discards the saved state.

### AutomaticKeepAliveClientMixin

Lazy lists and `TabBarView`/`PageView` destroy children that scroll out of the cache extent. Their elements unmount and their states are disposed. `AutomaticKeepAliveClientMixin` lets a child ask its nearest `AutomaticKeepAlive` ancestor (which lazy lists insert around each item by default) to keep it alive:

- Mix it into the `State`.
- Override `bool get wantKeepAlive`.
- Call `super.build(context)` at the start of `build` (required; it registers the keep-alive handle).
- Call `updateKeepAlive()` if `wantKeepAlive` changes.

Kept-alive children keep their element, state and render object while off screen, so they cost memory. Use it for a small number of tabs or items with expensive state (a video, a form, a web view), not for every row of a feed.

## Code examples

### A complete, leak-free State

```dart
class RideTracker extends StatefulWidget {
  const RideTracker({super.key, required this.rideId, required this.repository});

  final String rideId;
  final RideRepository repository;

  @override
  State<RideTracker> createState() => _RideTrackerState();
}

class _RideTrackerState extends State<RideTracker> with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;
  StreamSubscription<RideUpdate>? _subscription;
  RideUpdate? _latest;

  @override
  void initState() {
    super.initState(); // Always first.
    _pulse = AnimationController(vsync: this, duration: const Duration(seconds: 1))
      ..repeat(reverse: true);
    _listen();
  }

  void _listen() {
    _subscription = widget.repository.watchRide(widget.rideId).listen((update) {
      if (!mounted) return; // Defensive; cancel in dispose is the real fix.
      setState(() => _latest = update);
    });
  }

  @override
  void didUpdateWidget(covariant RideTracker oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.rideId != widget.rideId || oldWidget.repository != widget.repository) {
      _subscription?.cancel();
      _latest = null; // No setState needed: build runs after didUpdateWidget.
      _listen();
    }
  }

  @override
  void dispose() {
    _subscription?.cancel();
    _pulse.dispose();
    super.dispose(); // Always last.
  }

  @override
  Widget build(BuildContext context) {
    final latest = _latest;
    return FadeTransition(
      opacity: _pulse,
      child: Text(latest == null ? 'Connecting...' : 'ETA ${latest.eta.inMinutes} min'),
    );
  }
}
```

### AppLifecycleListener

```dart
class LocationSharing extends StatefulWidget {
  const LocationSharing({super.key, required this.tracker});

  final LocationTracker tracker; // One app-wide instance, so no didUpdateWidget here.

  @override
  State<LocationSharing> createState() => _LocationSharingState();
}

class _LocationSharingState extends State<LocationSharing> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    widget.tracker.start();
    _lifecycle = AppLifecycleListener(
      onHide: widget.tracker.reduceAccuracy, // Not visible: save battery.
      onShow: widget.tracker.restoreAccuracy,
      onStateChange: (state) => debugPrint('App lifecycle: $state'),
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose(); // Unregisters from WidgetsBinding.
    widget.tracker.stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}
```

### RestorationMixin

```dart
class CheckoutForm extends StatefulWidget {
  const CheckoutForm({super.key});

  @override
  State<CheckoutForm> createState() => _CheckoutFormState();
}

class _CheckoutFormState extends State<CheckoutForm> with RestorationMixin {
  final RestorableTextEditingController _note = RestorableTextEditingController();
  final RestorableInt _step = RestorableInt(0);

  @override
  String get restorationId => 'checkout_form'; // Unique within its restoration scope.

  @override
  void restoreState(RestorationBucket? oldBucket, bool initialRestore) {
    // Register every property; values are read back from the bucket if present.
    registerForRestoration(_note, 'note');
    registerForRestoration(_step, 'step');
  }

  @override
  void dispose() {
    _note.dispose();
    _step.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Text('Step ${_step.value + 1} of 3'),
        TextField(controller: _note.value),
        FilledButton(
          onPressed: () => setState(() => _step.value = (_step.value + 1) % 3),
          child: const Text('Next'),
        ),
      ],
    );
  }
}
```

### Keep-alive tab content

```dart
class FeedTab extends StatefulWidget {
  const FeedTab({super.key});

  @override
  State<FeedTab> createState() => _FeedTabState();
}

class _FeedTabState extends State<FeedTab> with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true; // Keep this tab's State when it is off screen.

  @override
  Widget build(BuildContext context) {
    super.build(context); // Required by the mixin.
    return ListView.builder(
      itemCount: 100,
      itemBuilder: (context, index) => Text('Item $index'),
    );
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Do setup in `build` because it has the context." `build` can run many times per second. Creating a controller or starting a request there leaks resources and causes loops. Setup goes in `initState`, dependency-driven setup in a guarded `didChangeDependencies`, config changes in `didUpdateWidget`.

> [!TRAP]
> "Clean up in `deactivate`." `deactivate` may be followed by `activate` when a `GlobalKey` reparents the widget, so disposing there breaks the reinserted state. Final cleanup belongs in `dispose`.

> [!TRAP]
> "`paused` means the app is about to die." `paused` means not visible and in the background. The OS may later kill the process without any further callback. Persist important state earlier, and use restoration for UI state.

> [!WARNING]
> `super.initState()` must be the first line of `initState` and `super.dispose()` the last line of `dispose`. Mixins such as `TickerProviderStateMixin` and `RestorationMixin` rely on that order.

## Interview questions

### Q1. List the StatefulWidget lifecycle methods in order.

`createState`, `initState`, `didChangeDependencies`, `build`. Then, repeatedly: `didUpdateWidget` (parent gave new config) followed by `build`; `setState` followed by `build`; `didChangeDependencies` (inherited dependency changed) followed by `build`; `reassemble` on hot reload. On removal, `deactivate`; then either `activate` and `build` if reinserted in the same frame via a `GlobalKey`, or `dispose` at the end of the frame.

### Q2. Why is State a separate object from StatefulWidget?

Widgets are immutable and recreated on every parent rebuild. State must survive those rebuilds, so it lives in a separate mutable object created once and held by the element. The element keeps the same `State` as long as the type and key at its position match, and updates `state.widget` to the latest configuration.

### Q3. What does setState actually do?

It runs your callback synchronously, asserts the state is not disposed and the callback is not async, then calls `markNeedsBuild` on the element. That marks it dirty, adds it to the `BuildOwner`'s dirty list and schedules a frame. On the next frame `buildScope` rebuilds dirty elements in depth order. Multiple `setState` calls before the frame result in one rebuild.

### Q4. What happens if you call setState after dispose?

In debug, an assertion error "setState() called after dispose()". In release the assert is stripped and the null element reference makes the call throw a null-check error. It almost always comes from an async callback outliving the widget. Fix by cancelling subscriptions and timers in `dispose` and checking `mounted` after awaits.

### Q5. Why can't you call setState during build?

Because the framework is in the middle of rebuilding dirty elements in a defined order. Marking another element dirty at that point could leave the tree inconsistent within the frame, so `markNeedsBuild` asserts unless the target will still be built in this pass. Move the logic to an event handler, compute the value directly in `build`, or defer with a post-frame callback.

### Q6. When is didChangeDependencies called, and what belongs there?

Right after `initState`, and again whenever an inherited widget this state subscribed to notifies (theme, locale, `MediaQuery` aspect, a provider). It is the right place for work that depends on inherited values, such as loading locale-specific data. Because it can run many times, guard expensive work by comparing with the previous value.

### Q7. When is didUpdateWidget called, and what is a common bug around it?

When the parent rebuilds and supplies a new widget instance with the same type and key, so the element and state are reused. You compare `oldWidget` with `widget` and update anything derived from config. The common bug is creating a subscription from `widget.id` in `initState` only, so when the parent passes a new id the state keeps listening to the old one.

### Q8. What is the difference between deactivate and dispose?

`deactivate` is called whenever the element is removed from the tree, and the state may come back via `activate` if a `GlobalKey` reinserts it in the same frame. `dispose` is called once when the element is permanently unmounted at the end of the frame. Release position-dependent things in `deactivate` and everything else in `dispose`.

### Q9. What does `mounted` mean and when should you check it?

It is true while the state is attached to an element, from before `initState` until `dispose`. Check it after any `await` or in any async callback before calling `setState` or using `context`. `context.mounted` is the equivalent for a bare `BuildContext`.

### Q10. Explain the AppLifecycleState values, including hidden.

`resumed`: visible and focused. `inactive`: visible but not receiving input, such as during a call overlay or app switcher. `hidden`: not visible; on mobile it sits between inactive and paused, on desktop and web it means minimized or a hidden tab. `paused`: in the background. `detached`: the engine runs without a view. Transitions always pass through the intermediate states in order. `AppLifecycleListener` gives named callbacks for each transition.

### Q11. AppLifecycleListener vs WidgetsBindingObserver?

`AppLifecycleListener` (3.13+) is a focused object for lifecycle with per-transition callbacks and exit-request handling; you create it and dispose it, no mixin. `WidgetsBindingObserver` is the older, broader interface that also reports metrics, locale, accessibility, text scale and memory pressure changes; you add and remove it from `WidgetsBinding` yourself. Use the listener for lifecycle and the observer when you need the other events.

### Q12. How does state restoration work and what should you store?

With a `restorationScopeId` on the app, `State`s that mix in `RestorationMixin` register restorable properties in `restoreState`. The framework sends changed values to the engine at the end of the frame, the OS saves them with the app's saved state when it goes to the background, and they are restored after the OS recreates the process. iOS also needs a restoration ID on the view controller. Store small UI state: selected tab, step index, text field content, scroll offsets, ids of open items. Do not store large data or caches; reload those from the repository using the restored ids.

### Q13. A tab loses its scroll position and form input when you switch tabs. What are your options?

`PageStorageKey` on the scrollable restores just the scroll offset. `AutomaticKeepAliveClientMixin` with `wantKeepAlive` keeps the whole tab's state alive while off screen. `IndexedStack` keeps all tabs built, and `go_router`'s `StatefulShellRoute` keeps a navigator per branch. Alternatively lift the form state into a view model that outlives the tab. The trade-off is memory: keep-alive and `IndexedStack` keep every tab's subtree in memory.

> [!SENIOR]
> A strong answer distinguishes three survival scopes: survive a rebuild (keys and correct `didUpdateWidget`), survive leaving the screen or tab (keep-alive, shell routes, or state lifted to a view model or provider), and survive process death (restoration plus persisted domain state). Teams often fix the wrong scope, for example adding keep-alive when the real problem is that state belongs in a view model.

## Recap

- Order: `createState`, `initState`, `didChangeDependencies`, `build`, then `didUpdateWidget`, `setState`, dependency changes, `reassemble`, `deactivate`, `activate`, `dispose`.
- `initState` for setup, guarded `didChangeDependencies` for inherited-value work, `didUpdateWidget` for config changes.
- `setState` runs the callback synchronously and marks the element dirty; the rebuild happens next frame, once.
- `setState` after dispose and during build both assert; guard async work with `mounted`.
- `deactivate` may be undone by `activate`; `dispose` is final and where everything is released.
- App lifecycle: resumed, inactive, hidden, paused, detached; prefer `AppLifecycleListener`.
- Restoration stores small UI state across process death via `RestorationMixin`.
- `AutomaticKeepAliveClientMixin` keeps off-screen list or tab state alive at a memory cost; call `super.build`.
