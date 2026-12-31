---
title: Classes, Constructors & Class Modifiers
summary: OOP in Dart, every constructor form including primary constructors, implicit interfaces, the Dart 3 class modifiers, equality, covariance, overloading and singletons.
level: core
tags: [dart, oop, constructors, class-modifiers, sealed, equality, singleton]
checked: 2026-12-23
---

## Overview

Dart is a class-based, single-inheritance language with mixins, where **every class also defines an implicit interface**. Dart 3 added **class modifiers** (`base`, `interface`, `final`, `sealed`, `mixin class`) so library authors can say exactly how a type may be used outside its library, and Dart 3.13 made **primary constructors** stable so small data classes no longer need boilerplate.

This topic carries many classic questions: the four pillars, constructor kinds, factory versus generative, overloading versus overriding, how to override `==` and `hashCode`, and how to write a singleton. Senior interviews push further: why `final class` breaks mocking, what `covariant` does in `didUpdateWidget`, and how sealed hierarchies make state exhaustive.

## How it works under the hood

### The four pillars in Dart

| Pillar | How Dart expresses it |
| --- | --- |
| Encapsulation | Library-level privacy with `_`, getters and setters, class modifiers controlling extension from outside |
| Abstraction | `abstract` classes, implicit interfaces, `abstract interface class` for pure contracts |
| Inheritance | Single `extends`, plus code reuse through mixins (`with`) |
| Polymorphism | Overriding with dynamic dispatch, `implements` for subtype polymorphism, generics for parametric polymorphism. No method overloading |

### Constructor kinds

- **Generative**: `Point(this.x, this.y);` creates a new instance. `this.x` is an **initializing formal** that assigns the field.
- **Named**: `Point.origin() : x = 0, y = 0;` gives a class several descriptive constructors, which is Dart's answer to overloading.
- **Initializer list**: the part after `:` runs before the superclass constructor and before the body. It can assign final fields, call `assert`, and call `super(...)` or `this(...)`. It cannot access `this`.
- **Redirecting**: `Point.onXAxis(int x) : this(x, 0);` forwards to another constructor of the same class and has no body.
- **Const**: `const Point(this.x, this.y);` requires every field to be final; instances created with `const` are canonicalized at compile time.
- **Factory**: `factory Shape.fromJson(Map<String, Object?> json)` does not have to create a new instance. It can return a cached instance or a subtype, has no access to `this`, and has no initializer list. A **redirecting factory** (`factory Shape.circle(double r) = Circle;`) forwards to a subtype constructor and can be `const`.
- **Super parameters** (Dart 2.17): `const ProfileCard({super.key, required this.user});` forwards a parameter to the superclass constructor without repeating it.
- **Private named parameters** (Dart 3.12): `Counter({required this._count})` initializes a private field while callers write the public name, `Counter(count: 3)`.

### Construction order

For `class B extends A`, calling `B()` runs:

1. B's initializer list (field initializers and initializing formals first).
2. A's constructor: its initializer list, then its body.
3. B's constructor body.

Because initializer lists run before any body, a final field is guaranteed to be set before any code can observe `this`.

### Primary constructors (Dart 3.13)

A **primary constructor** declares parameters in the class header. Each parameter marked `final` or `var` also declares a field with that name, so a simple data class becomes one line (it does not generate `==`, `hashCode` or `copyWith`):

```dart
class Point(final int x, final int y);
```

The class can still have a body with getters, methods and other constructors, but any other generative constructor must redirect to the primary one. Dart 3.13 also added a shorter `new` and `factory` syntax for constructors declared inside the body. When to use primary constructors:

- **Use them** for small value types, DTOs, events, state classes and simple services where the constructor only stores parameters.
- **Avoid them** when the constructor has validation logic, complex initializer lists, or many named parameters with documentation per parameter; an explicit constructor stays easier to read and document.
- On a team, decide one convention per kind of class so models do not mix styles.

### Implicit interfaces

Every class declares an interface containing all its instance members (fields appear as getters and setters). Any other class can `implements` it and must then provide every member, inheriting no code. This is why Dart has no separate `interface` keyword for contracts before Dart 3, and why mocking libraries can implement any class that is not `base`, `final` or `sealed`. `extends` inherits implementation; `implements` inherits only the contract.

### Dart 3 class modifiers

Modifiers restrict what code **outside the declaring library** may do. Inside the library, you can still extend and implement freely, with two rules that apply everywhere: subtypes of a `base` or `final` class must themselves be `base`, `final` or `sealed`, and direct subtypes of a `sealed` class must live in the same library.

| Declaration | Construct | Extend | Implement | Mix in | Exhaustive switch |
| --- | --- | --- | --- | --- | --- |
| `class` | Yes | Yes | Yes | No | No |
| `base class` | Yes | Yes | No | No | No |
| `interface class` | Yes | No | Yes | No | No |
| `final class` | Yes | No | No | No | No |
| `sealed class` | No | No | No | No | Yes |
| `abstract class` | No | Yes | Yes | No | No |
| `abstract base class` | No | Yes | No | No | No |
| `abstract interface class` | No | No | Yes | No | No |
| `abstract final class` | No | No | No | No | No |
| `mixin class` | Yes | Yes | Yes | Yes | No |
| `base mixin class` | Yes | Yes | No | Yes | No |
| `abstract mixin class` | No | Yes | Yes | Yes | No |
| `mixin` | No | No | Yes | Yes | No |
| `base mixin` | No | No | No | Yes | No |

The columns describe use from **another library**. What each modifier protects:

- `base`: guarantees every subtype inherits from your class, so its private members are always present. Subclasses can still override public methods. Nobody can fake the type with `implements`.
- `interface`: a contract others may implement but not inherit, so you can change method bodies without breaking subclasses that relied on internal call order.
- `final`: closes the type completely outside the library. Safe to add members without breaking anyone.
- `sealed`: implicitly abstract, its direct subtypes are a closed set known to the compiler, which enables exhaustive `switch`.
- `abstract final class`: the idiom for a namespace of static members that cannot be instantiated or subtyped, such as `AppColors`.

### Equality, `hashCode`, and `toString`

The contract: if `a == b`, then `a.hashCode == b.hashCode`. `Set`, `Map` and `HashSet` first bucket by `hashCode`, then confirm with `==`. Override both together, use only immutable fields, and build the hash with `Object.hash(...)` or `Object.hashAll(...)`. Override `toString` for readable logs and test failure messages.

### Covariant parameters

Dart method parameters are checked **contravariantly** in principle: an override may widen a parameter type but not narrow it. The `covariant` keyword lets an override **narrow** the parameter type, and the compiler inserts a runtime check. Flutter uses it in `State.didUpdateWidget(covariant T oldWidget)` and `RenderObjectWidget.updateRenderObject(BuildContext context, covariant RenderObject renderObject)` so your override can take your concrete widget or render object type.

## Code examples

### All constructor forms

```dart
class Money {
  // Generative constructor with initializing formals and an assert in the initializer list.
  const Money(this.amountMinor, this.currency) : assert(amountMinor >= 0);

  // Named constructor.
  const Money.zero(this.currency) : amountMinor = 0;

  // Redirecting constructor.
  const Money.pkr(int amountMinor) : this(amountMinor, 'PKR');

  // Factory: parse and validate, may throw, may return cached values.
  factory Money.fromJson(Map<String, Object?> json) {
    final amount = json['amount'];
    final currency = json['currency'];
    if (amount is! int || amount < 0 || currency is! String) {
      throw FormatException('Invalid money: $json');
    }
    return Money(amount, currency);
  }

  final int amountMinor; // store money in minor units, never double
  final String currency;

  Money operator +(Money other) {
    if (other.currency != currency) {
      throw ArgumentError('Currency mismatch: $currency vs ${other.currency}');
    }
    return Money(amountMinor + other.amountMinor, currency);
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is Money && other.amountMinor == amountMinor && other.currency == currency;

  @override
  int get hashCode => Object.hash(amountMinor, currency);

  @override
  String toString() => 'Money($amountMinor $currency)';
}
```

### Super parameters and initializer order

```dart
class Base {
  Base(this.id) {
    print('Base body, id=$id');
  }
  final String id;
}

class Child extends Base {
  Child(super.id, {required String name})
      : name = name.trim(); // initializer list runs first, then Base(id) implicitly

  final String name;
}

class LoggedChild extends Child {
  LoggedChild(super.id, {required super.name}) {
    print('LoggedChild body, name=$name'); // the field, already trimmed by Child
  }
}

void main() {
  LoggedChild('42', name: ' Ayesha ');
  // Base body, id=42
  // LoggedChild body, name=Ayesha
}
```

Super parameters are forwarded to the implicit `super(...)` call. You may still write an explicit `super(...)` or `super.named(...)` in the initializer list, but you cannot pass the same argument a second time. One scoping trap: a regular parameter such as `Child`'s `String name` stays in scope inside a constructor body and shadows the field, so a body there would have to write `this.name` to read the trimmed value. Initializing formals (`this.x`) and super parameters are not in scope in the body.

### Primary constructors (Dart 3.13)

```dart
// One line: declares fields x and y and the constructor.
class Point(final int x, final int y);

// Named parameters and a body.
class UserSummary({required final String id, final String? displayName}) {
  bool get isAnonymous => displayName == null;
}

void main() {
  final p = Point(3, 4);
  final u = UserSummary(id: 'u1');
  print('${p.x} ${u.isAnonymous}'); // 3 true
}
```

### Implicit interface versus extends

```dart
class HttpClientWrapper {
  Future<String> get(String url) async => 'real response';
}

// implements: must provide every member, inherits no code. Ideal for test fakes.
class FakeHttpClient implements HttpClientWrapper {
  @override
  Future<String> get(String url) async => '{"fake": true}';
}

// extends: inherits behaviour, overrides selectively.
class LoggingHttpClient extends HttpClientWrapper {
  @override
  Future<String> get(String url) async {
    print('GET $url');
    return super.get(url);
  }
}
```

### Class modifiers in a package API

```dart
// lib/src/payment.dart

/// Others may implement this contract (for fakes) but not inherit from it.
abstract interface class PaymentGateway {
  Future<void> charge(int amountMinor);
}

/// Outside code must extend this class, so it cannot fake it with `implements`.
/// `base` does not stop a subclass overriding charge(); @nonVirtual flags that.
abstract base class AuditedGateway implements PaymentGateway {
  @override
  Future<void> charge(int amountMinor) async {
    _audit(amountMinor);
    await performCharge(amountMinor);
  }

  Future<void> performCharge(int amountMinor);

  void _audit(int amount) => print('audit $amount');
}

/// Nobody outside this library can extend or implement it.
final class StripeLikeGateway extends AuditedGateway {
  @override
  Future<void> performCharge(int amountMinor) async {}
}

/// A namespace for constants that cannot be instantiated or subclassed.
abstract final class AppDurations {
  static const short = Duration(milliseconds: 150);
  static const medium = Duration(milliseconds: 300);
}
```

### Covariant in Flutter

```dart
class PriceTag extends StatefulWidget {
  const PriceTag({super.key, required this.amount});
  final int amount;

  @override
  State<PriceTag> createState() => _PriceTagState();
}

class _PriceTagState extends State<PriceTag> {
  @override
  void didUpdateWidget(covariant PriceTag oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.amount != widget.amount) {
      // react to the new amount, e.g. start a highlight animation
    }
  }

  @override
  Widget build(BuildContext context) => Text('${widget.amount}');
}
```

### Singletons

```dart
// 1. Factory constructor returning a single private instance.
class Analytics {
  Analytics._internal(); // private named constructor blocks outside creation
  static final Analytics _instance = Analytics._internal(); // lazy, runs on first access
  factory Analytics() => _instance; // every Analytics() returns the same object

  void track(String event) => print('track $event');
}

// 2. Static final field: explicit and greppable.
class AppDatabase {
  AppDatabase._();
  static final AppDatabase instance = AppDatabase._();
}

// 3. Lazy with a late static field (equivalent, since statics are already lazy).
class FeatureFlags {
  FeatureFlags._();
  static late final FeatureFlags instance = FeatureFlags._();
}

void main() {
  print(identical(Analytics(), Analytics())); // true
}
```

### Getters, setters and uniform access

```dart
class Temperature {
  Temperature(this._celsius);
  double _celsius;

  double get celsius => _celsius;
  set celsius(double value) {
    if (value < -273.15) throw RangeError('Below absolute zero');
    _celsius = value;
  }

  double get fahrenheit => _celsius * 9 / 5 + 32; // computed property
}
```

Callers write `t.celsius = 20` whether `celsius` is a field or a setter, so you can start with a plain field and add validation later without changing any call site.

## Pitfalls and interview traps

> [!TRAP]
> "Does Dart support method overloading?" No. A class cannot have two members with the same name, even with different parameters. Use optional or named parameters, named constructors (`Money.zero`, `Money.fromJson`), generics, or distinct names. Overriding (same signature in a subclass) is supported.

> [!TRAP]
> Overriding `==` without `hashCode`. The object then behaves unpredictably in `Set` and as a `Map` key: two "equal" objects land in different buckets and `contains` returns false. Always override both, from the same immutable fields.

> [!TRAP]
> Marking a repository `final class` in a shared package, then discovering tests in other packages cannot `implements` it for a fake, and `mocktail` mocks fail to compile. Expose an `abstract interface class` contract for consumers to depend on, and keep the concrete implementation `final`.

> [!WARNING]
> Singletons are **per isolate**. A singleton cache or auth session read inside `Isolate.run` is a fresh, empty instance in that isolate. Pass the data in explicitly.

> [!TRAP]
> A factory constructor cannot use `this` or an initializer list, and a const factory must be a redirecting factory. If you need a const canonical instance, use a const generative constructor; if you need caching or subtype selection, use a factory.

> [!SENIOR]
> Class modifiers are an API-stability tool for shared packages and modular apps. For a design-system or SDK package, a good default is: contracts as `abstract interface class`, implementations as `final class`, extension points as `base` or `abstract base` classes with template methods, and states and events as `sealed`. That combination lets the owning team change internals without a breaking release, while consumers can still write fakes against the interfaces.

## Interview questions

### Q1. What are the four pillars of OOP and how does Dart support each?

Encapsulation through library-private `_` members, getters and setters, and class modifiers. Abstraction through abstract classes and implicit interfaces, with `abstract interface class` for pure contracts. Inheritance through single `extends`, plus mixins for horizontal reuse. Polymorphism through overriding with dynamic dispatch, interface implementation, and generics; Dart does not have method overloading. A good answer then gives a Flutter example, such as every `StatelessWidget` being polymorphic through `build`, or a repository interface with a network and a fake implementation.

### Q2. What is the difference between a generative and a factory constructor?

A generative constructor always creates a new instance of exactly that class, can use initializing formals and an initializer list, and can be `const`. A factory constructor is a static-like function that returns an instance of the class: it can return a cached object, a subtype chosen at runtime, or throw after validation, but it has no `this` and no initializer list. Use factories for `fromJson`, for singletons and caches, and for returning platform-specific implementations behind one type.

### Q3. What is an initializer list and why does it exist?

It is the code after `:` in a constructor, which runs before the superclass constructor and before the body. It exists because final fields must be set before any code can see `this`; the initializer list is where you compute final fields from parameters, validate with `assert`, and choose which super or redirecting constructor to call. It cannot read `this` or call instance methods.

### Q4. What are super parameters?

Since Dart 2.17 you can write `super.key` in a constructor's parameter list to pass that parameter straight to the superclass constructor. It removes the `({Key? key}) : super(key: key)` boilerplate in every widget. Both positional and named super parameters are supported, and you cannot also pass the same argument explicitly in the `super(...)` call.

### Q5. What are primary constructors and when would you use them?

Dart 3.13 made primary constructors stable: you declare constructor parameters in the class header, and parameters marked `final` or `var` also declare fields, so `class Point(final int x, final int y);` is a complete class with two fields and a constructor. It does not add `==`, `hashCode` or `copyWith`. I use them for small immutable types such as events, DTOs, value objects and simple state classes, where the constructor does nothing but store. I keep explicit constructors when there is validation, complex initialization, or a public API where each parameter needs documentation. On a team, the important thing is a consistent convention and a lint, not mixing styles randomly.

### Q6. What is an implicit interface?

Every class defines an interface of its public instance members. Any class can `implements` it and must provide every member itself, inheriting no code. This is what lets you write a `FakeAuthRepository implements AuthRepository` for tests without the real class being designed as an interface. Since Dart 3 the library owner can restrict this: `base` and `final` classes cannot be implemented outside their library, and `interface class` can be implemented but not extended.

### Q7. Explain the Dart 3 class modifiers and give a use case for each.

`base` forces outside subtypes to extend, so your private members and state are always inherited; use it for a framework base class that must not be faked with `implements` (a subclass can still override public methods). `interface` allows implementing but not extending, so you can change internal behaviour without breaking subclasses; good for service contracts. `final` forbids both outside the library, so you can evolve the class freely; good for concrete implementations and value types. `sealed` makes a closed, implicitly abstract family whose direct subtypes are all in the same library, enabling exhaustive `switch`; ideal for UI state, results and events. `mixin class` lets one declaration be used both as a class and as a mixin. `abstract final class` is the idiom for a static-only namespace.

### Q8. What is the difference between method overloading and overriding, and how do you live without overloading?

Overriding redefines an inherited member in a subclass with a compatible signature, and the call is dispatched on the runtime type; Dart supports it, with `@override` as a lint-checked annotation. Overloading means several methods with the same name and different parameter lists; Dart does not allow it because names in a class must be unique and the language favours one dynamic dispatch rule. Alternatives: optional and named parameters with defaults, named constructors, generic methods, a parameter typed as a sealed union handled with `switch`, or simply clearer names such as `loadById` and `loadBySlug`.

### Q9. How do you correctly override `==` and `hashCode`?

Compare with `identical` first as a fast path, then check the type with `is` (or compare `runtimeType` if subclasses must never be equal to the parent), then compare every significant field. Override `hashCode` with `Object.hash` over exactly the same fields. Use only final fields, because a mutable key whose hash changes after insertion becomes unreachable in a `Set` or `Map`. For lists inside models, use `ListEquality` from `package:collection` or let `freezed` or `equatable` generate deep equality. In state management, correct equality is what lets Bloc and `select`-style APIs skip redundant rebuilds.

### Q10. What does `covariant` do? Give a Flutter example.

It allows an overriding method to narrow a parameter type to a subtype, which the normal override rules forbid, and it makes the runtime check that the argument really has that type. In Flutter, `State<T>.didUpdateWidget(covariant T oldWidget)` lets your override take `MyWidget oldWidget`, and `updateRenderObject(BuildContext context, covariant RenderMyBox renderObject)` lets you receive your own render object type. The trade-off is a runtime type check instead of a compile-time guarantee, which is acceptable where the framework guarantees the pairing.

### Q11. How do you create a singleton in Dart? What are the risks?

A private named constructor plus a static final instance, exposed either through a `factory` constructor or a static getter. Static fields are lazily initialized on first access, and each isolate runs on one thread, so this is lazy and race-free within an isolate without any locking. Risks: singletons are global mutable state, they hide dependencies, they make tests order-dependent, and they are per isolate, so background isolates see a different instance. In production code I prefer to construct services once at the composition root and inject them through Riverpod providers, `get_it`, or constructors, keeping a true singleton only for stateless or process-wide things such as a logger.

### Q12. Abstract class versus interface: when do you use each in Dart?

Use an `abstract class` when you want to share implementation and state with subclasses and leave some members abstract, for example a base view model with shared loading and error handling. Use an interface (in Dart 3, ideally an `abstract interface class`) when you only want a contract that several unrelated implementations satisfy, such as `AuthRepository` with REST, Firebase and fake implementations. Interfaces keep the dependency arrow pointing at abstractions and make testing trivial; abstract base classes trade that flexibility for code reuse.

### Q13. Why might a library author mark a class `final`, and what does it cost consumers?

`final` guarantees no one outside the library extends or implements the class, so the author can add members, change private behaviour and rely on invariants without any breaking change. The cost to consumers is that they cannot create test doubles by implementing it. The usual design is a public `abstract interface class` contract plus a `final class` implementation, so consumers depend on and mock the interface.

### Q14. Can you overload operators in Dart? Which ones?

Yes, by declaring `operator` methods. You can define `+`, `-`, `*`, `/`, `~/`, `%`, unary `-`, `==`, `<`, `>`, `<=`, `>=`, `[]`, `[]=`, `~`, `&`, `|`, `^`, `<<`, `>>`, and `>>>`. You cannot overload `!=` (it is always `!(a == b)`), `&&`, `||`, `??`, assignment, or `is`. Good uses are value types such as `Money`, `Vector2` or `Duration`-like units; avoid surprising operator meanings in business code.

## Problem solving

### Problem 1: Predict the output

```dart
class A {
  A() {
    print('A body');
    init();
  }
  void init() => print('A.init');
}

class B extends A {
  B() : name = 'b' {
    print('B body');
  }
  final String name;

  @override
  void init() => print('B.init name=$name');
}

void main() => B();
```

#### Solution

```text
A body
B.init name=b
B body
```

B's initializer list runs first, so `name` is already set when A's constructor body calls the overridden `init`. Calling overridable methods from a constructor is still a smell: if `name` were assigned in B's body instead, A would see an uninitialized `late` field or a default value.

### Problem 2: A value object that works as a map key

Design an immutable `LatLng` that can be a `Map` key, prints nicely, and rejects invalid coordinates.

#### Solution

```dart
final class LatLng {
  const LatLng(this.lat, this.lng)
      : assert(lat >= -90 && lat <= 90),
        assert(lng >= -180 && lng <= 180);

  final double lat;
  final double lng;

  @override
  bool operator ==(Object other) =>
      identical(this, other) || other is LatLng && other.lat == lat && other.lng == lng;

  @override
  int get hashCode => Object.hash(lat, lng);

  @override
  String toString() => 'LatLng($lat, $lng)';
}

void main() {
  final etas = {const LatLng(31.52, 74.35): '4 min'};
  print(etas[const LatLng(31.52, 74.35)]); // 4 min
}
```

`final class` is right for a value type: no subclass can break the equality contract. Asserts only run in debug; validate untrusted input in a factory if it can come from the network.

## Recap

- Constructors: generative, named, initializer list, redirecting, const, factory, super parameters, private named parameters (3.12), primary constructors (3.13).
- Construction order: subclass initializer list, then superclass constructor, then subclass body.
- Every class is an implicit interface; `implements` inherits no code.
- Modifiers restrict use outside the library: `base` (extend only), `interface` (implement only), `final` (neither), `sealed` (closed and exhaustive), `mixin class` (class and mixin).
- No overloading; use named or optional parameters and named constructors.
- Override `==` and `hashCode` together from immutable fields with `Object.hash`.
- `covariant` narrows parameter types in overrides, as in `didUpdateWidget`.
- Singleton: private constructor + static final instance + factory; lazy and per isolate; prefer DI.
- Expose an interface and keep the implementation `final` so consumers can still fake it.
