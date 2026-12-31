---
title: Mixins, Extensions & Extension Types
summary: Mixin linearization and method resolution, on constraints, extension methods and their static dispatch, zero-cost extension types, and how Flutter uses all three.
level: advanced
tags: [dart, mixins, linearization, extensions, extension-types, flutter]
checked: 2026-12-23
---

## Overview

Dart gives you three ways to add behaviour to a type without classic inheritance:

- **Mixins** add members to a class through `with`, using a deterministic linearization so there is no diamond problem.
- **Extension methods** add members to an existing type you do not own, resolved **statically** at compile time.
- **Extension types** (Dart 3.3) wrap an existing representation in a new static type with **zero runtime cost**.

All three show up in Flutter code: `SingleTickerProviderStateMixin`, `context.colorScheme`-style extensions, and extension types underneath `dart:js_interop`. Interviewers love the mixin ordering question ("a class extends A and mixes in B and C, all define `m()`; which one runs?"), the abstract class versus mixin comparison, and the static dispatch trap of extensions on `dynamic`.

## How it works under the hood

### Mixin application and linearization

A **mixin** is a reusable bundle of members that can be applied to a class. `mixin Logging { ... }` declares one; `class Service extends Base with Logging, Caching` applies them.

The compiler does not merge members into one class. It **linearizes**: each mixin application creates a new anonymous intermediate class whose superclass is the previous one.

```mermaid
flowchart LR
  O["Object"] --> A["A"]
  A --> AB["A with B"]
  AB --> ABC["A with B with C"]
  ABC --> D["D"]
```

For `class D extends A with B, C`, the superclass chain is `D -> (A with B with C) -> (A with B) -> A -> Object`. Method lookup walks this chain from the most specific class upward, so:

1. A member declared in `D` itself wins.
2. Otherwise the **last** mixin in the `with` list (`C`) wins.
3. Then earlier mixins (`B`), then the superclass (`A`).
4. `super.m()` inside a mixin calls the **next class up the chain**, which depends on where the mixin was applied, not on where it was declared.

This is why Dart has no diamond problem: there is always exactly one linear chain, and the order of the `with` clause decides it. `implements` does not participate in lookup at all, because it inherits no code.

### `on` constraints

`mixin Tracking on BaseScreen` restricts the mixin to classes whose **superclass** is a subtype of `BaseScreen`. Writing `implements BaseScreen` on the class itself is not enough. Two benefits:

- The mixin can call `BaseScreen` members and `super` methods with full type safety.
- Misuse is a compile error instead of a runtime surprise.

Flutter's `SingleTickerProviderStateMixin<T extends StatefulWidget> on State<T>` uses exactly this: it needs `State`'s lifecycle (`dispose`, `context`, `mounted`) to manage its ticker.

### Mixin versus abstract class versus interface

| Aspect | `mixin` | `abstract class` | Interface (`implements`, or `abstract interface class`) |
| --- | --- | --- | --- |
| Purpose | Reuse behaviour across unrelated classes | Share base state and behaviour with a family | Define a contract |
| How applied | `with` (many allowed) | `extends` (only one) | `implements` (many allowed) |
| Inherits code | Yes | Yes | No |
| Constructors | No | Yes | Not relevant to implementers |
| Can be instantiated | No | No | No (if abstract) |
| Can restrict host type | Yes, with `on` | Not applicable | Not applicable |
| Relationship | "can do" / "has capability" | "is a" | "behaves like" |
| Conflict resolution | Linearization, last mixin wins | Single chain | Implementer writes everything |

A **`mixin class`** (Dart 3) is a declaration usable both with `extends` and with `with`. Since Dart 3.0 a plain `class` can no longer be used as a mixin from libraries on language version 3.0 or later; the author must opt in with `mixin` or `mixin class`.

### Extension methods

`extension StringCasing on String { String get capitalized => ... }` lets you call `'hello'.capitalized`. The compiler rewrites that call into a static function call with the receiver as an argument. Consequences:

- **Static dispatch**: the extension is chosen from the receiver's **static** type. On a `dynamic` receiver, extensions are never considered, so the call fails at runtime with `NoSuchMethodError`.
- **Instance members win**: if the type already has a member with that name, the extension is ignored.
- **No new state**: extensions cannot add instance fields. They can have static members, getters, operators and generic type parameters.
- **Scope**: an extension is available only where its library is imported. Unnamed extensions are usable only in the declaring library.
- **Conflicts**: if two imported extensions add the same member to the same type and neither is more specific, the call is a compile error. Resolve with `import ... hide StringCasing`, or call the extension explicitly: `StringCasing('x').capitalized`.
- **Nullable receivers**: `extension on String?` can be called on a null value; inside, `this` may be null and does not get promoted.

### Extension types (Dart 3.3)

An **extension type** declares a new static type over an existing **representation type**:

```dart
extension type UserId(String value) {}
```

At compile time, `UserId` and `String` are different types: you cannot pass a `String` where a `UserId` is expected. At runtime the wrapper **does not exist**: a `UserId` is just the `String`, so there is no allocation, no indirection and no extra GC pressure.

- `implements String` makes all `String` members available on the extension type, and makes it a subtype of `String`.
- Without `implements`, only the members you declare (plus `Object`'s, such as `toString`) are visible, so you can expose a deliberately narrow API.
- Because the type is erased, `is` and `as` checks see the representation type. `(someString as Object) is UserId` is true for any string. Extension types give **compile-time** safety, not runtime safety.
- `dart:js_interop` types such as `JSObject` and `JSString` are extension types, which is how modern web interop is zero-cost.

| Option | Compile-time distinct type | Runtime cost | Runtime `is` distinguishes it | Can restrict API |
| --- | --- | --- | --- | --- |
| `typedef UserId = String;` | No, just an alias | None | No | No |
| `extension type UserId(String value)` | Yes | None | No | Yes |
| `final class UserId { final String value; }` | Yes | One object per value | Yes | Yes |

## Code examples

### The classic ordering question

```dart
class A {
  void m() => print('class a');
}

mixin B {
  void m() => print('mixin class b');
}

mixin C {
  void m() => print('mixin class c');
}

class D extends A with B, C {
  @override
  void m() {
    print('m of d');
    super.m(); // next in the chain: C
  }
}

void main() {
  D().m();
  // m of d
  // mixin class c
}
```

`D` declares `m`, so it runs first. `super.m()` goes to `A with B with C`, which got `m` from `C`, the last mixin. `B` and `A` are never reached, because `C.m` does not call `super`.

### Cooperative mixins with on and super

```dart
abstract class Handler {
  void handle(String request) => print('core handles $request');
}

mixin Logging on Handler {
  @override
  void handle(String request) {
    print('log: $request');
    super.handle(request); // safe: `on Handler` guarantees a super implementation
  }
}

mixin Auth on Handler {
  @override
  void handle(String request) {
    print('auth check');
    super.handle(request);
  }
}

class ApiHandler extends Handler with Logging, Auth {}

void main() {
  ApiHandler().handle('/orders');
  // auth check
  // log: /orders
  // core handles /orders
}
```

The last mixin (`Auth`) runs first and each `super` call moves one step up the chain. Swapping the `with` order to `with Auth, Logging` logs before authenticating. Order is behaviour, which makes this a lightweight middleware pipeline.

### A mixin class

```dart
mixin class Disposable {
  final _callbacks = <void Function()>[];

  void onDispose(void Function() cb) => _callbacks.add(cb);

  void disposeAll() {
    for (final cb in _callbacks.reversed) {
      cb();
    }
    _callbacks.clear();
  }
}

class Session extends Disposable {} // used as a superclass
class SearchViewModel with Disposable {} // used as a mixin
```

### Flutter mixins in practice

```dart
class PulseDot extends StatefulWidget {
  const PulseDot({super.key});

  @override
  State<PulseDot> createState() => _PulseDotState();
}

class _PulseDotState extends State<PulseDot>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  late final AnimationController _controller = AnimationController(
    vsync: this, // the mixin makes this State a TickerProvider
    duration: const Duration(milliseconds: 800),
  )..repeat(reverse: true);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this); // listen to app lifecycle
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      _controller.stop(); // frames already stop here; a place to pause real work too
    } else if (state == AppLifecycleState.resumed) {
      _controller.repeat(reverse: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FadeTransition(
      opacity: _controller,
      child: Icon(Icons.circle, color: Theme.of(context).colorScheme.primary),
    );
  }
}
```

Use `SingleTickerProviderStateMixin` for one controller and `TickerProviderStateMixin` for several. Both mute their tickers when `TickerMode` disables the subtree, which is why animations in offstage routes stop consuming frames. For lifecycle events alone, `AppLifecycleListener` is a newer alternative that avoids the observer mixin.

### Extension methods: BuildContext, nullable and generic

```dart
extension ThemeContext on BuildContext {
  ColorScheme get colors => Theme.of(this).colorScheme;
  TextTheme get textStyles => Theme.of(this).textTheme;
  Size get screenSize => MediaQuery.sizeOf(this); // rebuilds only on size changes
  bool get isCompact => screenSize.width < 600;
}

extension NullableStringX on String? {
  bool get isNullOrBlank {
    final s = this; // `this` never promotes, so copy to a local
    return s == null || s.trim().isEmpty;
  }
}

extension IterableX<T> on Iterable<T> {
  Map<K, List<T>> groupBy<K>(K Function(T) keyOf) {
    final result = <K, List<T>>{};
    for (final item in this) {
      (result[keyOf(item)] ??= []).add(item);
    }
    return result;
  }
}

void main() {
  String? note;
  print(note.isNullOrBlank); // true: callable on null
  print(['apple', 'avocado', 'banana'].groupBy((s) => s[0])); // {a: [apple, avocado], b: [banana]}
}
```

### Static dispatch and conflict resolution

```dart
extension Shout on String {
  String shout() => toUpperCase();
}

void main() {
  const String s = 'hi';
  print(s.shout()); // HI: resolved from static type String

  dynamic d = 'hi';
  // d.shout(); // compiles, throws NoSuchMethodError: extensions ignore dynamic

  print(Shout(s).shout()); // explicit application, also resolves conflicts
}
```

### Extension types: IDs and units at zero cost

```dart
extension type const UserId(String value) {}
extension type const RideId(String value) {}

extension type const Meters(double value) {
  Meters operator +(Meters other) => Meters(value + other.value);
  Kilometers toKm() => Kilometers(value / 1000);
}

extension type const Kilometers(double value) {}

// Exposes String's API too, while staying a distinct type.
extension type Email._(String value) implements String {
  factory Email.parse(String raw) {
    final trimmed = raw.trim().toLowerCase();
    if (!trimmed.contains('@')) throw FormatException('Invalid email: $raw');
    return Email._(trimmed);
  }
}

Future<void> cancelRide(RideId ride, UserId by) async {}

void main() {
  const user = UserId('u_1');
  const ride = RideId('r_9');
  cancelRide(ride, user);
  // cancelRide(user, ride); // compile error: types do not match

  final total = const Meters(800) + const Meters(450);
  print(total.toKm().value); // 1.25

  final email = Email.parse(' Faheem@Example.com ');
  print(email.length); // String member available through implements
  print((email as Object) is String); // true: erased at runtime
}
```

## Pitfalls and interview traps

> [!TRAP]
> "In `class D extends A with B, C`, which `m()` runs?" If `D` declares `m`, `D`'s runs. Otherwise the **last** mixin, `C`. `super.m()` from `D` goes to `C`; from `C` (if it calls super) to `B`; then `A`. The superclass is checked last, not first.

> [!TRAP]
> Extensions are **statically** dispatched. Calling an extension method on a `dynamic` value, or on a value whose static type is a supertype, does not find it. Code that decodes JSON into `dynamic` and then calls `value.toMoney()` crashes at runtime.

> [!TRAP]
> "Extension types are type-safe wrappers." Only at compile time. At runtime `UserId` is a `String`, so `is UserId` is true for any string, and a cast from `Object` only checks that the value is a `String`. Validate in a factory constructor, and use a real class when you need runtime distinction, such as a `Set<Object>` holding both IDs.

> [!WARNING]
> Mixins that hold resources (timers, subscriptions, observers) must clean up in an overridden `dispose` that calls `super.dispose()`. Forgetting the `super` call breaks every other mixin in the chain, because the chain is a real superclass chain.

> [!TRAP]
> An extension cannot override an existing member. `extension on List { int get length => 0; }` is silently ignored for `list.length` because instance members always win.

> [!SENIOR]
> Mixins are powerful but hide behaviour: a class's real superclass chain is invisible at the call site, and `super` order depends on the `with` list. On a large codebase I keep mixins for framework-style capabilities (ticker providers, lifecycle observers, disposal helpers) and prefer composition, an injected collaborator, for business behaviour. Composition is easier to test, to mock and to reason about in code review.

## Interview questions

### Q1. What is a mixin and how is it different from inheritance?

A mixin is a reusable set of members applied to a class with `with`. Unlike `extends`, a class can apply many mixins, and mixins model capabilities ("can animate", "can log") rather than an "is a" relationship. Mixins cannot be instantiated and cannot declare constructors. Under the hood each application creates an intermediate class in a single linear superclass chain, so behaviour is reused without multiple inheritance's ambiguity.

### Q2. If a class uses inheritance and several mixins that define the same method, which one wins?

The class's own declaration wins first. Otherwise the last mixin in the `with` clause wins, then the earlier mixins from right to left, and the superclass last. For `class D extends A with B, C`, lookup order is `D`, `C`, `B`, `A`, `Object`. `super` calls walk the same chain, so cooperative mixins that call `super` form a pipeline whose order is the reverse of the `with` list.

### Q3. Why does Dart not suffer from the diamond problem?

Because mixin application is linearized into one superclass chain. There is never a question of which of two parents provides a member: the chain has a single next class at every step, determined by the textual order of `extends` and `with`. `implements` adds no code, so it cannot introduce competing implementations either.

### Q4. What does `on` do in a mixin declaration?

It restricts the mixin to classes whose superclass is a subtype of the given type, and it lets the mixin call that type's members, including `super` calls, with static type safety. Without `on`, the mixin's superclass is `Object`, so it cannot call `super.handle()` for a method `Object` does not have. Flutter's ticker provider mixins use `on State<T>` so they can rely on the state lifecycle and `context`.

### Q5. Abstract class versus mixin: when do you use which?

Use an abstract class for an "is a" family that shares state and constructor logic and leaves some methods to subclasses, for example a base repository with shared error mapping. Use a mixin for a capability that cuts across unrelated hierarchies and needs no constructor, for example `Disposable`, `Validation` or `Logging`. A class can extend only one abstract class but mix in many mixins. If something must work both ways, declare it as a `mixin class`.

### Q6. What is a `mixin class` and why did Dart 3 introduce it?

It is a declaration that can be used both as a regular superclass and as a mixin. Before Dart 3, any class with no explicit constructor and an `Object` superclass could be mixed in, which meant authors accidentally committed to mixin compatibility and could not add a constructor without breaking users. Dart 3 requires explicit intent: `mixin` for mixin-only, `class` for class-only, `mixin class` for both.

### Q7. How do extension methods work, and what is static dispatch?

The compiler turns `receiver.ext()` into a call to a static function with the receiver as an argument, chosen from the receiver's static type and the extensions in scope. Static dispatch means there is no runtime lookup: if the static type is `dynamic` or a supertype the extension is not declared on, the method is not found. Extensions cannot add instance state or override existing members, and they are only visible where imported. This makes them free at runtime but means they are not polymorphic.

### Q8. Two imported packages both add `toCurrency()` to `num`. How do you resolve the conflict?

If neither is more specific, the call is a compile error. Options: `import 'package:a/a.dart' hide MoneyFormatting;` to hide one extension, import one library with a prefix and apply its extension explicitly as `a.MoneyFormatting(x).toCurrency()`, or call the one you want explicitly as `MoneyFormatting(price).toCurrency()`. In an app codebase, I would also question why two currency formatters exist and consolidate them.

### Q9. What are extension types and how do they differ from a wrapper class and a typedef?

An extension type gives a representation type a new compile-time identity with no runtime object. A `typedef` is only an alias: `UserId` and `String` stay interchangeable, so it gives no safety. A wrapper class gives full compile-time and runtime distinction but allocates an object per value and needs equality and hashing written. An extension type sits in between: compile-time safety and a controlled API at zero cost, but no runtime distinction because the type is erased. I use them for IDs, units and validated primitives in hot paths, and in JS interop, where `dart:js_interop` is built on them.

### Q10. What does `implements` do on an extension type?

It declares that the extension type is a subtype of the given type and exposes that type's members. `extension type Email(String value) implements String` makes every `String` method usable on `Email` and lets you pass an `Email` where a `String` is expected, while a plain `String` still cannot be passed where `Email` is required. Without `implements`, only the members you declare (and `Object`'s) are available, which is useful when you want to hide the representation's API entirely.

### Q11. Give real Flutter uses of mixins and extensions.

Mixins: `SingleTickerProviderStateMixin` and `TickerProviderStateMixin` to provide `vsync` for `AnimationController`; `AutomaticKeepAliveClientMixin` to keep list or tab pages alive (with `wantKeepAlive` and a call to `super.build`); `WidgetsBindingObserver` for app lifecycle and metrics changes; `RestorationMixin` for state restoration; `ChangeNotifier` used as a mixin in view models. Extensions: `BuildContext` helpers such as `context.colors` and `context.screenSize`, `Widget` padding helpers, `DateTime` formatting, `Iterable` utilities, and the `context.read`/`context.watch` APIs from `provider`, which are themselves extensions on `BuildContext`.

### Q12. What is a good team policy for extensions in a large codebase?

Keep them few and discoverable: one file per domain (`context_extensions.dart`, `date_extensions.dart`), named extensions only, exported from a single barrel so imports are predictable. Avoid extensions on very general types like `Object` or `dynamic` that pollute autocomplete everywhere. Prefer extensions for pure presentation helpers; put business rules in classes that can be injected and tested. Watch out for `BuildContext` extensions that call `Theme.of` or `MediaQuery.of`, because they create dependencies that trigger rebuilds; prefer the narrow `MediaQuery.sizeOf` style accessors.

## Problem solving

### Problem 1: Predict the output

```dart
abstract class Base {
  String describe() => 'Base';
}

mixin X on Base {
  @override
  String describe() => 'X > ${super.describe()}';
}

mixin Y on Base {
  @override
  String describe() => 'Y > ${super.describe()}';
}

class P extends Base with X, Y {}
class Q extends Base with Y, X {}

void main() {
  print(P().describe());
  print(Q().describe());
}
```

#### Solution

```text
Y > X > Base
X > Y > Base
```

The last mixin is outermost. Each `super.describe()` moves one step up the linearized chain toward `Base`.

### Problem 2: Make IDs impossible to mix up without runtime cost

A ride-hailing app passes `driverId`, `riderId` and `tripId` as `String` everywhere, and a bug swapped two of them. Propose a fix.

#### Solution

```dart
extension type const DriverId(String value) {}
extension type const RiderId(String value) {}
extension type const TripId(String value) {}

class TripRepository {
  Future<void> assign(TripId trip, DriverId driver) async {
    // the compiler now rejects assign(driverId, tripId)
  }
}

TripId tripIdFromJson(Map<String, Object?> json) => TripId(json['trip_id']! as String);
```

Convert at the boundary (JSON parsing, route parameters), use the extension types everywhere inside. There is no allocation, so it is safe in hot paths such as list builders. If you also need runtime distinction, for example in a heterogeneous cache, use small `final class` wrappers instead.

## Recap

- Mixins are applied with `with`; each application creates an intermediate class in one linear chain.
- Lookup order for `extends A with B, C`: class, `C`, `B`, `A`; the last mixin wins and `super` walks the chain.
- `on` restricts the host type and enables safe `super` calls.
- Abstract class for "is a" with shared state, mixin for cross-cutting capability, interface for contracts.
- `mixin class` is needed in Dart 3 to use a class as a mixin.
- Extensions are statically dispatched, cannot add state, lose to instance members, and fail on `dynamic`.
- Resolve extension conflicts with `hide`, prefixes, or explicit application.
- Extension types (3.3) are zero-cost, compile-time-only wrappers; `implements` exposes the representation's API.
- Flutter staples: ticker provider mixins, `WidgetsBindingObserver`, `AutomaticKeepAliveClientMixin`, `BuildContext` extensions.
