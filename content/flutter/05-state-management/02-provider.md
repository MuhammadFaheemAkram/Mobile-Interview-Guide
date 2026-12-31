---
title: Provider
summary: How Provider wraps InheritedWidget, the provider types, watch/read/select, lifecycle, common mistakes, and the limits that led to Riverpod.
level: core
tags: [flutter, state-management, provider, changenotifier, dependency-injection]
checked: 2026-12-23
---

## Overview

**Provider** is a thin layer over `InheritedWidget` that adds lifecycle management (lazy creation, automatic disposal), a uniform API for exposing any object to the tree, and ergonomic lookups (`context.watch`, `context.read`, `context.select`). It was the Flutter team's recommended approach for years and is still in a large share of production codebases. The package is effectively in maintenance mode: stable, receiving fixes, but new features go into Riverpod, written by the same author.

Interviewers ask about Provider because it is the most likely thing you will meet in an existing app, because it tests whether you understand `InheritedWidget`, and because "why did Riverpod replace it" is a classic senior question.

## How it works under the hood

Every provider is a widget that inserts an `InheritedElement`-backed node into the tree (internally `_InheritedProviderScope`). The value is created by a **delegate**:

- **`create`** delegates own the object. Provider calls `create` lazily on first read, keeps the instance across rebuilds, and calls `dispose` (for `ChangeNotifierProvider`, the notifier's `dispose`) when the provider leaves the tree.
- **`.value`** delegates do not own the object. They expose an existing instance and never dispose it.

When you call `context.watch<T>()`, Provider calls `dependOnInheritedElement` on the provider's element, so your element becomes a dependent. For a `ChangeNotifierProvider`, the provider listens to the notifier and marks the inherited element as needing to notify; every dependent then rebuilds. `context.read<T>()` uses the non-subscribing lookup. `context.select<T, R>(fn)` registers a dependency with an aspect: on each notification Provider re-runs `fn` and only rebuilds the dependent if the result differs from the previous one. The comparison is `DeepCollectionEquality`: `==` for normal objects, and element by element for lists, sets and maps.

Lookup is by **type**. That is both the simplicity and the weakness: two providers of the same type cannot both be reached from one context, and a missing provider is discovered only at runtime.

```mermaid
flowchart TD
  A["MultiProvider at app root"] --> B["ChangeNotifierProvider of CartModel"]
  B --> C["InheritedElement holds CartModel"]
  C --> D["Widget calls context.watch of CartModel"]
  D --> E["Registered as dependent"]
  F["CartModel.notifyListeners"] --> C
  C --> G["Dependents marked dirty and rebuilt"]
```

## Code examples

### Provider types

| Provider | Exposes | Rebuilds dependents when |
| --- | --- | --- |
| `Provider<T>` | Any object, usually a service or repository | The provider widget is rebuilt with a different value |
| `ChangeNotifierProvider<T>` | A `ChangeNotifier` | `notifyListeners()` is called |
| `ListenableProvider<T>` | Any `Listenable` | The listenable fires |
| `ValueListenableProvider<T>` | The value of a `ValueListenable` | The value changes |
| `FutureProvider<T>` | The result of a `Future`, starting with `initialData` | The future completes |
| `StreamProvider<T>` | The latest event of a `Stream`, starting with `initialData` | The stream emits |
| `ProxyProvider<A, R>` | A value built from other providers | Any dependency changes |
| `ChangeNotifierProxyProvider<A, R>` | A `ChangeNotifier` that depends on other providers | Dependencies change or the notifier notifies |

### Wiring an app

```dart
void main() {
  runApp(
    MultiProvider(
      providers: [
        // Plain object: services and repositories. No notifications.
        Provider<ApiClient>(create: (_) => ApiClient()),
        Provider<AuthService>(create: (context) => AuthService(context.read<ApiClient>())),
        Provider<CartRepository>(
          create: (context) => CartRepository(context.read<ApiClient>()),
        ),
        // Session as a stream: widgets rebuild on auth changes.
        StreamProvider<User?>(
          create: (context) => context.read<AuthService>().userChanges,
          initialData: null,
        ),
        // A ChangeNotifier that needs the session. update runs when User? changes.
        ChangeNotifierProxyProvider<User?, CartModel>(
          create: (context) => CartModel(context.read<CartRepository>()),
          update: (context, user, cart) => cart!..onUserChanged(user),
        ),
      ],
      child: const App(),
    ),
  );
}
```

Order matters: a provider can only read providers declared above it in the list, because `MultiProvider` just nests them.

### A ViewModel and the three lookups

```dart
class CartModel extends ChangeNotifier {
  CartModel(this._repository);

  final CartRepository _repository;
  List<CartItem> _items = const [];
  bool _isSaving = false;
  String? _error;

  List<CartItem> get items => _items;
  bool get isSaving => _isSaving;
  String? get error => _error; // the screen shows this
  // Money in integer minor units, never doubles.
  int get totalCents => _items.fold(0, (sum, item) => sum + item.priceCents * item.quantity);

  void onUserChanged(User? user) {
    if (user == null) {
      _items = const [];
      notifyListeners();
    }
  }

  Future<void> add(CartItem item) async {
    _items = [..._items, item]; // new list, so selectors comparing lists see a change
    _isSaving = true;
    _error = null;
    notifyListeners();
    try {
      await _repository.save(_items);
    } on Exception {
      _items = [for (final i in _items) if (!identical(i, item)) i]; // undo this add only
      _error = 'Could not save your cart';
    } finally {
      _isSaving = false;
      notifyListeners();
    }
  }
}

class CartTotal extends StatelessWidget {
  const CartTotal({super.key});

  @override
  Widget build(BuildContext context) {
    // select: rebuild only when the total changes, not when isSaving flips.
    final cents = context.select<CartModel, int>((cart) => cart.totalCents);
    return Text('Total: ${(cents / 100).toStringAsFixed(2)}');
  }
}

class AddToCartButton extends StatelessWidget {
  const AddToCartButton({super.key, required this.item});
  final CartItem item;

  @override
  Widget build(BuildContext context) {
    final isSaving = context.select<CartModel, bool>((cart) => cart.isSaving);
    return FilledButton(
      // read in a callback: no subscription, always the current instance
      onPressed: isSaving ? null : () => context.read<CartModel>().add(item),
      child: const Text('Add to cart'),
    );
  }
}
```

### Consumer and Selector for scoped rebuilds

`Consumer` and `Selector` are widget forms of `watch` and `select`. They are useful when you need a new `BuildContext` below the provider (for example in the same `build` method that creates it) or want to rebuild only a small part of a large `build`.

```dart
class CartScreen extends StatelessWidget {
  const CartScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Selector<CartModel, int>(
          selector: (_, cart) => cart.items.length,
          builder: (_, count, _) => Text('Cart ($count)'),
        ),
      ),
      body: Consumer<CartModel>(
        // child is built once and passed through on every rebuild
        child: const PromoBanner(),
        builder: (context, cart, child) => ListView(
          children: [
            child!,
            for (final item in cart.items) ListTile(title: Text(item.name)),
          ],
        ),
      ),
    );
  }
}
```

### FutureProvider and the lazy and dispose flags

```dart
FutureProvider<RemoteConfig>(
  create: (context) => context.read<ConfigService>().fetch(),
  initialData: RemoteConfig.defaults(),
  // Without catchError, an error is only reported to FlutterError.onError and
  // the widgets keep initialData. catchError maps it to a value instead.
  catchError: (_, error) => RemoteConfig.defaults(),
  child: const App(),
);

ChangeNotifierProvider<AnalyticsSession>(
  create: (_) => AnalyticsSession(),
  lazy: false, // create immediately at mount, not on first read
  child: const App(),
);
```

## Pitfalls and interview traps

> [!TRAP]
> Using `ChangeNotifierProvider.value(value: CartModel())` inside `build`. Every rebuild creates a new model, the old one is never disposed, and state is lost. Rule: create an object with `create:`; use `.value` only to expose an instance that something else already owns, such as an item in a list or an object passed to a new route.

> [!TRAP]
> Calling `context.read<T>()` in `build` to "avoid rebuilds". The widget shows a stale value because it never subscribes, and Provider 6 gives no error or warning for it. Use `watch` or `select` in `build`, and `read` in callbacks, `initState` side effects, and other one-off accesses.

> [!TRAP]
> `context.watch` inside an `onPressed` callback. It registers a dependency at the wrong time and Provider throws in debug. Inside callbacks, use `read`.

> [!WARNING]
> `ProviderNotFoundException` usually means one of three things: the provider is below the widget that reads it (for example you read in the same `build` that declares it, using the outer context), the provider sits inside one route and a pushed route reads it (routes are siblings under the `Navigator`), or the generic type is wrong (`ChangeNotifierProvider<CartModel>` read as `context.read<ChangeNotifier>()`, or a missing generic that inferred a different type). Fix by moving the provider higher, using `Builder` or `Consumer` for a new context, or passing the instance to the new route with `.value`.

- Two providers of the same type: the closest one wins, the outer one becomes unreachable. Workaround is wrapper types, which is awkward.
- `ProxyProvider` `update` runs every time any dependency changes. If it creates a new object each time, you lose state. Prefer `ChangeNotifierProxyProvider` with an update method on the existing instance.
- Forgetting `listen: false` with the older `Provider.of<T>(context)` in callbacks has the same effect as `watch` in a callback.

## Interview questions

### Q1. How does Provider work internally?

Each provider is a widget backed by an `InheritedElement`. It creates the value lazily through `create` on first access, keeps it across rebuilds, and disposes it when the provider unmounts. `context.watch<T>()` finds the nearest provider of type `T` in O(1) and registers the calling element as a dependent. When the value changes, for example a `ChangeNotifier` calls `notifyListeners`, the provider notifies its dependents and they rebuild. `read` does the same lookup without subscribing. `select` subscribes but filters notifications by comparing the selected value with the previous one.

### Q2. What is the difference between watch, read and select?

- `watch<T>()` returns the value and rebuilds the widget whenever the provider notifies. Use in `build`.
- `read<T>()` returns the value once and never rebuilds. Use in callbacks and one-off logic.
- `select<T, R>(fn)` rebuilds only when the result of `fn(value)` changes. Use in `build` to subscribe to one slice of a larger model.

`Consumer` and `Selector` are the widget equivalents and also give you a fresh `BuildContext`.

### Q3. When do you use create vs the .value constructor?

Use `create` when the provider owns the object's lifecycle: it creates it once and disposes it. Use `.value` when the object already exists and is owned elsewhere, for example an item from a list exposed to a child, or an existing model passed into a pushed route. `.value` never disposes. Creating a new object inside `.value` in `build` is the classic bug: it leaks and resets state on every rebuild.

### Q4. What does lazy: false do and when would you use it?

By default the `create` callback runs the first time something reads the provider. `lazy: false` creates it immediately when the provider mounts. Use it for objects that must start working even if no widget reads them yet: an analytics session, a connectivity listener, a push notification handler. Keep it rare, because eager creation slows startup.

### Q5. Explain ProxyProvider with a real example.

`ProxyProvider` builds a value from other providers and rebuilds it when they change. A typical case: an authenticated `ApiClient` depends on the current `AuthToken`. With `ProxyProvider<AuthToken, ApiClient>`, every token change produces a client with the new token. For stateful objects, use `ChangeNotifierProxyProvider` and update the existing instance in `update` instead of creating a new one, otherwise the notifier's state resets whenever its dependency changes.

### Q6. Why might a widget not rebuild when the model changes?

Common causes: the widget used `read` instead of `watch`; the model mutated a field but never called `notifyListeners`; a `select` returns a mutable list that was mutated in place, so old and new values are the same instance and compare equal; or the widget is reading a different instance than the one being changed (two providers of the same type, or a `.value` provider recreated on rebuild).

### Q7. What causes ProviderNotFoundException and how do you fix it?

The lookup walks up from the given `context` and does not find a provider of that exact type. Typical reasons: the provider is declared in the same `build` method and you used that method's `context`, which is above the provider; the provider is scoped to one route and you read it from a different route or a dialog in another navigator; or the generic type does not match. Fix by lifting the provider above `MaterialApp` if it is app-wide, wrapping the reader in `Builder` or `Consumer`, or passing the instance into the new route with `.value`.

### Q8. How do you test code that uses Provider?

Keep business logic in plain classes (`ChangeNotifier` ViewModels, repositories) and unit test them directly without widgets. For widget tests, wrap the widget under test in the same providers with fakes:

```dart
testWidgets('shows cart total', (tester) async {
  final cart = CartModel(FakeCartRepository());
  addTearDown(cart.dispose);
  await cart.add(const CartItem(name: 'Coffee', priceCents: 300, quantity: 2));

  await tester.pumpWidget(
    ChangeNotifierProvider<CartModel>.value(
      value: cart, // the test owns it, so .value is correct here
      child: const MaterialApp(home: Scaffold(body: CartTotal())),
    ),
  );

  expect(find.text('Total: 6.00'), findsOneWidget);
});
```

There is no global override mechanism like Riverpod's, so you replicate the provider tree in each test or build a shared test harness.

### Q9. What are Provider's main limitations?

- **Runtime errors**: a missing provider is only found at runtime as `ProviderNotFoundException`.
- **Type-based lookup**: only one provider per type is reachable from a given context.
- **BuildContext dependency**: you cannot read providers from places without a context, such as a repository, an isolate, or a background callback, without passing instances manually.
- **Combining providers** with `ProxyProvider` is verbose and order-sensitive.
- **No built-in async state** beyond `FutureProvider` and `StreamProvider` with `initialData`; loading and error handling is manual.
- **Lifecycle tied to widgets**: state is disposed when the widget leaves the tree, and keeping state alive across screens means hoisting providers higher than ideal.

Riverpod was created by the same author specifically to fix these: providers are global declarations resolved by identity, not type; dependencies are read through `ref` with no `BuildContext`; async state is first-class with `AsyncValue`; and overrides make testing and flavors trivial.

### Q10. Should a new project use Provider today?

For a small app or a team new to Flutter, Provider with `ChangeNotifier` ViewModels is still fine and is close to the Flutter team's official MVVM architecture guide. For a large codebase or a long-lived product, I would pick Riverpod or BLoC because Provider is in maintenance mode and its limits show up at scale. For an existing Provider app, I would not rewrite: I would keep it, add structure (ViewModels and repositories), and introduce Riverpod or BLoC feature by feature if a concrete pain justifies it.

> [!SENIOR]
> A senior answer separates "Provider the DI mechanism" from "ChangeNotifier the state container". Many Provider apps are hard to maintain not because of Provider, but because ViewModels became god objects with mutable fields and no tests. Fixing the model layer (immutable state, repositories, Result types) gives most of the benefit of a migration at a fraction of the cost.

### Q11. How does select avoid rebuilds, and what is its cost?

On every notification from the provider, Provider re-runs each `select` callback registered by dependents and compares the new result with the previous one using `DeepCollectionEquality`. Only dependents whose selected value changed are rebuilt. The callback itself runs on every notification, so it must be cheap: selecting `cart.items.where(...).toList()` builds a new list and compares it element by element each time. That does not cause extra rebuilds when the elements are equal, but it costs O(n) per notification. A new object without `==` does rebuild every time. Select primitives or small values with proper equality.

## Recap

- Provider is `InheritedWidget` plus lazy creation, automatic disposal and nice lookups.
- `watch` in `build`, `read` in callbacks, `select` for slices.
- `create` owns and disposes; `.value` only exposes an existing instance.
- `ProxyProvider` and `ChangeNotifierProxyProvider` combine providers; order in `MultiProvider` matters.
- `ProviderNotFoundException`: wrong context, wrong subtree, or wrong type.
- Limits: runtime lookup errors, one per type, needs `BuildContext`, verbose combination.
- Riverpod exists to fix those limits; Provider is in maintenance mode but still common.
