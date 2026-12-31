---
title: State Fundamentals
summary: Ephemeral vs app state, setState, Listenables, InheritedWidget as the foundation of every solution, immutability, and how to evaluate any state management approach.
level: core
tags: [flutter, state-management, inheritedwidget, changenotifier, valuenotifier, immutability]
checked: 2026-12-23
---

## Overview

Every Flutter state management package is built from a handful of primitives that ship with the framework: `setState`, `Listenable` (`ChangeNotifier`, `ValueNotifier`), and `InheritedWidget`. Interviewers ask about these because a candidate who understands them can reason about any library, debug rebuild storms, and explain why a package behaves the way it does.

**State** is any data that can change over the lifetime of the app and that the UI depends on. The Flutter docs split it into two kinds:

- **Ephemeral state** (also called UI or local state): owned by one widget, nobody else needs it. The selected tab in a `BottomNavigationBar`, whether a password field is obscured, the current page of a `PageView`, an animation's progress.
- **App state** (shared state): needed by many parts of the tree, often survives navigation, sometimes persisted. The signed-in user, the cart, feature flags, a cached list of rides.

There is no hard rule for which is which. The test is: who else needs to read or change this, and does it need to outlive the widget? A senior answer also adds a third category that matters in real apps: **server state**, which is a cache of data owned by a backend and needs loading, error, refresh and invalidation semantics.

## How it works under the hood

### Unidirectional data flow

Flutter's UI is a function of state: `UI = f(state)`. Data flows down the tree through constructor arguments and inherited widgets. Events flow up through callbacks. State changes in one place, then the framework rebuilds the parts of the tree that depend on it.

```mermaid
flowchart LR
  S["State"] --> B["build method"]
  B --> U["Widget tree on screen"]
  U --> E["User event"]
  E --> H["Handler or callback"]
  H --> S
```

This one-way loop is why Flutter apps are easier to reason about than two-way binding systems: there is exactly one place a value is written, and the UI never mutates the model directly.

### What setState actually does

`setState(fn)` runs `fn` synchronously, then calls `_element.markNeedsBuild()`. That adds the `StatefulElement` to the `BuildOwner`'s dirty list and asks the engine for a new frame. On the next frame, the build phase rebuilds the dirty elements in depth order. `setState` does not rebuild immediately and does not rebuild the whole screen: it rebuilds that element's subtree, and child elements whose widget configuration is identical (same instance, typically `const`) are skipped.

Key consequences:

- Calling `setState` five times in one event handler still produces one rebuild in the next frame.
- The closure should only mutate fields. Doing async work inside it is a bug, and the framework asserts if the closure returns a `Future`.
- Calling `setState` after `dispose` throws, which is why you check `mounted` after an `await`.

### Lifting state up

When two siblings need the same data, move the state to their closest common ancestor, pass the value down, and pass callbacks down so children can request changes. This is the React term and the right first move before reaching for a package. The cost is **prop drilling**: intermediate widgets have to accept and forward parameters they do not use. That pain is what `InheritedWidget` solves.

### Listenable, ChangeNotifier and ValueNotifier

`Listenable` is a tiny interface: `addListener` and `removeListener`. Two implementations matter:

- **`ChangeNotifier`** holds a list of `VoidCallback` listeners and calls them all in `notifyListeners()`. Internally the listeners are kept in a plain array; a listener removed during dispatch is nulled out and the array is compacted afterwards, so adding and removing while notifying is safe and dispatch stays O(n). It does not say *what* changed, so every listener does its own work on every notification.
- **`ValueNotifier<T>`** is a `ChangeNotifier` holding one `value`. The setter only notifies when the new value is not `==` to the old one. For mutable objects (a `List` you `add` to), mutating in place does not notify because the reference is unchanged.

The cost model of `notifyListeners()` is: every listener runs, and every listener that is a widget marks itself dirty. One coarse `ChangeNotifier` with 40 listeners and a high-frequency field (a timer, a scroll offset) can rebuild far more than intended. The fix is granularity: split the notifier, use `ValueNotifier`s for hot fields, or select the slice you care about.

`ValueListenableBuilder<T>` and `ListenableBuilder` subscribe to a listenable and rebuild only their `builder`. Both accept a `child` that is built once and passed back in, so expensive subtrees that do not depend on the value are not rebuilt.

### InheritedWidget: the foundation

**`InheritedWidget`** makes a value available to every descendant in O(1) and lets descendants subscribe to changes. Every element has a map of the inherited widgets above it (`_inheritedElements`, keyed by type), so lookup does not walk the tree.

- `context.dependOnInheritedWidgetOfExactType<T>()` returns the nearest `T` *and registers the calling element as a dependent*.
- `context.getInheritedWidgetOfExactType<T>()` returns it without registering.
- When the inherited widget is rebuilt with a new instance, the framework calls `updateShouldNotify(oldWidget)`. If it returns `true`, every registered dependent gets `didChangeDependencies` and is marked dirty.

`Theme.of`, `MediaQuery.of` and `Provider.of` are all built on this. (`Navigator.of` is not: it walks up the ancestors to find a `NavigatorState` and registers no dependency.) `MediaQuery.sizeOf(context)` exists because `MediaQuery` is an `InheritedModel`: it lets dependents subscribe to one aspect (size) instead of the whole object, so a keyboard opening (which changes `viewInsets`) does not rebuild widgets that only read the size.

`InheritedWidget` is immutable, so it cannot hold changing state by itself. The pattern is to pair it with a `StatefulWidget` that rebuilds it with a new value, or use **`InheritedNotifier<T extends Listenable>`**, which listens to a notifier and notifies dependents whenever the notifier fires. Provider's `ChangeNotifierProvider` is essentially an `InheritedNotifier` plus lifecycle management.

### Immutable state and copyWith

Most modern solutions (Riverpod, BLoC, the official MVVM guide with Result types) favour **immutable state**: a new object for every change. Benefits:

- Change detection is cheap and correct: compare with `==` or even `identical`.
- No accidental mutation from another part of the app.
- Easy undo, time-travel debugging, logging of before/after.
- Old snapshots stay valid: nothing can change them behind the back of whoever holds them.

The cost is allocation and boilerplate (`copyWith`, `==`, `hashCode`). `freezed` generates these, plus sealed unions and JSON support. With Dart 3 records and sealed classes, small states can be written by hand without codegen.

## Code examples

### setState with a mounted check

```dart
class FavoriteButton extends StatefulWidget {
  const FavoriteButton({super.key, required this.onToggle});

  // Callback lets the parent own persistence; this widget owns the busy flag.
  final Future<void> Function(bool isFavorite) onToggle;

  @override
  State<FavoriteButton> createState() => _FavoriteButtonState();
}

class _FavoriteButtonState extends State<FavoriteButton> {
  bool _isFavorite = false;
  bool _busy = false;

  Future<void> _toggle() async {
    setState(() {
      _busy = true;
      _isFavorite = !_isFavorite; // optimistic update
    });
    try {
      await widget.onToggle(_isFavorite);
    } catch (_) {
      if (!mounted) return; // the widget may be gone after the await
      setState(() => _isFavorite = !_isFavorite); // roll back
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return IconButton(
      onPressed: _busy ? null : _toggle,
      icon: Icon(
        _isFavorite ? Icons.favorite : Icons.favorite_border,
        color: _isFavorite ? colors.error : colors.onSurfaceVariant,
      ),
    );
  }
}
```

### ValueNotifier for a hot field

```dart
class PlayerControls extends StatefulWidget {
  const PlayerControls({super.key});

  @override
  State<PlayerControls> createState() => _PlayerControlsState();
}

class _PlayerControlsState extends State<PlayerControls> {
  // Position changes 60 times a second; isolate it from the rest of the screen.
  final _position = ValueNotifier<Duration>(Duration.zero);

  @override
  void dispose() {
    _position.dispose(); // always dispose notifiers you create
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        const ExpensiveArtwork(), // not rebuilt when position changes
        ValueListenableBuilder<Duration>(
          valueListenable: _position,
          // child is built once and handed back on every rebuild
          child: const Icon(Icons.timer_outlined),
          builder: (context, position, child) => Row(
            children: [child!, Text(position.toString())],
          ),
        ),
      ],
    );
  }
}

class ExpensiveArtwork extends StatelessWidget {
  const ExpensiveArtwork({super.key});
  @override
  Widget build(BuildContext context) => const Placeholder(fallbackHeight: 200);
}
```

### A minimal store with InheritedNotifier

This is roughly what Provider does for you, and writing it once is the best way to explain Provider in an interview.

```dart
class CartModel extends ChangeNotifier {
  final List<String> _items = [];

  List<String> get items => List.unmodifiable(_items);
  int get count => _items.length;

  void add(String item) {
    _items.add(item);
    notifyListeners(); // tells InheritedNotifier to notify dependents
  }
}

class CartScope extends InheritedNotifier<CartModel> {
  const CartScope({super.key, required CartModel cart, required super.child})
      : super(notifier: cart);

  // Subscribing lookup: the caller rebuilds when the cart notifies.
  static CartModel of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<CartScope>();
    assert(scope != null, 'No CartScope found in context');
    return scope!.notifier!;
  }

  // Non-subscribing lookup for event handlers.
  static CartModel read(BuildContext context) =>
      context.getInheritedWidgetOfExactType<CartScope>()!.notifier!;
}

class CartBadge extends StatelessWidget {
  const CartBadge({super.key});

  @override
  Widget build(BuildContext context) {
    final count = CartScope.of(context).count; // registers a dependency
    return Badge(label: Text('$count'), child: const Icon(Icons.shopping_cart));
  }
}
```

The owner of `CartModel` must be a `StatefulWidget` that creates it in `initState` and disposes it in `dispose`. That lifecycle bookkeeping is exactly what `ChangeNotifierProvider` adds.

### Immutable state with a sealed class and copyWith

```dart
sealed class ProfileState {
  const ProfileState();
}

final class ProfileLoading extends ProfileState {
  const ProfileLoading();
}

final class ProfileLoaded extends ProfileState {
  const ProfileLoaded({required this.name, required this.isEditing});

  final String name;
  final bool isEditing;

  ProfileLoaded copyWith({String? name, bool? isEditing}) => ProfileLoaded(
        name: name ?? this.name,
        isEditing: isEditing ?? this.isEditing,
      );

  @override
  bool operator ==(Object other) =>
      other is ProfileLoaded && other.name == name && other.isEditing == isEditing;

  @override
  int get hashCode => Object.hash(name, isEditing);
}

final class ProfileFailed extends ProfileState {
  const ProfileFailed(this.message);
  final String message;
}

// Exhaustive switch: adding a new subclass is a compile error until handled.
Widget buildProfile(ProfileState state) => switch (state) {
      ProfileLoading() => const CircularProgressIndicator(),
      ProfileLoaded(:final name) => Text(name),
      ProfileFailed(:final message) => Text('Error: $message'),
    };
```

The same thing with `freezed` (since version 3, classes must be declared `abstract` or `sealed`):

```dart
@freezed
sealed class ProfileState with _$ProfileState {
  const factory ProfileState.loading() = ProfileLoading;
  const factory ProfileState.loaded({required String name, @Default(false) bool isEditing}) =
      ProfileLoaded;
  const factory ProfileState.failed(String message) = ProfileFailed;
}
```

> [!NOTE]
> A `copyWith` that uses `??` cannot set a nullable field back to `null`. Freezed handles this with a sentinel value; hand-written versions need a wrapper or a separate `clearX` flag.

## Pitfalls and interview traps

> [!TRAP]
> "setState rebuilds the whole screen." It marks one element dirty. That element's `build` runs, and children are reconciled. Children whose widget instance is identical (for example `const`) are skipped entirely. The real problem is calling `setState` high in the tree, so the dirty subtree is large.

> [!TRAP]
> Mutating a list inside a `ValueNotifier<List<T>>` does not notify, because the setter compares old and new references. Either assign a new list (`notifier.value = [...notifier.value, item]`) or call `notifyListeners()` from a subclass. The same `==` filter catches people in Riverpod and BLoC: emitting the same mutated instance is ignored.

> [!TRAP]
> Calling `context.dependOnInheritedWidgetOfExactType` inside `initState` fails a debug assertion, because `initState` runs only once and would not run again when the inherited value changes. Use `didChangeDependencies`, or read without subscribing.

> [!WARNING]
> Forgetting to dispose a `ChangeNotifier`, `ValueNotifier`, `TextEditingController` or `AnimationController` you created can leak: a running ticker, or anything longer-lived that it registered with, keeps it and its listeners alive. Notifiers passed in from outside must not be disposed by the widget that received them.

- Calling `notifyListeners()` during `build` triggers "setState() or markNeedsBuild() called during build". Schedule it after the frame or restructure so the change happens in an event handler.
- Deriving state and storing it separately (for example storing `total` next to `items`) creates two sources of truth. Compute derived values in a getter or a selector.
- Putting ephemeral UI state (a `TextEditingController`, a focus node, a tab index) in a global store couples it to app lifetime and complicates tests.

## Interview questions

### Q1. What is the difference between ephemeral state and app state? Give examples.

Ephemeral state belongs to one widget and nothing else needs it: the current tab, a checkbox's local toggle, an animation's progress. `setState` in a `StatefulWidget` is the right tool. App state is shared across screens or must survive navigation: the session, cart, settings, cached server data. That goes in a state management layer above the widgets that need it.

The boundary moves over time. A filter that starts as local state becomes app state when a second screen needs it. A senior answer also separates server state (cached remote data with loading, error and staleness) from client state, because they need different tooling: server state needs refresh and invalidation, client state needs persistence and undo.

### Q2. Walk me through what happens when you call setState.

The callback runs synchronously and mutates fields. Then the framework calls `markNeedsBuild` on the element, which adds it to the `BuildOwner` dirty list and schedules a frame if one is not already scheduled. On the next vsync, `buildScope` sorts dirty elements by depth and rebuilds each. `build` returns a new widget subtree, and `updateChild` reconciles it with the existing elements: same runtime type and key means update in place; identical widget instance means skip. Only changed render objects are marked for layout or paint.

So multiple `setState` calls in one handler coalesce into one rebuild, and the cost depends on how big the subtree under that `State` is.

### Q3. When would you lift state up and when would you stop?

Lift state to the closest common ancestor when two or more widgets need to read or change it. Pass the value down and callbacks up. Stop when the drilling goes through several layers of widgets that do not use the data, or when the state needs to outlive the screen. At that point, expose it through an `InheritedWidget`-based mechanism (Provider, Riverpod, BLoC) instead. A good rule: more than two levels of pure forwarding is a smell.

### Q4. ValueNotifier vs ChangeNotifier: when do you use each?

`ValueNotifier<T>` holds one value and notifies only when the new value is not equal to the old one. Use it for a single, independent field, especially a high-frequency one like a slider value, a scroll-linked opacity, or a download progress. `ChangeNotifier` holds any number of fields and notifies explicitly with `notifyListeners()`. Use it for a cohesive model with methods, such as a ViewModel.

The trade-off: `ChangeNotifier` is coarse. Every listener reacts to every notification, even if the field it cares about did not change. Several `ValueNotifier`s, or a selector on top of a `ChangeNotifier`, give finer rebuilds.

### Q5. Explain how InheritedWidget works and why lookups are O(1).

Each `Element` holds a map from type to the nearest `InheritedElement` above it, set when the element mounts. Normal elements reuse the parent's map; an inherited element adds itself, and because the map is a persistent (structure-sharing) hash map, that does not copy it. `dependOnInheritedWidgetOfExactType<T>` is a hash lookup in that map, so its cost does not grow with tree depth in practice. The lookup then registers the caller among the inherited element's dependents.

When the inherited widget is replaced, `updateShouldNotify(oldWidget)` decides whether to notify. If it returns `true`, every dependent's `didChangeDependencies` runs and it is marked dirty. This is how `Theme.of(context)` rebuilds exactly the widgets that read the theme. `InheritedModel` refines this with aspects so dependents can subscribe to part of the data, which is why `MediaQuery.sizeOf(context)` is preferred to `MediaQuery.of(context).size`.

### Q6. What is InheritedNotifier and how does it relate to Provider?

`InheritedNotifier<T extends Listenable>` is an `InheritedWidget` that listens to a `Listenable` and notifies its dependents whenever the listenable fires, without the widget itself being rebuilt with a new value. It removes the need to pair an `InheritedWidget` with a `StatefulWidget` that calls `setState`.

`ChangeNotifierProvider` is conceptually an `InheritedNotifier` plus lifecycle (create lazily, dispose automatically), plus convenient read, watch and select APIs. Knowing this lets you explain Provider's behaviour, such as why `context.watch` must be called in `build`.

### Q7. Why do most modern solutions prefer immutable state?

Because change detection becomes trivial and reliable. If every change produces a new object, `==` or `identical` tells you whether to rebuild, and selectors can compare slices. It also prevents a class of bugs where one part of the app mutates an object another part is holding, makes logs and devtools show clear before and after states, and lets you keep old states for undo.

The cost is allocations and boilerplate. The allocations are cheap in Dart's generational GC for typical UI state. Boilerplate is handled by `freezed`, or by hand with sealed classes and records for small states. For large collections, use persistent collections or keep the collection in a database and expose a query stream instead.

### Q8. Where should state live?

As low as possible, as high as necessary. Start with the widget that uses it. Move it up when siblings need it. Move it out of the widget tree into a scoped provider or bloc when it must survive navigation or be tested without UI. Move it into a repository or database when it represents server or persisted data, so the UI observes it rather than owns it.

A useful check is lifetime: state should be owned by the thing with the same lifetime. A form's draft lives with the form screen. A session lives with the app. Cached rides live with the repository. Mismatched lifetimes cause either leaks (too long) or lost data (too short).

### Q9. How do you avoid rebuilding a large subtree when only one value changes?

Several levers, in order of preference:

- Push the state down so the `StatefulWidget` that changes is small.
- Wrap only the dependent part in a `ValueListenableBuilder`, `ListenableBuilder`, `Consumer`, `BlocBuilder` or similar, and pass static parts as the `child` parameter.
- Use selection: `context.select`, `ref.watch(p.select(...))`, `BlocSelector`, so the widget only rebuilds when the slice changes.
- Make static subtrees `const` so the framework short-circuits them.
- Split one coarse notifier into several focused ones.

Then measure with the DevTools rebuild counts and the performance overlay rather than guessing.

### Q10. You inherit an app that uses one giant ChangeNotifier for everything. What problems do you expect and how do you fix it?

Expect rebuild storms (every notification rebuilds every listener), hidden coupling between unrelated features, hard-to-test logic mixed with UI concerns, and race conditions where async methods write to shared fields. Fix incrementally: first add selectors at the hottest consumers to stop the bleeding. Then split by feature into focused ViewModels or notifiers, each with immutable state objects. Move data fetching into repositories. Add tests around each extracted unit before moving the next. Do not rewrite everything in one PR; strangle the god object feature by feature.

### Q11. How do you evaluate a state management solution for a team?

I look at seven criteria:

| Criterion | Question to ask |
| --- | --- |
| Testability | Can I test logic without widgets and swap dependencies easily? |
| Rebuild granularity | Can a widget subscribe to a slice, not the whole state? |
| Boilerplate | How much code per feature, and is codegen required? |
| Dependency injection | Does it provide scoping and overrides, or do I need get_it? |
| Async support | Are loading, error and refresh first-class? |
| Tooling | DevTools integration, logging hooks, lint rules |
| Team scale | Does it enforce structure, or rely on discipline? Hiring pool and docs? |

There is no universal winner. A small app with a solo developer is fine with Provider or the official MVVM guide. A large team benefits from the structure BLoC enforces or the compile-time safety and DI of Riverpod. I also weigh maintenance health and migration cost.

> [!SENIOR]
> A senior answer turns the criteria into evidence. Build the same realistic feature (paginated list, error and retry, an optimistic update, tests) in the two strongest candidates, compare lines of code, test effort and rebuild counts in DevTools, and record the decision in an architecture decision record. The record matters as much as the choice: two years later, it tells new team members why the app looks the way it does and what would justify changing it.

### Q12. What is the difference between getInheritedWidgetOfExactType and dependOnInheritedWidgetOfExactType?

Both find the nearest inherited widget of a type. `depend...` also registers the caller as a dependent, so the caller rebuilds when the inherited widget notifies. `get...` does not register. Use `depend...` in `build` when the output depends on the value. Use `get...` (or Provider's `read`) in event handlers where you need the current value once and do not want to rebuild. Using the subscribing form in callbacks is wasteful; using the non-subscribing form in `build` gives stale UI.

## Problem solving

### Problem 1: Shared counter without packages

Two sibling widgets, `CounterLabel` and `IncrementButton`, live in different branches of the tree. Share a counter between them without any package and without rebuilding the `Scaffold`.

#### Solution

```dart
class CounterScope extends InheritedNotifier<ValueNotifier<int>> {
  const CounterScope({super.key, required super.notifier, required super.child});

  static ValueNotifier<int> of(BuildContext context, {bool listen = true}) {
    final scope = listen
        ? context.dependOnInheritedWidgetOfExactType<CounterScope>()
        : context.getInheritedWidgetOfExactType<CounterScope>();
    return scope!.notifier!;
  }
}

class CounterPage extends StatefulWidget {
  const CounterPage({super.key});
  @override
  State<CounterPage> createState() => _CounterPageState();
}

class _CounterPageState extends State<CounterPage> {
  final _counter = ValueNotifier<int>(0); // owned here, so disposed here

  @override
  void dispose() {
    _counter.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // CounterPage itself never rebuilds when the counter changes.
    return CounterScope(
      notifier: _counter,
      child: const Scaffold(
        body: Center(child: CounterLabel()),
        floatingActionButton: IncrementButton(),
      ),
    );
  }
}

class CounterLabel extends StatelessWidget {
  const CounterLabel({super.key});
  @override
  Widget build(BuildContext context) => Text('${CounterScope.of(context).value}');
}

class IncrementButton extends StatelessWidget {
  const IncrementButton({super.key});
  @override
  Widget build(BuildContext context) => FloatingActionButton(
        // listen: false, because the button does not display the value
        onPressed: () => CounterScope.of(context, listen: false).value++,
        child: const Icon(Icons.add),
      );
}
```

Only `CounterLabel` rebuilds. The button does not subscribe, and the `const` `Scaffold` is skipped.

## Recap

- Ephemeral state uses `setState`; app state goes above the widgets that need it; server state needs caching semantics.
- `setState` marks one element dirty and coalesces into the next frame; cost depends on subtree size.
- `ChangeNotifier` is coarse (all listeners on every notify); `ValueNotifier` filters with `==`.
- `InheritedWidget` gives O(1) lookup and dependency tracking; `updateShouldNotify` decides who rebuilds.
- `InheritedNotifier` plus lifecycle is the core of Provider.
- Prefer immutable state with `copyWith`, sealed classes and exhaustive `switch`.
- Use `child` parameters, `const`, and selection to keep rebuilds narrow.
- Place state with the owner that has the same lifetime.
- Evaluate solutions on testability, granularity, boilerplate, DI, async, tooling and team scale.
