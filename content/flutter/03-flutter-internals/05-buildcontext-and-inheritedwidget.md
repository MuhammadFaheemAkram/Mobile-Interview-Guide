---
title: BuildContext and InheritedWidget
summary: What a context really is, how of(context) lookups work in O(1), dependency registration, InheritedModel aspects, and using context safely across async gaps.
level: advanced
tags: [flutter, buildcontext, inheritedwidget, inheritedmodel, provider, riverpod]
checked: 2026-12-23
---

## Overview

The basket screen reads its `Basket` from Provider without trouble, but the promo code sheet that it opens fails with a `ProviderNotFoundException`.

```dart
// Inside a button on BasketScreen, below ChangeNotifierProvider<Basket>
onPressed: () => showModalBottomSheet<void>(
  context: context,
  builder: (_) => const PromoCodeForm(), // calls context.read<Basket>()
),
```

The sheet lies on top of the basket screen, but in the widget tree it is not inside it. A sheet is a new route, so above it are only the navigator and the app, and the provider sits inside another route. The button's `context` can see the basket. The sheet's own context, ignored here as `_`, cannot.

The same rule decides what `Theme.of(context)`, `MediaQuery.sizeOf(context)`, Provider and Riverpod's container lookup find. The key facts:

- A `BuildContext` **is** the element for the widget currently building, and it only sees what is above it.
- An `InheritedWidget` makes a value available to its whole subtree, found in **constant time**.
- Looking a value up with `dependOn...` **subscribes** the caller to changes; other lookups do not.
- Since Flutter 3.7, a context can tell you whether it is still in the tree with `context.mounted`.

Behind these facts is one idea: **how data flows down the tree and how rebuilds are triggered**. Every state management library builds on it.

## How it works under the hood

### BuildContext is the Element

`abstract class Element extends DiagnosticableTree implements BuildContext`. When the framework calls `build(context)`, it passes the element itself. Everything a context can do is something an element knows:

| Context method | What the element uses |
|---|---|
| `dependOnInheritedWidgetOfExactType<T>()` | Its `_inheritedElements` map plus dependency registration |
| `getInheritedWidgetOfExactType<T>()` | The same map, without registration |
| `findAncestorWidgetOfExactType<T>()` | Walks the `parent` chain |
| `findAncestorStateOfType<T>()` | Walks parents, checking `StatefulElement.state` |
| `findRenderObject()` | Its own or the nearest descendant render object |
| `mounted` | Whether the element has not been unmounted yet |
| `owner` | The `BuildOwner` |

Two consequences matter constantly:

1. **A context only sees ancestors.** `Scaffold.of(context)` searches *above* the element whose context you pass. If you pass the context of the widget that *creates* the `Scaffold`, the search starts above it and fails.
2. **A context dies with its element.** After the element unmounts, using its context is a bug.

### How InheritedWidget lookups are O(1)

Every element carries a reference to an immutable map from type to `InheritedElement`, the `_inheritedElements` map (a persistent hash map in current versions).

- When an ordinary element mounts, it **copies the reference** of its parent's map. No copying of contents, just a pointer.
- When an `InheritedElement` mounts, it takes the parent's map and creates a new version **with itself added** under its widget's runtime type. Because the map is persistent, this shares structure with the parent's map.

So for any element, `_inheritedElements[T]` is the nearest `InheritedElement` of type `T` above it, found in one hash lookup. No tree walk.

```mermaid
flowchart TD
  A["MaterialApp area: map has Theme, MediaQuery"] --> B["InheritedElement for SessionScope"]
  B --> C["Map now: Theme, MediaQuery, SessionScope"]
  C --> D["Deep descendant element"]
  D --> E["dependOnInheritedWidgetOfExactType SessionScope: one hash lookup"]
```

Compare `findAncestorWidgetOfExactType<T>()`: it walks parents one by one, O(depth). Fine occasionally, wasteful in a hot `build`.

### Registering a dependency

`dependOnInheritedWidgetOfExactType<T>({Object? aspect})` does two things:

1. Finds the `InheritedElement` for `T` in the map.
2. Calls `dependOnInheritedElement(ancestor, aspect: aspect)`, which adds the ancestor to the caller's `_dependencies` set and adds the caller to the ancestor's **dependents** map (`ancestor.updateDependencies(this, aspect)`).

When the inherited widget is later replaced by a new instance:

```mermaid
sequenceDiagram
  participant P as Parent rebuild
  participant IE as InheritedElement
  participant D as Dependent element
  P->>IE: update with new widget
  IE->>IE: updateShouldNotify old widget
  alt returns true
    IE->>D: notifyDependent, calls didChangeDependencies
    D->>D: markNeedsBuild
  else returns false
    IE-->>P: dependents untouched
  end
```

- `InheritedElement.updated(oldWidget)` calls `widget.updateShouldNotify(oldWidget)`.
- If true, it calls `notifyClients`, which calls `notifyDependent(oldWidget, dependent)` for each dependent, which calls `dependent.didChangeDependencies()`.
- `Element.didChangeDependencies` calls `markNeedsBuild()`. For a `StatefulElement`, `State.didChangeDependencies` also runs before the next `build`.

Important: dependents are rebuilt **even if a `const` widget or an unchanged parent would otherwise skip them**. The notification bypasses the normal top-down rebuild. That is exactly how `Theme.of(context)` deep inside a `const` subtree still updates when the theme changes.

### Lookups that do not register

| Method | Registers dependency? | Cost | Use it when |
|---|---|---|---|
| `dependOnInheritedWidgetOfExactType<T>()` | Yes | O(1) | In `build` or `didChangeDependencies`, when you must rebuild on change |
| `getInheritedWidgetOfExactType<T>()` | No | O(1) | Reading once, for example in a callback or `initState`-like setup, where rebuilds are not wanted |
| `getElementForInheritedWidgetOfExactType<T>()` | No | O(1) | You need the element itself |
| `findAncestorWidgetOfExactType<T>()` | No | O(depth) | Non-inherited ancestors, rarely |
| `findAncestorStateOfType<T>()` | No | O(depth) | Imperative access to an ancestor's state, as `Navigator.of` and `Scaffold.of` do |
| `findRootAncestorStateOfType<T>()` | No | O(depth) | The outermost match, for example the root navigator |

This is the distinction behind Provider's `context.watch<T>()` (registers) vs `context.read<T>()` (does not), and why Provider's documentation tells you not to call `read` in `build`: the widget would not rebuild when the value changes.

> [!TRAP]
> Calling `dependOnInheritedWidgetOfExactType` (for example `Theme.of(context)`) in `initState` throws, because the element is not fully mounted and dependencies registered there would never trigger `didChangeDependencies` correctly. Do it in `didChangeDependencies` or `build`. Reading without subscribing (`getInheritedWidgetOfExactType`) is allowed, or use `context.read` in Provider.

### updateShouldNotify

```dart
@override
bool updateShouldNotify(SessionScope oldWidget) => session != oldWidget.session;
```

It is called only when the `InheritedWidget` is rebuilt with a **new instance**. Return true only when dependents actually need to rebuild. If the inherited widget holds a mutable object and you mutate it in place, the new instance holds the *same* object, `updateShouldNotify` sees no change, and dependents never rebuild. That is why inherited values should be immutable, or why `InheritedNotifier` exists.

### InheritedModel and aspects

A plain `InheritedWidget` is all or nothing: any change notifies every dependent. **`InheritedModel<T>`** lets dependents subscribe to an **aspect**, and the model decides per dependent whether to notify:

- Dependents call `InheritedModel.inheritFrom<MyModel>(context, aspect: MyAspect.x)`.
- The element records the set of aspects each dependent uses.
- `updateShouldNotifyDependent(oldWidget, Set<T> dependencies)` returns true only if one of *that dependent's* aspects changed.

`MediaQuery` is the famous example. Since Flutter 3.10 it is an `InheritedModel`, and you should use the aspect methods:

| Old way, depends on everything | Aspect way, depends on one field |
|---|---|
| `MediaQuery.of(context).size` | `MediaQuery.sizeOf(context)` |
| `MediaQuery.of(context).padding` | `MediaQuery.paddingOf(context)` |
| `MediaQuery.of(context).viewInsets` | `MediaQuery.viewInsetsOf(context)` |
| `MediaQuery.of(context).platformBrightness` | `MediaQuery.platformBrightnessOf(context)` |
| `MediaQuery.of(context).textScaler` | `MediaQuery.textScalerOf(context)` |

Why it matters: when the keyboard opens, `viewInsets` changes every frame of the keyboard animation. Every widget that called `MediaQuery.of(context)` rebuilds on every one of those frames. Widgets that only called `sizeOf` do not rebuild at all, because `size` did not change.

### InheritedNotifier

**`InheritedNotifier<T extends Listenable>`** is an inherited widget wired to a `Listenable` (`ChangeNotifier`, `ValueNotifier`, `Animation`). Its element listens to the notifier and, when it fires, notifies all dependents, even though the widget instance did not change. This is the minimal "state management" built into Flutter, and it is how a `ChangeNotifier` view model can be exposed to a subtree without any package.

### The "context does not contain" errors

```dart
// Broken: this context is ABOVE the Scaffold.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: FilledButton(
          // Scaffold.of(context) searches above HomeScreen's element: no Scaffold there.
          onPressed: () => Scaffold.of(context).openDrawer(),
          child: const Text('Menu'),
        ),
      ),
      drawer: const Drawer(),
    );
  }
}
```

The `context` belongs to `HomeScreen`'s element, which is the parent of the `Scaffold`. Lookups only search ancestors. Fixes:

1. **`Builder`**: introduces a new element below the `Scaffold`, so its context can see it.
2. **Extract a widget**: the extracted widget's own context is below the `Scaffold`. Usually the cleanest.
3. **Use the right scope**: for snackbars use `ScaffoldMessenger.of(context)`, which is provided by the app, above every scaffold.

The same mistake causes `ProviderNotFoundException` in Provider (creating a provider and reading it with the same context in the same `build`) and "Navigator operation requested with a context that does not include a Navigator" (using the `MaterialApp`'s own context to push a route).

### Context across async gaps

```dart
Future<void> _save() async {
  await repository.save(form);
  // The user may have popped the screen during the await.
  if (!context.mounted) return; // BuildContext.mounted, Flutter 3.7+.
  Navigator.of(context).pop();
}
```

After an `await`, the element may have been unmounted. Using its context then can throw, show a dialog on the wrong screen, or leak. Rules:

- Check `context.mounted` (in a `StatelessWidget` or a function receiving a context) or `mounted` (inside `State`, which checks that the state's element is still attached) **after every await** before using the context.
- Prefer capturing what you need **before** the gap: `final navigator = Navigator.of(context); final messenger = ScaffoldMessenger.of(context);` then use those objects after the await. They stay usable even if this element unmounts. But never `pop()` a captured navigator without a `mounted` check: if the user already left, you would pop the screen below.
- The `use_build_context_synchronously` lint catches most violations.

> [!SENIOR]
> Capturing the navigator or messenger before the await is not just a lint workaround; it states intent. "Show the snackbar on the messenger that was in scope when the user tapped save" is correct even if the screen was popped. Checking `mounted` and silently returning is correct when the follow-up only makes sense for this screen. Choose deliberately.

### How Provider and Riverpod build on InheritedWidget

**Provider** is a thin layer over `InheritedWidget`:

- `InheritedProvider` creates a custom `InheritedElement` that owns the value, its lifecycle (`create`/`dispose`), and for `ChangeNotifierProvider` a listener on the notifier.
- `context.watch<T>()` is a `dependOnInheritedElement` call, so the widget rebuilds on change.
- `context.read<T>()` uses `getElementForInheritedWidgetOfExactType`, no subscription.
- `context.select<T, R>(selector)` registers a dependency with an aspect-like selector; the element compares the selected value and only rebuilds the dependent when it changes.
- Lookups are O(1) because they are inherited-element lookups.

**Riverpod** uses `InheritedWidget` only to **locate the container**:

- `ProviderScope` creates a `ProviderContainer` and exposes it through an inherited widget (`UncontrolledProviderScope`).
- `ConsumerWidget`'s element finds the container from its context (and switches if the scope above it changes), then subscribes to individual providers through the container's own listener system (`ref.watch`), calling `markNeedsBuild` when a watched provider changes.
- State lives in the container, not in the widget tree, which is why Riverpod providers can be read outside widgets, overridden in tests by building a new `ProviderScope`, and give the same value wherever in the tree you read them (unless a nested `ProviderScope` overrides them), unlike Provider, whose values are scoped to subtrees.

## Code examples

### A small app-wide scope with InheritedNotifier

```dart
import 'package:flutter/widgets.dart';

class Session extends ChangeNotifier {
  String? _userId;
  String? get userId => _userId;

  void signIn(String id) {
    _userId = id;
    notifyListeners(); // InheritedNotifier turns this into dependent rebuilds.
  }

  void signOut() {
    _userId = null;
    notifyListeners();
  }
}

class SessionScope extends InheritedNotifier<Session> {
  const SessionScope({super.key, required Session session, required super.child})
      : super(notifier: session);

  /// Subscribes the caller: it rebuilds when the session notifies.
  static Session of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<SessionScope>();
    assert(scope != null, 'No SessionScope above this context');
    return scope!.notifier!;
  }

  /// Reads without subscribing: safe in callbacks and initState-time setup.
  static Session read(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<SessionScope>();
    assert(scope != null, 'No SessionScope above this context');
    return scope!.notifier!;
  }
}

class Greeting extends StatelessWidget {
  const Greeting({super.key});

  @override
  Widget build(BuildContext context) {
    final userId = SessionScope.of(context).userId; // Registers a dependency.
    return Text(userId == null ? 'Signed out' : 'Hello $userId');
  }
}

class SignOutButton extends StatelessWidget {
  const SignOutButton({super.key});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      // No dependency: the button does not rebuild when the session changes.
      onTap: () => SessionScope.read(context).signOut(),
      child: const Text('Sign out'),
    );
  }
}
```

### An InheritedModel with aspects

```dart
enum RideAspect { status, eta }

class RideModel extends InheritedModel<RideAspect> {
  const RideModel({super.key, required this.status, required this.eta, required super.child});

  final String status;
  final Duration eta;

  static String statusOf(BuildContext context) =>
      InheritedModel.inheritFrom<RideModel>(context, aspect: RideAspect.status)!.status;

  static Duration etaOf(BuildContext context) =>
      InheritedModel.inheritFrom<RideModel>(context, aspect: RideAspect.eta)!.eta;

  @override
  bool updateShouldNotify(RideModel oldWidget) =>
      status != oldWidget.status || eta != oldWidget.eta;

  @override
  bool updateShouldNotifyDependent(RideModel oldWidget, Set<RideAspect> dependencies) {
    // Only rebuild a dependent if an aspect IT uses has changed.
    return (dependencies.contains(RideAspect.status) && status != oldWidget.status) ||
        (dependencies.contains(RideAspect.eta) && eta != oldWidget.eta);
  }
}
```

The ETA ticks every few seconds. Widgets that only show status never rebuild for those ticks.

### Builder for a context below the Scaffold

```dart
Scaffold(
  drawer: const Drawer(),
  body: Builder(
    // This context belongs to the Builder's element, which is below the Scaffold.
    builder: (context) => FilledButton(
      onPressed: () => Scaffold.of(context).openDrawer(),
      child: const Text('Menu'),
    ),
  ),
)
```

## Pitfalls and interview traps

> [!TRAP]
> "`BuildContext` is a handle to the widget." It is the element. Widgets are immutable, short-lived configuration; the context is the long-lived node with a position in the tree. That is why it can be invalid after unmount while the widget object is still around.

> [!TRAP]
> "Using `MediaQuery.of(context).size` is fine." It works, but it subscribes to every `MediaQuery` field, so the widget rebuilds on every keyboard animation frame, every text scale change, and so on. Use `MediaQuery.sizeOf(context)`.

> [!TRAP]
> "Mutating the object in an InheritedWidget updates dependents." Only a new widget instance triggers `updateShouldNotify`, and comparing the same mutated object to itself returns false. Use immutable values, or `InheritedNotifier` with a `Listenable`.

> [!WARNING]
> Do not store a `BuildContext` in a field or a service to use later. It ties the service to one element's lifetime and leads to "Looking up a deactivated widget's ancestor is unsafe" errors.

## Interview questions

### Q1. What is a BuildContext?

It is the `Element` of the widget being built. `Element` implements `BuildContext`, so the context knows its position, parent chain, inherited values, dependencies and render object. It is valid only while the element is mounted.

### Q2. How does `Theme.of(context)` find the theme so quickly?

Every element holds a reference to a persistent map from type to the nearest `InheritedElement` of that type. Inherited elements add themselves to a new version of the map they pass down; ordinary elements reuse their parent's map. `Theme.of` calls `dependOnInheritedWidgetOfExactType`, which is a single hash lookup in that map, so it is O(1) regardless of depth.

### Q3. What is the difference between `dependOnInheritedWidgetOfExactType` and `getInheritedWidgetOfExactType`?

Both find the nearest inherited widget in O(1). `dependOn...` also registers the caller as a dependent, so it rebuilds (and `didChangeDependencies` runs) when the inherited widget changes and `updateShouldNotify` returns true. `get...` reads without subscribing. Use `dependOn` in `build`, `get` in callbacks or one-off reads.

### Q4. How does an InheritedWidget change cause dependents to rebuild?

When its parent rebuilds and provides a new instance, the `InheritedElement` calls `updateShouldNotify(oldWidget)`. If true, it calls `didChangeDependencies` on each registered dependent, which marks them dirty. They rebuild in the same frame even if they sit under `const` widgets, because the notification goes directly to them rather than through the normal top-down rebuild.

### Q5. What is InheritedModel and when would you use it?

An inherited widget whose dependents subscribe to aspects. Each dependent registers the aspects it uses, and `updateShouldNotifyDependent` decides per dependent whether any of its aspects changed. Use it when one scope exposes several independently changing values and you want to avoid rebuilding every dependent for every change. `MediaQuery` is the canonical example.

### Q6. Why should you use `MediaQuery.sizeOf(context)` rather than `MediaQuery.of(context).size`?

`MediaQuery.of` depends on the whole `MediaQueryData`, so the widget rebuilds when any field changes, such as `viewInsets` on every frame of the keyboard animation. `sizeOf` depends only on the size aspect, so it rebuilds only when the size changes. It is a free, significant reduction in rebuilds on screens with text input.

### Q7. What is InheritedNotifier?

An `InheritedWidget` bound to a `Listenable`. Its element listens to the notifier and notifies all dependents when it fires, without needing a new widget instance. It is the built-in way to share a `ChangeNotifier` or `ValueNotifier` with a subtree and get rebuilds on change.

### Q8. Why does `Scaffold.of(context)` fail with "does not contain a Scaffold"?

Because the context passed belongs to an element above the `Scaffold`, usually the widget whose `build` creates the `Scaffold`. Lookups only search ancestors. Fix with a `Builder` or by extracting the child into its own widget so its context is below the `Scaffold`, or use `ScaffoldMessenger.of(context)` for snackbars.

### Q9. Why can't you call `Theme.of(context)` in `initState`?

`initState` runs while the element is being mounted, before its dependencies can be safely registered, and the framework asserts. Inherited lookups that subscribe belong in `didChangeDependencies` (which runs right after `initState` and whenever a dependency changes) or `build`. A non-subscribing read is allowed if you only need the value once.

### Q10. How do you safely use a context after an await?

Check `context.mounted` (or `mounted` in `State`) after the await and return if it is false. Or capture the objects you need, such as the `NavigatorState` or `ScaffoldMessengerState`, before the await and use them afterwards (but still check `mounted` before popping, or you may pop the wrong screen). The `use_build_context_synchronously` lint flags unsafe uses.

### Q11. How does Provider use InheritedWidget, and what is the difference between `watch`, `read` and `select`?

Provider wraps values in a custom inherited element that manages creation, disposal and listening. `watch` registers a dependency, so the widget rebuilds when the value notifies. `read` gets the value without a dependency, for callbacks. `select` registers a dependency with a selector, so the widget rebuilds only when the selected part changes. All lookups are O(1) inherited lookups.

### Q12. How is Riverpod's use of InheritedWidget different from Provider's?

Riverpod uses an inherited widget only to find the `ProviderContainer` created by `ProviderScope`. State lives in the container, and widgets subscribe to providers through `ref.watch`, which uses the container's listeners and calls `markNeedsBuild` directly. So Riverpod providers are global declarations independent of tree position (unless a nested `ProviderScope` overrides them), can be read outside widgets, and are overridden in tests with a new `ProviderScope`, while Provider's values are scoped to the subtree where they are inserted.

### Q13. Design question: you need a value available to a whole feature subtree, changing several times per second, read by 200 widgets of which only 10 care about the fast-changing part. How do you avoid rebuilding all 200?

Split the value by rate of change. Options: an `InheritedModel` with aspects so the 190 subscribe only to slow aspects; two separate scopes (slow config and fast stream); or a state management selector (`context.select`, Riverpod `select`, `BlocSelector`) so each widget rebuilds only when its slice changes. For the 10 fast widgets, keep the rebuilding subtree small, for example a `ValueListenableBuilder` around just the text that changes.

> [!SENIOR]
> The underlying principle is "subscribe to the narrowest thing you render". Every state management library offers a version of aspects or selectors because InheritedWidget's all-or-nothing notification does not scale to large screens. Mentioning that `MediaQuery` itself moved to aspects in 3.10 for this reason shows you know the history, not just the API.

## Recap

- `BuildContext` is the element; it only sees ancestors and dies when the element unmounts.
- Inherited lookups are O(1) via a persistent type-to-element map passed down the tree.
- `dependOn...` subscribes, `get...` and `find...` do not; `find...` is O(depth).
- `updateShouldNotify` runs only when a new widget instance arrives; keep inherited values immutable.
- `InheritedModel` adds aspects; use `MediaQuery.sizeOf` and friends.
- `InheritedNotifier` rebuilds dependents when a `Listenable` fires.
- "Does not contain a Scaffold": the context is above it; use `Builder` or extract a widget.
- After an await, check `context.mounted` or capture navigator and messenger first.
- Provider is built on inherited elements; Riverpod only uses one to find its container.
